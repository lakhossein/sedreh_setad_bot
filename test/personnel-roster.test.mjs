import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {PersonnelRoster,officialPersonnel} from '../src/adapters/storage/personnel-roster.mjs';
import {Finto} from '../src/adapters/finto/client.mjs';
import {OriginalExports} from '../src/adapters/finto/original-exports.mjs';
import {run as runCache} from '../src/services/cache/main.mjs';
import {run as runExports} from '../src/services/exports/main.mjs';
import {runBot} from '../src/services/bot/main.mjs';
import {dispatchBatch} from '../src/services/bot/poll.mjs';
import {makeApp} from '../app.mjs';

const at=Date.parse('2026-12-12T14:30:00Z');
const env=state=>({STATE_DIR:state,BALE_OWNER_ID:'99',FINTO_CACHE_MODE:'external',FINTO_SCAN_MODE:'external'});
const official=(id,first,last,code,active=true)=>({id,first_name:first,last_name:last,personnel_code:code,is_active:active});
const active=official('employee-a','نام','نمونه','007');
const old=official('employee-b','نام','نمونه','008',false);
const answer=data=>new Response(JSON.stringify(data),{status:200});
const callback=(data,from=99,chat=99,type='private')=>({id:'staff-picker',data,from:{id:from},message:{chat:{id:chat,type},message_id:1}});
const text=(value,id=99)=>({text:value,from:{id},chat:{id,type:'private'},date:at/1000});
const start='v4:cx:vd:1405:c';
const quiet={log(){},error(){}};
const fresh=t=>{
 const path=mkdtempSync(join(tmpdir(),'sedreh-personnel-test-'));
 t.after(()=>rmSync(path,{force:true,recursive:true}));
 return path;
};
const press=(app,data,id=1)=>app.callback(callback(data),id);
const button=(kb,label)=>kb.inline_keyboard.flat().find(b=>b.text===label);
const firstPick=kb=>kb.inline_keyboard.flat().find(b=>b.callback_data.includes(':s:'));

test('Official full-roster endpoint is injected, persists minimum fields privately, and a failed refresh keeps last timestamp',async t=>{
 const path=fresh(t), requests=[];
 let clock=at, malformed=false;
 const source=new Finto('fixture-token',async(url,init)=>{
  requests.push({url,method:init.method});
  return answer(malformed?{data:[active],meta:{last_page:2}}:{data:[{...active,address:'not retained'},old]});
 });
 const roster=new PersonnelRoster(path,{now:()=>clock});
 try{
  const record=await roster.refresh(source);
  assert.deepEqual(record,{captured:at,people:[
   {id:active.id,name:'نام نمونه',code:'007',active:true},
   {id:old.id,name:'نام نمونه',code:'008',active:false},
  ]});
  assert.deepEqual(requests,[{url:'https://attapi.finto.ir/api/v1/custom/persons',method:'GET'}]);
  assert.equal(statSync(join(path,'personnel-roster.sqlite')).mode&0o777,0o600);
  clock+=90000;malformed=true;
  await assert.rejects(roster.refresh(source));
  assert.deepEqual(roster.snapshot(),record);
 }finally{roster.close();}
 const reopened=new PersonnelRoster(path);
 try{assert.equal(reopened.snapshot().people[1].active,false);}
 finally{reopened.close();}
});
test('An older concurrent roster result and duplicate/malformed identities cannot replace newer verified snapshot',async t=>{
 const path=fresh(t);
 const a=new PersonnelRoster(path,{now:()=>at}),b=new PersonnelRoster(path,{now:()=>at});
 let release;
 const incomplete=new Promise(r=>{release=r;});
 try{
  const first=a.refresh({persons:async()=>incomplete});
  await b.refresh({persons:async()=>[old]});
  release([active]);
  await first;
  assert.equal(a.snapshot().people[0].id,old.id);
  for(const rows of [[active,{...old,personnel_code:active.personnel_code}],[{...active,is_active:undefined}],[]]){
   await assert.rejects(a.refresh({persons:async()=>rows}));
   assert.equal(b.snapshot().captured,at);
   assert.equal(b.snapshot().people[0].id,old.id);
  }
 }finally{a.close();b.close();}
});
test('External cache entry point persists the same roster without exposing person records in logs',async t=>{
 const path=fresh(t), logs=[], calls=[];
 const fintoFor=()=>({
  persons:async filter=>{calls.push(filter);return filter?[active]:[active,old];},
  config:async()=>[{category_name:'مرخصی',category_enName:'vacation',category_items:[{enName:'vacation'}]}],
  groups:async()=>[{id:'test-group'}],
  requests:async()=>[],
  timesheet:async()=>[] // An unrelated hours error must not discard a good personnel snapshot.
 });
 const args={env:env(path),args:['force'],io:{log:s=>logs.push(s),error:assert.fail},fintoFor};
 assert.equal(await runCache(args),2);
 assert.equal(calls.filter(x=>x===false).length,1);
 const msg=JSON.parse(logs[0]);assert.equal(msg.roster,'updated');assert.ok(msg.stamps.roster);
 assert.ok(!logs[0].includes(active.id)&&!logs[0].includes('نام نمونه'));
 const roster=new PersonnelRoster(path);
 try{assert.equal(roster.snapshot().people.length,2);}
 finally{roster.close();}
});
test('Real bot entry-point keeps the roster private and uses stable paginated opaque selection for duplicate names',async t=>{
 const path=fresh(t), sent=[], ack=[];
 const roster=new PersonnelRoster(path);
 const bonus=Array.from({length:9},(_,i)=>official('p-'+i,'آزمایش','شخص '+i,'20'+i));
 await roster.refresh({persons:async()=>[active,old,...bonus]});
 roster.close();
 const states=new OriginalExports(path);
 t.after(()=>states.close());
 const bale={
  me:async()=>({is_bot:true}),webhook:async()=>({}),
  edit:async(owner,mid,body,kb)=>{sent.push({owner,body,kb,mid});return {message_id:2};},
  send:async(owner,body,kb)=>{sent.push({owner,body,kb});return {message_id:3};},
  answer:async(id,body)=>ack.push({id,body}),
 };
 await runBot({env:env(path),io:quiet,log:quiet,
  linkFor:()=>({prewarm(){},close(){}}),
  clients:()=>({bale,finto:new Proxy({}, {get(){assert.fail('Bot picker must not read Finto on a foreground click');}})}),
  poll:async runtime=>{
   await dispatchBatch([{update_id:1,callback_query:callback(start,98,99)},{update_id:2,callback_query:callback(start,99,99,'group')}],runtime);
   assert.equal(sent.length,0);assert.equal(ack.length,0);
   await dispatchBatch([{update_id:3,callback_query:callback(start)}],runtime);
   const first=sent.at(-1);
   assert.equal(first.mid,1);assert.equal(first.owner,'99');
   assert.match(first.body,/آخرین دریافت فهرست/);
   assert.equal(first.kb.inline_keyboard.flat().filter(b=>b.callback_data.includes(':s:')).length,8);
   const next=button(first.kb,'صفحهٔ بعد').callback_data;
   assert.ok(!next.includes(active.id)&&Buffer.byteLength(next)<64);
   await dispatchBatch([{update_id:4,callback_query:callback(next,98,99)}],runtime);
   assert.equal(sent.length,1);
   await dispatchBatch([{update_id:5,callback_query:callback(next)}],runtime);
   const tail=sent.at(-1);
   assert.equal(tail.kb.inline_keyboard.flat().filter(b=>b.callback_data.includes(':s:')).length,2);
   const inactive=button(tail.kb,'پرسنل غیرفعال').callback_data;
   await dispatchBatch([{update_id:6,callback_query:callback(inactive)}],runtime);
   const choice=firstPick(sent.at(-1).kb);
   assert.match(choice.text,/نام نمونه.*کد ۰۰۸/);
   assert.ok(!choice.callback_data.includes(old.id)&&!choice.callback_data.includes(old.personnel_code));
   await dispatchBatch([{update_id:7,callback_query:callback(choice.callback_data)}],runtime);
   const result=sent.at(-1);
   assert.match(result.body,/\*پرسنل:\* نام نمونه/);
   const submit=button(result.kb,'ثبت درخواست').callback_data;
   await dispatchBatch([{update_id:8,callback_query:callback(submit,98,98)}],runtime);
   assert.equal(states.claim(),null);
   await dispatchBatch([{update_id:9,callback_query:callback(submit)}],runtime);
   assert.match(sent.at(-1).body,/شمارهٔ پیگیری: 9/);
  }});
 assert.deepEqual(states.claim().scope.person,{id:old.id,name:'نام نمونه',code:'008'});
 assert.ok(sent.every(x=>x.owner==='99'));
});
test('Replacing roster or starting again invalidates old callback identities, and a text name never queues',async t=>{
 const path=fresh(t), messages=[];
 let clock=at;
 const roster=new PersonnelRoster(path,{now:()=>clock});
 t.after(()=>roster.close());
 await roster.refresh({persons:async()=>[active]});
 const queued=[];
 const app=makeApp({now:()=>clock,owner:'99',roster,originals:{
  peekReport:()=>null,requestReport:(_,spec)=>{queued.push(spec);return 'queued';}
 },bale:{
  answer:async()=>{},send:async(_,body,kb)=>messages.push({body,kb}),edit:async(_,id,body,kb)=>messages.push({body,kb}),
 }});
 await press(app,start);
 const picked=firstPick(messages.at(-1).kb).callback_data;
 await app.message(text('نام نمونه'));
 assert.match(messages.at(-1).body,/از دکمه‌های بالا/);
 assert.deepEqual(queued,[]);
 await press(app,picked);
 const confirm=button(messages.at(-1).kb,'ثبت درخواست').callback_data;
 clock++;
 await roster.refresh({persons:async()=>[{...active,personnel_code:'444'}]});
 await press(app,confirm);
 assert.match(messages.at(-1).body,/تغییر کرده/);
 assert.deepEqual(queued,[]);
 await press(app,start);
 const oldButton=firstPick(messages.at(-1).kb).callback_data;
 await app.message(text('/start'));
 await press(app,oldButton);
 assert.deepEqual(queued,[]);
 clock=at+25*60*60_000;
 await press(app,start);
 assert.match(messages.at(-1).body,/در دسترس نیست/);
 assert.ok(button(messages.at(-1).kb,'تازه‌سازی فهرست پرسنل'));
});
test('Export worker binds selected ID/code even when another official employee has the same name',async t=>{
 const path=fresh(t), worker=[];
 const db=new OriginalExports(path);
 t.after(()=>db.close());
 const spec={kind:'vacation-details',year:1405,scope:{person:{id:old.id,name:'نام نمونه',code:'008'}}};
 db.requestReport(5,spec);
 const options={env:env(path),args:['claim'],io:{log:v=>worker.push(JSON.parse(v)),error:assert.fail},
  fintoFor:()=>({persons:async filter=>{assert.equal(filter,false);return [active,old];}}),
  baleFor:()=>({send:assert.fail})};
 assert.equal(await runExports(options),0);
 assert.deepEqual(worker[0].scope.person,spec.scope.person);
});

test('Manual refresh from an empty picker sends the receipt before fetching and displays fresh buttons',async t=>{
 const path=fresh(t), roster=new PersonnelRoster(path,{now:()=>at});
 t.after(()=>roster.close());
 const events=[];
 const app=makeApp({owner:'99',now:()=>at,roster,
  finto:{persons:async flag=>{
   assert.equal(flag,false);assert.match(events.at(-1).body,/شمارهٔ پیگیری: 20/);
   return [active];
  }},
  bale:{answer:async()=>{},send:async(_,body,kb)=>events.push({body,kb}),edit:async(_,id,body,kb)=>events.push({body,kb})}});
 await press(app,start,10);
 assert.match(events.at(-1).body,/دسترس نیست/);
 await press(app,button(events.at(-1).kb,'تازه‌سازی فهرست پرسنل').callback_data,20);
 assert.ok(firstPick(events.at(-1).kb));
 assert.equal(roster.snapshot().captured,at);
});

test('Official roster permits a reused code only when the exact names distinguish staff',()=>{
 const a=official('u1','نمونه','اول','17');
 const b=official('u2','نمونه','دوم','17');
 assert.equal(officialPersonnel([a,b]).length,2);
 assert.throws(()=>officialPersonnel([a,{...a,id:'u3'}]),/duplicate/);
});
