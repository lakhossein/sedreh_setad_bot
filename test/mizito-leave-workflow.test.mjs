import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {MizitoLeaveStore} from '../src/adapters/storage/mizito-leave-store.mjs';
import {APPROVED_TAG, managerCommand, MizitoLeaveWorkflow} from '../src/services/leave-decisions/mizito-workflow.mjs';
import {decisionRecord} from '../src/domain/leave-decisions.mjs';

function setup(t,{result='approved',action='approve',daily=false}={}){
 const folder=mkdtempSync(join(tmpdir(),'mizito-leave-fixture-'));
 let store=new MizitoLeaveStore(folder);
 t.after(()=>{store.close();rmSync(folder,{recursive:true,force:true});});
 const now=Date.parse('2026-12-17T15:00:00Z');
 const requestDay=daily?'1405/09/26':'1405/09/27';
 const item={id:'req_1',type:daily?'daily':'hourly',title:daily?'مرخصی استحقاقی روزانه':'مرخصی ساعتی',
  from:requestDay+(daily?'':' 10:30'),to:requestDay+(daily?'':' 12:00'),
  person:{id:'p1',code:'101',name:'کارمند نمونه'},status:'pending',direct:true,sourceRevision:'rev-1'};
 const binding=decisionRecord(item).binding;
 const effects=[], tags=[];
 let message, status=item.status;
 let reply={verified:true,explicit:true,unambiguous:true,letterId:'letter-1',correlation:binding,
  authorId:'manager-1',decisionId:'decision-1',action,at:now};
 const directory={resolve:async()=>({verified:true,personId:'p1',employeeId:'employee-1',managerId:'manager-1',
  managerName:'مدیر نمونه',employeeHonorific:'آقای',managerHonorific:'آقای'})};
 const observation={verified:true,personId:'p1',binding};
 const finto={observe:async()=>({verified:true,kind:'leave',observedAt:now,registeredAt:'1405/09/26 18:38',item:{...item,status}}),
  balance:async()=>({...observation,scope:'annual-entitlement',remaining:'۴ روز و ۲ ساعت',asOf:'1405/09/26'}),
  attendance:async()=>({...observation,complete:true,days:[requestDay],from:requestDay,to:requestDay,observedAt:now}),
  decide:async()=>{effects.push('Finto');status=result;}};
 const mizito={createPrivateLetter:async arg=>{effects.push('open');message=arg;return mizito.readPrivateLetter();},
  readPrivateLetter:async()=>({verified:true,private:true,letterId:'letter-1',tags,...message}),
  readDecision:async()=>reply,tagLetter:async({tag})=>{effects.push('tag');tags.push(tag);},
  postOutcome:async arg=>{effects.push('letter');return {verified:true,private:true,...arg};}};
 const bale={reportLeaveOutcome:async arg=>{
  effects.push('Bale');return {verified:true,private:true,...arg};
 }};
 const cfg={store,finto,mizito,bale,directory,senderId:'owner-1',baleOwnerId:'bale-owner-1',now:()=>now,enabled:true};
 return {cfg,id:item.id,item,effects,message:()=>message,tags,
  reply:delta=>{reply={...reply,...delta};},reopen:()=>{store.close();store=new MizitoLeaveStore(folder);return {...cfg,store};}};
}

test('opens exactly one private letter with both authenticated recipients, balance and recorded attendance',async t=>{
 const f=setup(t),w=new MizitoLeaveWorkflow(f.cfg);
 await Promise.all([w.open(f.id),w.open(f.id)]);
 assert.equal(await w.open(f.id),'awaiting-manager');
 assert.deepEqual(f.effects,['open']);
 assert.deepEqual(f.message().recipientIds,['employee-1','manager-1']);
 assert.equal(f.message().senderId,'owner-1');
 assert.match(f.message().body,/از ساعت ۱۰:۳۰ تا ۱۲:۰۰/);
 assert.match(f.message().body,/۴ روز و ۲ ساعت/);
 assert.match(f.message().body,/در همین تاریخ در فینتو تردد ثبت شده است/);
});
test('ignores questions, ambiguous statements and non-manager replies',async t=>{
 const f=setup(t),w=new MizitoLeaveWorkflow(f.cfg);
 await w.open(f.id);
 f.reply({explicit:false});
 assert.equal(await w.review(f.id),'awaiting-manager');
 f.reply({explicit:true,unambiguous:false});
 assert.equal(await w.review(f.id),'awaiting-manager');
 f.reply({unambiguous:true,authorId:'employee-1'});
 assert.equal(await w.review(f.id),'awaiting-manager');
 assert.deepEqual(f.effects,['open']);
});
test('tags before approving, verifies official outcome, then reports exactly once in both destinations',async t=>{
 const f=setup(t),w=new MizitoLeaveWorkflow(f.cfg);
 await w.open(f.id);
 assert.equal(await w.review(f.id),'complete');
 assert.equal(await new MizitoLeaveWorkflow(f.reopen()).review(f.id),'complete');
 assert.deepEqual(f.tags,[APPROVED_TAG]);
 assert.deepEqual(f.effects,['open','tag','Finto','letter','Bale']);
});
test('rejects only when requested, without using approval tag',async t=>{
 const f=setup(t,{action:'reject',result:'rejected'}),w=new MizitoLeaveWorkflow(f.cfg);
 await w.open(f.id);
 assert.equal(await w.review(f.id),'complete');
 assert.deepEqual(f.effects,['open','Finto','letter']);
});
test('a Finto mutation with no verified terminal outcome never retries or notifies',async t=>{
 const f=setup(t,{result:'pending'}),w=new MizitoLeaveWorkflow(f.cfg);
 await w.open(f.id);
 assert.equal(await w.review(f.id),'finto-uncertain');
 assert.equal(await new MizitoLeaveWorkflow(f.reopen()).review(f.id),'finto-uncertain');
 assert.deepEqual(f.effects,['open','tag','Finto']);
});
test('unverified approval tag stops before Finto; an ambiguous note is not read as success',async t=>{
 const f=setup(t),w=new MizitoLeaveWorkflow(f.cfg);
 f.cfg.mizito.tagLetter=async()=>f.effects.push('tag');
 await w.open(f.id);
 assert.equal(await w.review(f.id),'tag-uncertain');
 assert.equal(await w.review(f.id),'tag-uncertain');
 assert.deepEqual(f.effects,['open','tag']);
});
test('a changed manager mapping leaves the request untouched',async t=>{
 const f=setup(t),w=new MizitoLeaveWorkflow(f.cfg);
 await w.open(f.id);
 f.cfg.directory.resolve=async()=>({verified:true,personId:'p1',employeeId:'employee-1',managerId:'manager-2'});
 assert.equal(await w.review(f.id),'manager-changed');
 assert.deepEqual(f.effects,['open']);
});
test('a failed or ambiguous letter send is not repeated',async t=>{
 const f=setup(t),w=new MizitoLeaveWorkflow(f.cfg);
 f.cfg.mizito.createPrivateLetter=async()=>{f.effects.push('send');throw Error('unconfirmed');};
 assert.equal(await w.open(f.id),'opening');
 assert.equal(await new MizitoLeaveWorkflow(f.reopen()).open(f.id),'opening');
 assert.deepEqual(f.effects,['send']);
});
test('the workflow is disabled by default and refuses unverified personnel data before any send',async t=>{
 const f=setup(t);
 assert.equal(await new MizitoLeaveWorkflow({...f.cfg,enabled:false}).open(f.id),'disabled');
 f.cfg.finto.balance=async()=>({verified:false});
 await assert.rejects(()=>new MizitoLeaveWorkflow(f.cfg).open(f.id),/balance-not-verified/);
 assert.deepEqual(f.effects,[]);
});

test('manager command parser distinguishes standalone approvals and rejections from discussion',async()=>{
 assert.equal(managerCommand('تأیید می‌کنم'),'approve');
 assert.equal(managerCommand('رد می‌کنم'),'reject');
 assert.equal(managerCommand('تایید است'),'approve');
 for(const text of ['تأیید؟','رد نشود','تایید نمی کنم','آیا تأیید شده؟','اگر تأیید شد اطلاع بده','رد می‌کنم؟','رد می‌کنم ولی بهتر است صحبت کنیم','تأیید\nرد','«تأیید»'])
  assert.equal(managerCommand(text),null);
});

test('a removed approval tag prevents the Finto change after the initial verification',async t=>{
 const f=setup(t);
 const read=f.cfg.mizito.readPrivateLetter;
 let witnessed=false;
 f.cfg.mizito.readPrivateLetter=async()=>{
  const proof=await read();
  if(proof.tags.includes(APPROVED_TAG)) {
   if(witnessed) return {...proof,tags:[]};
   witnessed=true;
  }
  return proof;
 };
 const w=new MizitoLeaveWorkflow(f.cfg);
 await w.open(f.id);
 assert.equal(await w.review(f.id),'approval-tag-missing');
 assert.deepEqual(f.effects,['open','tag']);
});

test('an unverified or mismatched Bale delivery does not count as complete',async t=>{
 const f=setup(t);
 f.cfg.bale.reportLeaveOutcome=async arg=>({verified:true,private:true,...arg,recipientId:'wrong-fixture'});
 const w=new MizitoLeaveWorkflow(f.cfg);
 await w.open(f.id);
 assert.equal(await w.review(f.id),'bale-report-uncertain');
 assert.equal(await w.review(f.id),'bale-report-uncertain');
});

test('daily pilot: reproduces the approved letter format and completes simulated decision only after the matching reply',async t=>{
 const f=setup(t,{daily:true}),w=new MizitoLeaveWorkflow(f.cfg);
 f.reply({explicit:false});
 assert.equal(await w.open(f.id),'awaiting-manager');
 assert.equal(await w.review(f.id),'awaiting-manager');
 assert.deepEqual(f.effects,['open']);
 const {body,bodyHtml}=f.message();
 assert.match(body,/^سلام وقت بخیر\.\n\nآقای کارمند نمونه برای پنج‌شنبه ۲۶ آذر ۱۴۰۵ درخواست مرخصی استحقاقی روزانه \(یک روز کامل\) دارند\./);
 assert.match(body,/زمان ثبت درخواست در فینتو: ۱۸:۳۸\./);
 assert.match(body,/ماندهٔ مرخصی استحقاقی سالانه ایشان: ۴ روز و ۲ ساعت\./);
 assert.match(body,/آقای مدیر نمونه، لطفاً درخواست ایشان را تعیین وضعیت \(تایید \/ رد\) فرمایید\.$/);
 assert.match(bodyHtml,/<strong>آقای کارمند نمونه .+ دارند\.<\/strong>/);
 assert.equal((bodyHtml.match(/<strong>/g)||[]).length,1);
 const approval=managerCommand('تایید می کنم');
 f.reply({explicit:true,action:approval,authorId:'owner-1'});
 assert.equal(await w.review(f.id),'awaiting-manager');
 assert.deepEqual(f.effects,['open']);
 // The manager attribution below is confined to this test fixture.
 f.reply({authorId:'manager-1'});
 assert.equal(await w.review(f.id),'complete');
 assert.deepEqual(f.effects,['open','tag','Finto','letter','Bale']);
 assert.equal(await new MizitoLeaveWorkflow(f.reopen()).review(f.id),'complete');
 assert.deepEqual(f.effects,['open','tag','Finto','letter','Bale']);
});

test('no made-up registration time, yearly balance, or manager name can populate the letter',async t=>{
 const f=setup(t),w=new MizitoLeaveWorkflow(f.cfg);
 const observe=f.cfg.finto.observe;
 f.cfg.finto.observe=async()=>({...await observe(),registeredAt:undefined});
 await assert.rejects(()=>w.open(f.id),/registration-not-verified/);
 f.cfg.finto.observe=observe;
 const balance=f.cfg.finto.balance;
 f.cfg.finto.balance=async item=>({...await balance(item),scope:'monthly'});
 await assert.rejects(()=>w.open(f.id),/balance-not-verified/);
 f.cfg.finto.balance=balance;
 const directory=f.cfg.directory.resolve;
 f.cfg.directory.resolve=async id=>({...await directory(id),managerName:undefined});
 await assert.rejects(()=>w.open(f.id),/manager-name-not-verified/);
 assert.deepEqual(f.effects,[]);
});
