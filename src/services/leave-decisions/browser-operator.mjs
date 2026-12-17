import {randomBytes,timingSafeEqual} from 'node:crypto';
import {ACTION_LABEL,decisionOutcome,digest} from '../../domain/leave-decisions.mjs';
import {browserEvidence,reviewedProfile} from './browser-evidence.mjs';

const claimMs=90_000, prepMs=30_000, clickMs=12_000, keepMs=30*86400_000;
const token=()=>randomBytes(16).toString('hex');
const shape=/^[a-f0-9]{32}$/;
const approvalId=value=>{
 if(typeof value!=='string'||!/^[1-9]\d{0,15}$/.test(value))throw new Error('leave-approval-id-required');
 return value;
};
function goodKey(stored,raw){
 if(typeof raw!=='string'||!shape.test(raw)||!/^[a-f0-9]{64}$/.test(stored??''))return false;
 return timingSafeEqual(Buffer.from(stored,'hex'),Buffer.from(digest(raw),'hex'));
}
const step=(job,stage,extra={})=>({stage,status:job.status,approvalId:job.id,...extra});
const blocked=()=>({stage:'blocked',clickAuthorized:false,outcomeVerified:false});

export class BrowserLeaveOperator {
 constructor({store,owner,profile,enabled=false,now=Date.now}){
  this.enabled=enabled===true&&store?.decisionAllowed(owner)===true;
  this.store=store;this.owner=owner;this.now=now;
  if(!this.enabled)return;
  this.profile=reviewedProfile(profile,this.now());
  store.db.exec(`CREATE TABLE IF NOT EXISTS leave_browser_handoffs (
    owner TEXT NOT NULL,id TEXT NOT NULL,profile TEXT NOT NULL,phase TEXT NOT NULL,
    key_hash TEXT NOT NULL, until INTEGER NOT NULL, seen INTEGER NOT NULL, tab TEXT NOT NULL,
    PRIMARY KEY(owner,id)
  );`);
 }
 record(id){
  return this.store.db.prepare('SELECT * FROM leave_browser_handoffs WHERE owner=? AND id=?')
   .get(this.owner,id);
 }
 stepKey(id,phase,secret,now,job){
  const current=this.record(id);
  if(!current||current.profile!==this.profile.id||current.phase!==phase||
     current.until<=now||job.expires<=now||!goodKey(current.key_hash,secret))return null;
  return current;
 }
 update(id,expected,phase,secret,until,seen,tab){
  const changed=this.store.db.prepare(
    'UPDATE leave_browser_handoffs SET phase=?,key_hash=?,until=?,seen=?,tab=? WHERE owner=? AND id=? AND phase=?'
  ).run(phase,secret?digest(secret):'',until,seen,tab,this.owner,id,expected).changes;
  if(changed!==1)throw new Error('leave-browser-step-not-confirmed');
 }
 peek(){
  if(!this.enabled)return {stage:'disabled'};
  const rows=this.store.db.prepare(
    "SELECT id,action,expires FROM decisions WHERE owner=? AND status='queued' AND expires>? ORDER BY created,id LIMIT 20"
  ).all(this.owner,this.now());
  return {stage:'read-only',count:rows.length,queued:rows.map(row=>({approvalId:row.id,action:row.action,expires:row.expires}))};
 }
 status(id){
  if(!this.enabled)return {stage:'disabled'};
  const job=this.store.job(this.owner,approvalId(id));
  return job?step(job,'read-only'): {stage:'missing'};
 }
 claim(id){
  if(!this.enabled)return {stage:'disabled'};
  id=approvalId(id);
  return this.store.transaction(()=>{
   const now=this.now();this.store.sweep(now);
   const job=this.store.job(this.owner,id);
   if(job?.status!=='queued'||!Object.hasOwn(ACTION_LABEL,job.action)||this.record(id)||
      this.store.db.prepare("SELECT id FROM decisions WHERE owner=? AND status IN ('claimed','applying') LIMIT 1").get(this.owner))
    return blocked();
   // A reference to an existing decision is not a new approval. Neither CLI nor
   // evidence can create a job: only the existing owner-confirmation path can.
   this.store.transition(this.owner,id,'queued','claimed',now);
   const claimKey=token(), expires=Math.min(job.expires,now+claimMs);
   this.store.db.prepare('INSERT INTO leave_browser_handoffs VALUES (?,?,?,?,?,?,?,?)')
    .run(this.owner,id,this.profile.id,'claimed',digest(claimKey),expires,now,'');
   this.store.db.prepare(`DELETE FROM leave_browser_handoffs WHERE owner=? AND seen<? AND
     NOT EXISTS (SELECT 1 FROM decisions d WHERE d.owner=leave_browser_handoffs.owner AND d.id=leave_browser_handoffs.id)`)
    .run(this.owner,now-keepMs);
   const item=job.item;
   return step({...job,status:'claimed'},'claimed-without-click',{claimKey,expires,
     clickAuthorized:false,outcomeVerified:false,action:job.action,
     item:{id:item.id,type:item.type,title:item.title,person:item.person,from:item.from,to:item.to,
      sourceRevision:item.sourceRevision,binding:item.binding,revision:item.revision}});
  });
 }
 retirement(job,record,phase,reason){
  this.store.transition(this.owner,job.id,'claimed',reason);
  this.update(job.id,phase,'retired',null,0,this.now(),record.tab);
  return step({...job,status:reason},'closed-without-click',{clickAuthorized:false,outcomeVerified:false});
 }
 inspect(id,claimKey,evidence){
  if(!this.enabled)return {stage:'disabled'};
  id=approvalId(id);
  const now=this.now(),job=this.store.job(this.owner,id);
  const record=job?.status==='claimed'?this.stepKey(id,'claimed',claimKey,now,job):null;
  if(!record)return blocked();
  let proof;
  try{proof=browserEvidence(evidence,{profile:this.profile,job,now,notBefore:record.seen,stage:'pending'});}
  catch{return blocked();}
  if(proof.row.binding!==job.item.binding||proof.row.status!=='pending'||!proof.row.direct||
     proof.row.revision!==job.item.revision)return blocked();
  return step(job,'pending-inspected-without-click',{clickAuthorized:false,outcomeVerified:false});
 }
 prepare(id,claimKey,evidence){
  if(!this.enabled)return {stage:'disabled'};
  id=approvalId(id);
  return this.store.transaction(()=>{
   const now=this.now(), job=this.store.job(this.owner,id);
   const record=job?.status==='claimed'?this.stepKey(id,'claimed',claimKey,now,job):null;
   if(!record)return blocked();
   let proof;
   try{proof=browserEvidence(evidence,{profile:this.profile,job,now,notBefore:record.seen,stage:'pending'});}
   catch{return this.retirement(job,record,'claimed','no-verification');}
   if(proof.row.binding!==job.item.binding)return this.retirement(job,record,'claimed','changed');
   if(proof.row.status!=='pending')return this.retirement(job,record,'claimed','already-resolved');
   if(!proof.row.direct||proof.row.revision!==job.item.revision)
    return this.retirement(job,record,'claimed','changed');
   const commitKey=token(), expires=Math.min(record.until,job.expires,now+prepMs);
   this.update(id,'claimed','prepared',commitKey,expires,proof.observedAt,proof.tabId);
   return step(job,'prepared-without-click',{commitKey,expires,clickAuthorized:false,outcomeVerified:false});
  });
 }
 commit(id,commitKey,evidence){
  if(!this.enabled)return {stage:'disabled'};
  id=approvalId(id);
  const prepared=this.store.transaction(()=>{
   const now=this.now(), job=this.store.job(this.owner,id);
   const record=job?.status==='claimed'?this.stepKey(id,'prepared',commitKey,now,job):null;
   if(!record)return {reply:blocked()};
   let proof;
   try{proof=browserEvidence(evidence,{profile:this.profile,job,now,notBefore:record.seen+1,stage:'pending',tab:record.tab});}
   catch{return {reply:this.retirement(job,record,'prepared','no-verification')};}
   if(proof.row.binding!==job.item.binding)return {reply:this.retirement(job,record,'prepared','changed')};
   if(proof.row.status!=='pending')return {reply:this.retirement(job,record,'prepared','already-resolved')};
   if(!proof.row.direct||proof.row.revision!==job.item.revision)
    return {reply:this.retirement(job,record,'prepared','changed')};
   const receiptKey=token(), expires=Math.min(job.expires,now+clickMs);
   // Consume the prepared key *first*. Process death in between cannot re-issue a click.
   this.update(id,'prepared','consumed',receiptKey,expires,now,record.tab);
   return {proof,job,receiptKey,expires};
  });
  if(prepared.reply)return prepared.reply;
  const {proof,job,receiptKey,expires}=prepared;
  if(this.now()>=expires||!this.store.authorize(this.owner,id,proof.proof)||this.now()>=expires)
   return blocked();
  return step({...job,status:'applying'},'one-click-possible',{
   receiptKey,expires,clickAuthorized:true,outcomeVerified:false,action:job.action,
   control:{role:'button',name:this.profile.controls[job.action].label,tabId:proof.tabId},
  });
 }
 settle(id,receiptKey,evidence,{reconcile=false}={}){
  if(!this.enabled)return {stage:'disabled'};
  id=approvalId(id);
  const now=this.now(), job=this.store.job(this.owner,id), record=this.record(id);
  if(!record||record.profile!==this.profile.id||record.phase!=='consumed'||!job||
     !['applying','uncertain'].includes(job.status))return blocked();
  // Ordinary settlement belongs to the operator who held the click receipt. Lost
  // receipts can be reconciled only after expiry, always without a click.
  if(reconcile?record.until>=now:!goodKey(record.key_hash,receiptKey))return blocked();
  let proof;
  try{proof=browserEvidence(evidence,{profile:this.profile,job,now,notBefore:record.seen+1,stage:'terminal',
    ...(!reconcile?{tab:record.tab}:{})});}catch{}
  const result=this.store.settle(this.owner,id,proof?.proof);
  const final=this.store.job(this.owner,id);
  const verified=['confirmed','different-outcome'].includes(result);
  return step(final,'read-only-reconciliation',{
   clickAuthorized:false,outcomeVerified:verified,
   // settle returns null to every observer after a terminal transition. Do not
   // offer a second notification (including after an ambiguous downstream send).
   ...(verified?{ownerNotice:decisionOutcome(final),recipient:'configured-owner-private'}:{}),
  });
 }
}
