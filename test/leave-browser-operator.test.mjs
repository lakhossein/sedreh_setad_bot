import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {LeaveDecisionStore} from '../src/adapters/storage/leave-decision-store.mjs';
import {BrowserLeaveOperator} from '../src/services/leave-decisions/browser-operator.mjs';
import {reviewedProfile} from '../src/services/leave-decisions/browser-evidence.mjs';
import {runOperator} from '../src/services/leave-decisions/operator-cli.mjs';
import {repoRoot} from '../src/runtime/locations.mjs';

const time=Date.parse('2026-12-12T14:30Z'), owner='99';
const review={
 schema:1,origin:'https://attendance.finto.ir',pathname:'/fixture-only',company:'شرکت آزمایشی',
 verifiedAt:time-1000,mode:'finto-cua-observed',
 observed:{tenant:true,pending:true,approve:true,reject:true,approved:true,rejected:true,revision:true},
 tabs:{pending:{label:'در انتظار آزمایشی',rowStatus:'معلق آزمایشی'},
       approved:{label:'پذیرفته آزمایشی',rowStatus:'پذیرش آزمایشی'},
       rejected:{label:'ردشده آزمایشی',rowStatus:'رد آزمایشی'}},
 controls:{approve:{role:'button',label:'تأیید آزمایشی',effect:'one-final-click'},
           reject:{role:'button',label:'رد آزمایشی',effect:'one-final-click'}},
};
function readFinto(id='demo-private'){
 return {
  config:async()=>[{category_enName:'vacation',category_name:'مرخصی',category_items:[{
   enName:'hour',fa_name:'مرخصی ساعتی',configs:[{enName:'hour',fa_name:'مرخصی ساعتی',is_active:true}],
  }]}],
  persons:async()=>[{id:'p-1',personnel_code:'101',first_name:'کارمند',last_name:'نمونه'}],
  groups:async()=>[{id:'g-1'}],
  requests:async()=>[{id,status:'0',title:'مرخصی ساعتی',disable:false,work_flow:[],updated_at:'fixture-revision',
   from_date:'1405/09/21 10:30',to_date:'1405/09/21 12:00',person:{id:'p-1',personnel_code:'101'}}],
 };
}
function fixture(t,{enabled=true}={}){
 const dir=mkdtempSync(join(tmpdir(),'finto-browser-operator-fixture-'));
 let clock=time;
 const now=()=>clock;
 const store=new LeaveDecisionStore(dir,{owner,now,enableDecisions:true});
 t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
 const op=()=>new BrowserLeaveOperator({store,owner,profile:review,now,enabled});
 async function queue({decision='approve',id='301',request='demo-private'}={}){
  const snap=await store.refresh(readFinto(request)), item=snap.items[0];
  const offer=store.issue(owner,item.id,item.revision,decision);
  assert.equal(offer.status,'issued');
  assert.equal(store.confirm(owner,offer.token,id).status,'queued');
  return item;
 }
 function proof(item,{decision='approve',status='pending',tab='native-tab-a',native={},fields={}}={}){
  const {id,type,title,person,from,to,sourceRevision}=item;
  const n={origin:review.origin,pathname:review.pathname,company:review.company,companyMatches:1,tabId:tab,
   observedAt:now(),activeTab:review.tabs[status].label,rowStatus:review.tabs[status].rowStatus,matches:1,refreshed:true};
  if(status==='pending')n.control={role:'button',label:review.controls[decision].label,matches:1,enabled:true,visible:true,sameRow:true};
  return {observation:{verified:true,kind:'leave',item:{id,type,title,person,from,to,status,direct:status==='pending',sourceRevision,...fields}},
   native:{...n,...native}};
 }
 return {dir,store,now,op,queue,proof,advance:amount=>{clock+=amount;}};
}

test('default CLI and operator are disabled without touching profile, state or provider',async t=>{
 const fail=()=>assert.fail('default mode did not stay off');
 const {store}=fixture(t,{enabled:false});
 assert.equal(new BrowserLeaveOperator({store,owner,now:()=>time}).claim('1').stage,'disabled');
 const output=[];
 assert.equal(await runOperator({env:{},args:['claim','1'],read:fail,profile:fail,guard:fail,storeFor:fail,
   io:{log:x=>output.push(JSON.parse(x)),error:fail}}),2);
 assert.deepEqual(output,[{stage:'disabled',clickAuthorized:false,outcomeVerified:false}]);
 const compatible=spawnSync(process.execPath,['leave-operator-cli.mjs','peek'],{cwd:repoRoot,env:{PATH:process.env.PATH},encoding:'utf8',timeout:4000});
 assert.equal(compatible.status,2,compatible.stderr);
 assert.equal(JSON.parse(compatible.stdout).stage,'disabled');
});

test('claim requires exact named previously confirmed intent, and never creates or authorizes a decision',async t=>{
 const {op,store}=fixture(t);
 assert.deepEqual(op().peek().queued,[]);
 assert.equal(op().claim('301').stage,'blocked');
 const filter=await store.refresh(readFinto()), item=filter.items[0], oneUse=store.issue(owner,item.id,item.revision,'approve');
 assert.equal(op().claim('301').stage,'blocked');
 assert.equal(store.confirm(owner,oneUse.token,'301').status,'queued');
 assert.equal(store.confirm(owner,oneUse.token,'302').status,'used');
 assert.equal(op().claim('302').stage,'blocked');
 assert.deepEqual(op().peek().queued.map(x=>x.approvalId),['301']);
 const claimed=op().claim('301');
 assert.equal(claimed.stage,'claimed-without-click');
 assert.equal(claimed.clickAuthorized,false);
 assert.equal(store.job(owner,'301').status,'claimed');
 assert.equal(op().claim('301').stage,'blocked');
 const hash=store.db.prepare('SELECT key_hash FROM leave_browser_handoffs').get().key_hash;
 assert.match(hash,/^[a-f0-9]{64}$/);
 assert.notEqual(hash,claimed.claimKey);
});

test('fresh prepare grants no click; one commit is durable; exact terminal reload alone yields a notice',async t=>{
 const {op,queue,proof,advance,store}=fixture(t), item=await queue({decision:'reject'});
 const claim=op().claim('301');
 advance(20);
 const unchanged=store.db.prepare('SELECT * FROM leave_browser_handoffs').get();
 const inspected=op().inspect('301',claim.claimKey,proof(item,{decision:'reject'}));
 assert.equal(inspected.stage,'pending-inspected-without-click');
 assert.equal(inspected.clickAuthorized,false);
 assert.deepEqual(store.db.prepare('SELECT * FROM leave_browser_handoffs').get(),unchanged);
 const ready=op().prepare('301',claim.claimKey,proof(item,{decision:'reject'}));
 assert.equal(ready.clickAuthorized,false);
 assert.equal(ready.status,'claimed');
 assert.equal(op().prepare('301',claim.claimKey,proof(item,{decision:'reject'})).stage,'blocked');
 assert.equal(op().settle('301',null,proof(item,{status:'rejected'}),{reconcile:true}).stage,'blocked');
 advance(20);
 const before=proof(item,{decision:'reject'});
 const run=op().commit('301',ready.commitKey,before);
 assert.equal(run.clickAuthorized,true);
 assert.equal(run.outcomeVerified,false);
 assert.equal(run.action,'reject');
 assert.equal(store.job(owner,'301').status,'applying');
 assert.equal(op().commit('301',ready.commitKey,before).stage,'blocked');
 assert.equal(op().settle('301',null,proof(item,{status:'rejected'}),{reconcile:true}).stage,'blocked');
 advance(20);
 const done=op().settle('301',run.receiptKey,proof(item,{status:'rejected',fields:{sourceRevision:'new-after'}}));
 assert.equal(done.status,'confirmed');
 assert.equal(done.outcomeVerified,true);
 assert.equal(done.clickAuthorized,false);
 assert.equal(done.recipient,'configured-owner-private');
 assert.match(done.ownerNotice,/وضعیت نهایی در فینتو تأیید شد/);
 assert.equal(op().settle('301',run.receiptKey,proof(item,{status:'rejected'})).stage,'blocked');
});

test('spoofed origin, reused evidence, altered data and wrong control can never issue one-click authorization',async t=>{
 const {op,queue,proof,advance}=fixture(t);
 const cases=[
  p=>{p.native.origin='https://attendance.finto.ir.other.invalid';},
  p=>{p.native.companyMatches=2;},
  p=>{p.native.control.sameRow=false;},
  p=>{p.native.control.label=review.controls.reject.label;},
  p=>{p.observation.item.sourceRevision='new';},
  p=>{p.observation.item.person={...p.observation.item.person,note:'not allowed'};},
  p=>{p.native.tabId='other-tab';},
  p=>{p.native.observedAt-=20;},
 ];
 for(let i=0;i<cases.length;i++){
  const id=String(400+i), item=await queue({id,request:'fixture-'+i});
  const c=op().claim(id);advance(10);
  const p=op().prepare(id,c.claimKey,proof(item));advance(20);
  const obs=proof(item);cases[i](obs);
  const result=op().commit(id,p.commitKey,obs);
  assert.equal(result.clickAuthorized,false);
  assert.ok(['no-verification','changed'].includes(result.status));
 }
});

test('a matching already-resolved row closes a claim without authorizing or falsely attributing a click',async t=>{
 const {op,queue,proof,advance}=fixture(t), item=await queue();
 const c=op().claim('301');advance(100);
 const result=op().prepare('301',c.claimKey,proof(item,{status:'approved'}));
 assert.equal(result.status,'already-resolved');
 assert.equal(result.clickAuthorized,false);
 assert.equal(result.ownerNotice,undefined);
});

test('lost result before durable authorization burns the permit; after authorization only read-only reconcile is possible',async t=>{
 const {op,queue,proof,advance,store}=fixture(t);
 const prepare=async(id,item)=>{
  const c=op().claim(id);advance(10);
  const p=op().prepare(id,c.claimKey,proof(item));advance(10);
  return p;
 };
 const first=await queue(), p=await prepare('301',first);
 const authorize=store.authorize.bind(store);
 store.authorize=()=>{throw new Error('simulated process death between checkpoints');};
 assert.throws(()=>op().commit('301',p.commitKey,proof(first)),/simulated/);
 store.authorize=authorize;
 assert.equal(store.job(owner,'301').status,'claimed');
 assert.equal(op().commit('301',p.commitKey,proof(first)).stage,'blocked');
 advance(2*60_000+5);
 const next=await queue({id:'302',request:'other-fixture'}), second=await prepare('302',next);
 assert.equal(op().commit('302',second.commitKey,proof(next)).status,'applying'); // receipt lost
 assert.equal(op().commit('302',second.commitKey,proof(next)).stage,'blocked');
 advance(13_000);
 const unresolved=op().settle('302',null,proof(next),{reconcile:true});
 assert.equal(unresolved.status,'uncertain');
 assert.equal(unresolved.outcomeVerified,false);
 assert.equal(unresolved.ownerNotice,undefined);
 const before=proof(next,{status:'approved',native:{refreshed:false}});
 assert.equal(op().settle('302',null,before,{reconcile:true}).outcomeVerified,false);
 const wrongTab=proof(next,{status:'approved',native:{activeTab:review.tabs.rejected.label}});
 assert.equal(op().settle('302',null,wrongTab,{reconcile:true}).outcomeVerified,false);
 const done=op().settle('302',null,proof(next,{status:'rejected',tab:'reattached-tab',fields:{sourceRevision:'now-new'}}),{reconcile:true});
 assert.equal(done.status,'different-outcome');
 assert.equal(done.outcomeVerified,true);
 assert.match(done.ownerNotice,/متفاوت است/);
 assert.equal(op().settle('302',null,proof(next,{status:'approved'}),{reconcile:true}).stage,'blocked');
});

test('mock CLI requires private approved profile and lock, returns pending capability only on trusted path',async t=>{
 const {dir,store,queue,now}=fixture(t);
 await queue();
 const env={FINTO_LEAVE_OPERATOR:'reviewed-cua-v1',FINTO_LEAVE_UI_PROFILE:'/fixture',BALE_OWNER_ID:owner,STATE_DIR:dir};
 const output=[], errors=[];
 const log={log:x=>output.push(JSON.parse(x)),error:x=>errors.push(x)};
 let acquired=0;
 const common={env,now,io:log,guard:async()=>{acquired++;return {folder:dir,release(){acquired--;}};},
   storeFor:()=>new LeaveDecisionStore(dir,{owner,now,enableDecisions:true})};
 assert.throws(()=>reviewedProfile({...review,verifiedAt:time-31*86400_000},time),/unverified/);
 assert.equal(await runOperator({...common,args:['claim','301'],profile:()=>({...review,observed:{...review.observed,approved:false}})}),1);
 assert.equal(acquired,0);
 assert.equal(store.job(owner,'301').status,'queued');
 assert.equal(await runOperator({...common,args:['claim','301'],profile:()=>review}),0);
 assert.equal(acquired,0);
 assert.equal(output.at(-1).stage,'claimed-without-click');
 assert.equal(output.at(-1).clickAuthorized,false);
 assert.doesNotMatch(errors.join(' '),/fixture|نمونه|reviewed-cua-v1/);
});
