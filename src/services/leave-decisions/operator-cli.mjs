import {constants,openSync,closeSync,fstatSync,readSync} from 'node:fs';
import {LeaveDecisionStore} from '../../adapters/storage/leave-decision-store.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
import {reviewedProfile} from './browser-evidence.mjs';
import {BrowserLeaveOperator} from './browser-operator.mjs';

const maxInput=16*1024;
const contract='reviewed-cua-v1';
function jsonFd(fd){
 const bytes=Buffer.alloc(maxInput+1);
 let length=0;
 while(length<bytes.length){
  const n=readSync(fd,bytes,length,bytes.length-length,null);
  if(!n)break;
  length+=n;
 }
 if(!length||length>maxInput)throw new Error('leave-operator-input-size');
 return JSON.parse(bytes.toString('utf8',0,length));
}
function profileFor(path){
 if(typeof path!=='string'||!path.startsWith('/'))throw new Error('private-profile-path-required');
 const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const s=fstatSync(fd);
  if(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||s.size>maxInput||
     (typeof process.geteuid==='function'&&s.uid!==process.geteuid()))throw new Error('unsafe-leave-profile');
  return jsonFd(fd);
 }finally{closeSync(fd);}
}
async function sharedState(path){
 // Available in the integrated 0.0.12+ runtime. Fail closed if no coordinated
 // maintenance lock exists; a cutover and a browser handoff cannot race here.
 const {lockState}=await import('../../runtime/state-guard.mjs');
 return lockState(path);
}
const options=(x,fields)=>x&&typeof x==='object'&&!Array.isArray(x)&&
 Object.keys(x).every(k=>fields.includes(k))&&fields.every(k=>Object.hasOwn(x,k));

export async function runOperator({
 env=process.env,args=process.argv.slice(2),io=console,
 read=()=>jsonFd(0),profile=profileFor,guard=sharedState,now=Date.now,
 storeFor=(state,owner)=>new LeaveDecisionStore(state,{owner,enableDecisions:true,now}),
}={}){
 if(env.FINTO_LEAVE_OPERATOR!==contract){
  io.log(JSON.stringify({stage:'disabled',clickAuthorized:false,outcomeVerified:false}));
  return 2;
 }
 let store,lock;
 try{
  const [command,id,...extra]=args;
  if(!['peek','status','claim','inspect','prepare','commit','settle','uncertain','reconcile'].includes(command)||extra.length||
     (command==='peek'?id!==undefined:!/^[1-9]\d{0,15}$/.test(id??''))||
     !/^[1-9]\d{1,19}$/.test(env.BALE_OWNER_ID??'')||!env.STATE_DIR)throw new Error('invalid-operator-command');
  const inputProfile=profile(env.FINTO_LEAVE_UI_PROFILE);
  reviewedProfile(inputProfile,now());
  lock=await guard(env.STATE_DIR);
  store=storeFor(lock.folder??env.STATE_DIR,env.BALE_OWNER_ID);
  const worker=new BrowserLeaveOperator({store,owner:env.BALE_OWNER_ID,profile:inputProfile,enabled:true,now});
  let result;
  if(command==='peek')result=worker.peek();
  else if(command==='status')result=worker.status(id);
  else if(command==='claim')result=worker.claim(id);
  else{
   const doc=read();
   switch(command){
    case 'inspect':
     if(!options(doc,['claimKey','evidence']))throw new Error('invalid-inspect-input');
     result=worker.inspect(id,doc.claimKey,doc.evidence);break;
    case 'prepare':
     if(!options(doc,['claimKey','evidence']))throw new Error('invalid-prepare-input');
     result=worker.prepare(id,doc.claimKey,doc.evidence);break;
    case 'commit':
     if(!options(doc,['commitKey','evidence']))throw new Error('invalid-commit-input');
     result=worker.commit(id,doc.commitKey,doc.evidence);break;
    case 'settle':
     if(!options(doc,['receiptKey','evidence']))throw new Error('invalid-settle-input');
     result=worker.settle(id,doc.receiptKey,doc.evidence);break;
    case 'uncertain':
     if(!options(doc,['receiptKey']))throw new Error('invalid-uncertain-input');
     result=worker.settle(id,doc.receiptKey,null);break;
    case 'reconcile':
     if(!options(doc,['evidence']))throw new Error('invalid-reconcile-input');
     result=worker.settle(id,null,doc.evidence,{reconcile:true});break;
   }
  }
  io.log(JSON.stringify(result));
  return ['disabled','blocked','missing'].includes(result.stage)?2:0;
 }catch{
  // Never emit browser evidence, app payloads, owner details, tokens or raw paths in errors.
  io.error('Leave operator blocked; no click or successful provider outcome is implied.');
  return 1;
 }finally{try{store?.close();}finally{lock?.release();}}
}

if(isEntryPoint(import.meta.url))process.exitCode=await runOperator();
