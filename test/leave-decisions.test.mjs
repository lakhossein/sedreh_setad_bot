import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeApp} from '../app.mjs';
import {runBot} from '../src/services/bot/main.mjs';
import {dispatchBatch} from '../src/services/bot/poll.mjs';
import {LeaveDecisionStore} from '../src/adapters/storage/leave-decision-store.mjs';
import {activeLeaveTypes,decisionRecord,readPendingLeaves} from '../src/domain/leave-decisions.mjs';
import {processExplicitLeaveDecision,reconcileExplicitLeaveDecision} from '../src/services/leave-decisions/protocol.mjs';

const at=Date.parse('2026-12-12T14:30:00Z');
const quiet={log(){},error(){}};
const owner='99';
const row={
 id:'fixture-leave-1',status:'0',title:'مرخصی ساعتی',disable:false,work_flow:[],updated_at:'2026-12-12T08:23:00Z',
 from_date:'1405/09/21 10:30',to_date:'1405/09/21 12:00',
 person:{id:'fixture-staff',personnel_code:'071'},notes:'DO_NOT_READ_OR_RETAIN',
};
const groups=[{id:'sample-group'}];
const staff=[{id:'fixture-staff',personnel_code:'071',first_name:'کارمند',last_name:'آزمایشی'}];
const config=[{category_enName:'vacation',category_name:'مرخصی',category_items:[
 {enName:'leave-hourly',fa_name:'مرخصی ساعتی',configs:[{enName:'leave-hourly',fa_name:'مرخصی ساعتی',is_active:true}]},
 {enName:'leave-daily',fa_name:'مرخصی روزانه',configs:[{enName:'leave-daily',fa_name:'مرخصی روزانه',is_active:false}]},
]}, {category_enName:'entrance',category_name:'تردد',category_items:[{enName:'entrance',configs:[]}]}];
function fixtureFinto(rows=[row],checks=[]){
 return {
  config:async()=>config,persons:async active=>{assert.equal(active,false);return staff;},groups:async()=>groups,
  requests:async(range,type,gids,codes)=>{
   checks.push({range,type,gids,codes});assert.equal(type,'leave-hourly');
   assert.deepEqual(gids,['sample-group']);assert.deepEqual(codes,['071']);return rows;
  },
 };
}
const response=(item,update={})=>({verified:true,kind:'leave',item:{
 id:item.id,type:item.type,title:item.title,person:{...item.person},from:item.from,to:item.to,status:item.status,direct:item.direct,sourceRevision:item.sourceRevision,...update,
}});
const cb=(data,from=99,chat=99,type='private')=>({id:'callback',data,from:{id:from},message:{chat:{id:chat,type},message_id:50}});
const choose=(entry,exact)=>entry.kb.inline_keyboard.flat().find(x=>x.text===exact)?.callback_data;
function temporary(t){
 const folder=mkdtempSync(join(tmpdir(),'leave-review-'));
 t.after(()=>rmSync(folder,{recursive:true,force:true}));
 return folder;
}
function fixture(t,{enabled=true}={}){
 const folder=temporary(t);
 let clock=at;
 const store=new LeaveDecisionStore(folder,{owner,now:()=>clock,enableDecisions:enabled});
 t.after(()=>store.close());
 return {store,folder,now:()=>clock,then:t=>{clock=t;}};
}
async function queue(store,action='approve',id=20){
 const snap=await store.refresh(fixtureFinto());
 const item=snap.items[0];
 const offer=store.issue(owner,item.id,item.revision,action);
 assert.equal(offer.status,'issued');
 assert.equal(store.confirm(owner,offer.token,id).status,'queued');
 return {item,token:offer.token,id:String(id)};
}

test('Read-only provider verifies active site type, exact pending person/dates, and never reads or retains request notes',async t=>{
 const checks=[];
 const bad={...row};
 Object.defineProperty(bad,'notes',{get(){assert.fail('private request note was read');}});
 const {store,folder}=fixture(t);
 const data=await store.refresh(fixtureFinto([bad],checks));
 assert.equal(checks.length,1);
 assert.deepEqual(checks[0].range,{from:'1405/08/21',to:'1405/10/21'});
 assert.equal(data.items[0].duration,'۱ ساعت و ۳۰ دقیقه');
 assert.equal(data.items[0].person.name,'کارمند آزمایشی');
 assert.equal(data.items[0].direct,true);
 assert.equal(data.items[0].status,'pending');
 assert.ok(!JSON.stringify(data).includes('notes'));
 assert.ok(store.snapshot('88')===null);
 assert.equal(statSync(join(folder,'leave-decisions.sqlite')).mode&0o777,0o600);
 await assert.rejects(store.refresh(fixtureFinto([{...row,title:'تردد دستی'}])));
 assert.deepEqual(store.snapshot(),data);
 assert.throws(()=>activeLeaveTypes([config[0],{...config[1],category_items:[{enName:'leave-hourly'}]}]));
 await assert.rejects(readPendingLeaves(fixtureFinto([row,row]),at),/unverified/);
 await assert.rejects(readPendingLeaves(fixtureFinto([{...row,person:{...row.person,id:'different'}}]),at),/unverified/);
});
test('Actual production entrypoint drafts a private paged list and details, with no mutation buttons or actor leak',async t=>{
 const folder=temporary(t), sent=[], toast=[];
 const rows=Array.from({length:9},(_,i)=>({...row,id:'fixture-leave-'+i}));
 const finto=fixtureFinto(rows);
 await runBot({env:{STATE_DIR:folder,BALE_OWNER_ID:owner,FINTO_CACHE_MODE:'external',FINTO_SCAN_MODE:'external'},log:quiet,
  linkFor:()=>({prewarm(){},close(){}}),clients:()=>({finto,bale:{
   me:async()=>({is_bot:true}),webhook:async()=>({}),
   answer:async(_,text)=>toast.push(text),send:async(id,text,kb)=>{sent.push({id,text,kb});return {message_id:17};},
   edit:async(id,mid,text,kb)=>{sent.push({id,mid,text,kb});return {message_id:mid};},
  }}),poll:async runtime=>{
   const dispatch=(data,id,from=99,chat=99,type='private')=>dispatchBatch([{update_id:id,callback_query:cb(data,from,chat,type)}],runtime);
   await dispatch('v4:pending-leave',100,98,99);
   await dispatch('v4:pending-leave',101,99,99,'group');
   assert.equal(sent.length,0);assert.equal(toast.length,0);
   await dispatch('v4:pending-leave',102);
   assert.match(sent.at(-1).text,/هنوز فهرست تأییدشده‌ای/);
   await dispatch('v4:leave-reload',103);
   for(let i=0;i<100&&!sent.some(e=>e.text.includes('تعداد: ۹'));i++)await new Promise(r=>setTimeout(r,2));
   const list=sent.at(-1);
   assert.match(list.text,/تعداد: ۹/);
   assert.equal(list.kb.inline_keyboard.flat().filter(b=>b.callback_data.includes(':d:')).length,7);
   await dispatch(choose(list,'صفحهٔ بعد'),104);
   const tail=sent.at(-1);
   const select=tail.kb.inline_keyboard.flat().find(b=>b.callback_data.includes(':d:')).callback_data;
   assert.equal(select.includes('fixture'),false);
   await dispatch(select,105);
   const details=sent.at(-1);
   for(const part of ['کارمند آزمایشی','مرخصی ساعتی','۱۰:۳۰','۱۲:۰۰','۱ ساعت و ۳۰ دقیقه','در انتظار بررسی','فقط نمایش جزئیات'])
    assert.ok(details.text.includes(part),part);
   assert.equal(details.kb.inline_keyboard.flat().some(b=>/:(a|r):/.test(b.callback_data)),false);
  }});
 assert.ok(sent.every(entry=>entry.id===owner&&!entry.text.includes('DO_NOT_READ')));
});
test('Owner must confirm a named action and exact period; no wrong-owner, reuse, alternate or crafted decision is queued',async t=>{
 const {store,now}=fixture(t),events=[];
 await store.refresh(fixtureFinto());
 const app=makeApp({owner,now,leaveDecisions:store,bale:{
  answer:async()=>{},send:async(id,text,kb)=>events.push({id,text,kb}),edit:async(id,_,text,kb)=>events.push({id,text,kb}),
 }});
 const tap=(data,id,who=99,chat=99)=>app.callback(cb(data,who,chat),id);
 await tap('v4:pending-leave',1);
 await tap(events.at(-1).kb.inline_keyboard[0][0].callback_data,2);
 const review=events.at(-1);
 const reject=choose(review,'بررسی برای رد'), approve=choose(review,'بررسی برای تأیید');
 await tap(reject,3);
 const explicit=events.at(-1);
 assert.match(explicit.text,/رد همین مرخصی/);
 for(const detail of ['کارمند آزمایشی','مرخصی ساعتی','۱۰:۳۰','۱۲:۰۰'])assert.ok(explicit.text.includes(detail));
 const old=choose(explicit,'رد نهایی');
 assert.equal(store.history(owner).length,0);
 await tap(approve,4);
 const final=choose(events.at(-1),'تأیید نهایی');
 await tap(old,5);
 await tap(final,6,88,99);
 assert.equal(store.history(owner).length,0);
 await tap(final,7);
 assert.match(events.at(-1).text,/هنوز در فینتو انجام نشده است/);
 assert.match(events.at(-1).text,/شمارهٔ پیگیری: 7/);
 await tap(final,8);
 assert.equal(store.history(owner).length,1);
 assert.equal(store.history(owner)[0].action,'approve');
 assert.equal(store.history('88').length,0);
});
test('Read-only defaults, stale snapshot, multi-stage and changed selection all fail closed',async t=>{
 const {store,then}=fixture(t);
 let snap=await store.refresh(fixtureFinto([{...row,work_flow:[{status:0}]}]));
 assert.equal(snap.items[0].direct,false);
 assert.equal(store.issue(owner,row.id,snap.items[0].revision,'approve').status,'read-only');
 snap=await store.refresh(fixtureFinto());
 assert.equal(store.issue('88',row.id,snap.items[0].revision,'approve').status,'disabled');
 const token=store.issue(owner,row.id,snap.items[0].revision,'approve').token;
 const persisted=store.db.prepare('SELECT nonce,owner,action FROM confirmations').get();
 assert.equal(persisted.owner,owner);
 assert.equal(persisted.action,'approve');
 assert.match(persisted.nonce,/^[a-f0-9]{64}$/);
 assert.notEqual(persisted.nonce,token);
 then(at+4*60_000);
 assert.equal(store.confirm(owner,token,20).status,'stale');
 const newer=await store.refresh(fixtureFinto());
 const prior=store.issue(owner,row.id,newer.items[0].revision,'approve').token;
 const changed=await store.refresh(fixtureFinto([{...row,to_date:'1405/09/21 12:01'}]));
 assert.notEqual(changed.items[0].revision,newer.items[0].revision);
 assert.equal(store.confirm(owner,prior,21).status,'stale');
 assert.equal(store.history(owner).length,0);
 const readonly=new LeaveDecisionStore(temporary(t),{owner});
 try{assert.equal(readonly.confirm(owner,'a'.repeat(24),22).status,'disabled');}
 finally{readonly.close();}
});
test('Decision survives reopen; fresh exact state is checked, durable mutation checkpoint precedes the only click, and outcome is observed',async t=>{
 const {store,folder,now}=fixture(t);
 const {item,id,token}=await queue(store,'reject');
 assert.equal(store.confirm(owner,token,21).status,'used');
 const next=new LeaveDecisionStore(folder,{owner,now,enableDecisions:true});
 try{
  let observed=0, applied=0;
  const adapter={
   observe:async ctx=>{
    assert.equal(ctx.id,item.id);assert.equal(ctx.expectedRevision,item.revision);
    return ++observed===1?response(item):response(item,{status:'rejected',direct:false,sourceRevision:'new-version'});
   },
   apply:async ctx=>{
    assert.equal(next.job(owner,ctx.approvalId).status,'applying');
    assert.equal(ctx.action,'reject');applied++;
   },
  };
  assert.equal((await processExplicitLeaveDecision({store:next,owner,adapter})).status,'disabled');
  assert.equal(applied,0);
  const result=await processExplicitLeaveDecision({store:next,owner,adapter,allowMutation:true});
  assert.equal(result.status,'confirmed');
  assert.equal(result.id,id);
  assert.equal(applied,1);
  assert.equal((await processExplicitLeaveDecision({store:next,owner,adapter,allowMutation:true})).status,'idle');
 }finally{next.close();}
});
test('Changed, already-resolved and unverified observations cannot cause a click',async t=>{
 const {store}=fixture(t);
 for(const [i,mutation,status] of [
  [1,item=>response(item,{sourceRevision:'changed'}),'changed'],
  [2,item=>response(item,{status:'approved'}),'already-resolved'],
  [3,()=>undefined,'no-verification'],
 ]){
  // Use distinct request IDs because resolved/uncertain attempts deliberately hold an ID.
  const r={...row,id:'fixture-recheck-'+i};
  const snap=await store.refresh(fixtureFinto([r])), item=snap.items[0];
  const token=store.issue(owner,item.id,item.revision,'reject').token;
  assert.equal(store.confirm(owner,token,30+i).status,'queued');
  const result=await processExplicitLeaveDecision({store,owner,allowMutation:true,
   adapter:{observe:async()=>mutation(item),apply:assert.fail}});
  assert.equal(result.status,status);
 }
});
test('An ambiguous click is never repeated; reconciliation is read-only and terminal evidence decides the result',async t=>{
 const {store}=fixture(t), {item,id}=await queue(store);
 let click=0, reads=0;
 const adapter={
  observe:async()=>++reads===1?response(item):undefined,
  apply:async()=>{click++;throw new Error('simulated lost response');},
 };
 assert.equal((await processExplicitLeaveDecision({store,owner,adapter,allowMutation:true})).status,'uncertain');
 assert.equal((await processExplicitLeaveDecision({store,owner,adapter,allowMutation:true})).status,'idle');
 assert.equal(store.issue(owner,item.id,item.revision,'reject').status,'blocked');
 const observe=async()=>response(item,{status:'approved',direct:false});
 assert.equal((await reconcileExplicitLeaveDecision({store,owner,id,observe})).status,'confirmed');
 assert.equal(click,1);
});
test('Expired grant or process death after checkpoint never automatically requeues or retries',async t=>{
 const {store,then}=fixture(t), {item,id}=await queue(store);
 const job=store.claim(owner);
 assert.equal(job.id,id);
 assert.equal(store.authorize(owner,id,response(item)),true);
 then(at+4*60_000);
 assert.equal(store.claim(owner),null);
 assert.equal(store.job(owner,id).status,'uncertain');
 const fresh=await store.refresh(fixtureFinto([{...row,id:'other-request'}]));
 const x=fresh.items[0], token=store.issue(owner,x.id,x.revision,'reject').token;
 assert.equal(store.confirm(owner,token,21).status,'queued');
 then(at+40*60_000);
 assert.equal(store.claim(owner),null);
 assert.equal(store.job(owner,21).status,'expired');
});

test('A different terminal status after an attempted change is not reported as success',async t=>{
 const {store}=fixture(t), {item}=await queue(store,'reject');
 let reads=0,writes=0;
 const result=await processExplicitLeaveDecision({store,owner,allowMutation:true,adapter:{
  observe:async()=>++reads===1?response(item):response(item,{status:'approved',direct:false}),
  apply:async()=>{writes++;},
 }});
 assert.equal(result.status,'different-outcome');
 assert.equal(writes,1);
});

test('Regressed .012 rule: reused personnel code is allowed only with distinct official names and pending row IDs',async()=>{
 const calls=[], other={...staff[0],id:'another-fixture',first_name:'فرد دوم'};
 const source=fixtureFinto([row,{...row,id:'other-leave-id',person:{id:other.id,personnel_code:'071'}}],calls);
 source.persons=async()=>[staff[0],other];
 const result=await readPendingLeaves(source,at);
 assert.deepEqual(calls[0].codes,['071']);
 assert.deepEqual(new Set(result.items.map(x=>x.person.name)),new Set(['کارمند آزمایشی','فرد دوم آزمایشی']));
 await assert.rejects(readPendingLeaves({...source,persons:async()=>[staff[0],{...other,first_name:staff[0].first_name}]},at),/unverified-leave-roster/);
 await assert.rejects(readPendingLeaves({...source,requests:async()=>[{...row,person:{id:other.id,personnel_code:'999'}}]},at),/unverified-pending-leave-row/);
});
test('Existing ready-report navigation remains available and invalidates the earlier leave confirmation',async t=>{
 const {store,now}=fixture(t),events=[];
 await store.refresh(fixtureFinto());
 const app=makeApp({owner,now,leaveDecisions:store,bale:{
  answer:async()=>{},send:async(id,text,kb)=>events.push({text,kb}),edit:async(id,mid,text,kb)=>events.push({text,kb}),
 }});
 const tap=(data,id)=>app.callback(cb(data),id);
 await tap('v4:pending-leave',1);
 await tap(events.at(-1).kb.inline_keyboard[0][0].callback_data,2);
 await tap(choose(events.at(-1),'بررسی برای تأیید'),3);
 const confirm=choose(events.at(-1),'تأیید نهایی');
 await tap('v4:ready',4);
 assert.match(events.at(-1).text,/خروجی‌های آمادهٔ فینتو/);
 await tap(confirm,5);
 assert.match(events.at(-1).text,/هیچ تصمیم تازه‌ای ثبت نشد/);
 assert.equal(store.history(owner).length,0);
});
