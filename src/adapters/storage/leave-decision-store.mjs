import {DatabaseSync} from 'node:sqlite';
import {randomBytes} from 'node:crypto';
import {existsSync,lstatSync,mkdirSync,chmodSync} from 'node:fs';
import {resolve} from 'node:path';
import {validRange} from '../../domain/report-range.mjs';
import {ACTION_LABEL,TERMINAL,digest,exactObservation,readPendingLeaves,stableId} from '../../domain/leave-decisions.mjs';

export const FRESH_LEAVE_MS=3*60_000;
const CONFIRM_MS=5*60_000;
const EXPLICIT_GRANT_MS=30*60_000;
const CLAIM_MS=2*60_000;
const APPLY_MS=3*60_000;
const QUEUE_LIMIT=20;
const KEEP_MS=30*86400000;
const privateId=v=>/^[1-9]\d{1,19}$/.test(v??'');
const opaque=v=>typeof v==='string'&&/^[a-f0-9]{24}$/.test(v);
const revision=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const workId=v=>{
 const result=String(v);
 if(!/^[1-9]\d{0,15}$/.test(result))throw new Error('invalid-leave-job-id');
 return result;
};
const holding="'queued','claimed','applying','uncertain','confirmed','already-resolved','different-outcome'";
const working="'queued','claimed','applying','uncertain'";

export class LeaveDecisionStore {
 constructor(folder,{owner,owners,now=Date.now,enableDecisions=false,busyMs=50}={}){
  const allOwners=owners??[owner];
  if(!privateId(owner)||!Array.isArray(allOwners)||!allOwners.length||
     allOwners.some(id=>!privateId(id))||!allOwners.includes(owner)||
     typeof now!=='function'||!Number.isSafeInteger(busyMs)||busyMs<0||busyMs>4000)
   throw new Error('invalid-leave-store-options');
  const base=resolve(folder),path=resolve(base,'leave-decisions.sqlite');
  mkdirSync(base,{recursive:true,mode:0o700});
  const mode=lstatSync(base);
  if(!mode.isDirectory()||(mode.mode&0o077)!==0)throw new Error('nonprivate-leave-state');
  for(const file of [path,path+'-wal',path+'-shm'])if(existsSync(file)&&!lstatSync(file).isFile())throw new Error('invalid-leave-state-file');
  this.owner=owner;this.owners=new Set(allOwners);this.now=now;this.enabled=enableDecisions===true;
  this.db=new DatabaseSync(path);
  try{
   chmodSync(path,0o600);
   this.db.exec(`
    PRAGMA busy_timeout=${busyMs};
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS pending_head (owner TEXT PRIMARY KEY, serial INTEGER NOT NULL, captured INTEGER NOT NULL,
       from_date TEXT NOT NULL,to_date TEXT NOT NULL,items TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS pending_refresh (owner TEXT PRIMARY KEY, serial INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS decisions (owner TEXT NOT NULL,id TEXT NOT NULL,request TEXT NOT NULL, revision TEXT NOT NULL,
       action TEXT NOT NULL, payload TEXT NOT NULL,status TEXT NOT NULL,created INTEGER NOT NULL,expires INTEGER NOT NULL,touched INTEGER NOT NULL,
       PRIMARY KEY(owner,id));
    CREATE TABLE IF NOT EXISTS confirmations (owner TEXT NOT NULL, nonce TEXT NOT NULL, request TEXT NOT NULL, revision TEXT NOT NULL,
       action TEXT NOT NULL, until INTEGER NOT NULL, PRIMARY KEY(owner,nonce));
    CREATE UNIQUE INDEX IF NOT EXISTS one_held_decision ON decisions(owner,request) WHERE status IN (${holding});
   `);
   for(const suffix of ['-wal','-shm'])if(existsSync(path+suffix))chmodSync(path+suffix,0o600);
  }catch(e){this.db.close();throw e;}
 }
 transaction(fn){
  this.db.exec('BEGIN IMMEDIATE');
  try{const out=fn();this.db.exec('COMMIT');return out;}
  catch(e){this.db.exec('ROLLBACK');throw e;}
 }
 sameOwner(owner){return typeof owner==='string'&&this.owners.has(owner);}
 decisionAllowed(owner){return this.enabled&&this.sameOwner(owner);}
 snapshot(owner=this.owner){
  if(!this.sameOwner(owner))return null;
  const rec=this.db.prepare('SELECT * FROM pending_head WHERE owner=?').get(owner);
  if(!rec)return null;
  if(!Number.isSafeInteger(rec.captured)||Buffer.byteLength(rec.items)>1_500_000)throw new Error('invalid-leave-state');
  const items=JSON.parse(rec.items);
  if(!Array.isArray(items)||items.length>500)throw new Error('invalid-leave-state');
  const t=this.now();
  return {captured:rec.captured,range:{from:rec.from_date,to:rec.to_date},items,
   fresh:rec.captured<=t&&t-rec.captured<FRESH_LEAVE_MS};
 }
 async refresh(finto,owner=this.owner){
  if(!this.sameOwner(owner))throw new Error('unverified-leave-owner');
  const start=this.now();
  const {serial}=this.db.prepare(`INSERT INTO pending_refresh VALUES(?,1) ON CONFLICT(owner) DO UPDATE
     SET serial=pending_refresh.serial+1 RETURNING serial`).get(owner);
  const verified=await readPendingLeaves(finto,start);
  const captured=this.now();
  if(!Number.isSafeInteger(captured)||captured<start||captured-start>FRESH_LEAVE_MS)
   throw new Error('expired-source-reading');
  const r=validRange(verified.range),payload=JSON.stringify(verified.items);
  if(Buffer.byteLength(payload)>1_500_000)throw new Error('leave-snapshot-too-large');
  this.db.prepare(`INSERT INTO pending_head VALUES(?,?,?,?,?,?) ON CONFLICT(owner) DO UPDATE SET
    serial=excluded.serial,captured=excluded.captured,from_date=excluded.from_date,to_date=excluded.to_date,items=excluded.items
    WHERE excluded.serial>pending_head.serial AND excluded.captured>=pending_head.captured`)
   .run(owner,serial,captured,r.from,r.to,payload);
  return this.snapshot(owner);
 }
 item(owner,id){
  if(!stableId(id)||!this.sameOwner(owner))return null;
  const snap=this.snapshot(owner);
  const item=snap?.items.find(row=>row.id===id);
  if(!item)return null;
  return {item,snapshot:snap,canDecide:this.decisionAllowed(owner)&&snap.fresh&&item.direct&&!this.blocking(owner,id)};
 }
 blocking(owner,id){
  const t=this.now();
  return this.db.prepare(`SELECT status FROM decisions WHERE owner=? AND request=? AND status IN (${holding})
    AND NOT (status='queued' AND expires<=?) AND NOT (status='claimed' AND (expires<=? OR touched<=?)) LIMIT 1`)
   .get(owner,id,t,t,t-CLAIM_MS);
 }
 issue(owner,request,expectedRevision,action){
  if(!this.decisionAllowed(owner)||!stableId(request)||!revision(expectedRevision)||!Object.hasOwn(ACTION_LABEL,action))
   return {status:'disabled'};
  return this.transaction(()=>{
   const t=this.now();this.sweep(t);
   const record=this.item(owner,request);
   if(!record?.snapshot.fresh||record.item.revision!==expectedRevision)return {status:'stale'};
   if(!record.item.direct)return {status:'read-only'};
   if(!record.canDecide)return {status:'blocked'};
   const token=randomBytes(12).toString('hex');
   const until=Math.min(t+CONFIRM_MS,record.snapshot.captured+FRESH_LEAVE_MS);
   this.db.prepare('DELETE FROM confirmations WHERE owner=? AND (until<=? OR request=?)').run(owner,t,request);
   this.db.prepare('INSERT INTO confirmations VALUES(?,?,?,?,?,?)').run(owner,digest(token),request,expectedRevision,action,until);
   return {status:'issued',token,until,item:record.item};
  });
 }
 cancel(owner,token){
  if(!this.sameOwner(owner)||!opaque(token))return false;
  return this.db.prepare('DELETE FROM confirmations WHERE owner=? AND nonce=?').run(owner,digest(token)).changes===1;
 }
 confirm(owner,token,jobId){
  if(!this.decisionAllowed(owner)||!opaque(token))return {status:'disabled'};
  const id=workId(jobId);
  return this.transaction(()=>{
   const row=this.db.prepare('SELECT * FROM confirmations WHERE owner=? AND nonce=?').get(owner,digest(token));
   if(!row)return {status:'used'};
   this.db.prepare('DELETE FROM confirmations WHERE owner=? AND nonce=?').run(owner,digest(token));
   const t=this.now();
   if(row.until<=t)return {status:'stale'};
   this.sweep(t);
   const found=this.item(owner,row.request);
   if(!found?.snapshot.fresh||found.item.revision!==row.revision||!found.item.direct)return {status:'stale'};
   if(!found.canDecide)return {status:'blocked'};
   if(this.db.prepare('SELECT id FROM decisions WHERE owner=? AND id=?').get(owner,id))return {status:'used'};
   if(this.db.prepare(`SELECT COUNT(*) n FROM decisions WHERE owner=? AND status IN (${working})`).get(owner).n>=QUEUE_LIMIT)
    return {status:'full'};
   this.db.prepare('INSERT INTO decisions VALUES(?,?,?,?,?,?,?,?,?,?)').run(owner,id,row.request,row.revision,row.action,
    JSON.stringify(found.item),'queued',t,t+EXPLICIT_GRANT_MS,t);
   return {status:'queued',id,item:found.item,action:row.action};
  });
 }
 sweep(t=this.now()){
  this.db.prepare("UPDATE decisions SET status='expired', touched=? WHERE owner=? AND ((status='queued' AND expires<=?) OR (status='claimed' AND (touched<=? OR expires<=?)))")
   .run(t,this.owner,t,t-CLAIM_MS,t);
  this.db.prepare("UPDATE decisions SET status='uncertain', touched=? WHERE owner=? AND status='applying' AND touched<=?")
   .run(t,this.owner,t-APPLY_MS);
  this.db.prepare('DELETE FROM confirmations WHERE owner=? AND until<=?').run(this.owner,t);
  // Keep all uncertain outcomes. Retire old private payloads only for attempts known not to have entered a mutating step.
  this.db.prepare("DELETE FROM decisions WHERE owner=? AND touched<? AND status IN ('expired','changed','no-verification')")
   .run(this.owner,t-KEEP_MS);
 }
 job(owner,id){
  if(!this.sameOwner(owner))return null;
  const x=this.db.prepare('SELECT * FROM decisions WHERE owner=? AND id=?').get(owner,workId(id));
  return x?{id:x.id,owner:x.owner,item:JSON.parse(x.payload),action:x.action,status:x.status,created:x.created,expires:x.expires,touched:x.touched}:null;
 }
 history(owner,limit=10){
  if(!this.sameOwner(owner)||!Number.isInteger(limit)||limit<1||limit>20)return [];
  return this.db.prepare('SELECT id FROM decisions WHERE owner=? ORDER BY touched DESC,id DESC LIMIT ?').all(owner,limit).map(row=>this.job(owner,row.id));
 }
 claim(owner){
  if(!this.decisionAllowed(owner))return null;
  return this.transaction(()=>{
   const t=this.now();this.sweep(t);
   if(this.db.prepare("SELECT id FROM decisions WHERE owner=? AND status IN ('claimed','applying') LIMIT 1").get(owner))return null;
   const next=this.db.prepare("SELECT id FROM decisions WHERE owner=? AND status='queued' ORDER BY created,id LIMIT 1").get(owner);
   if(!next)return null;
   this.transition(owner,next.id,'queued','claimed',t);
   return this.job(owner,next.id);
  });
 }
 transition(owner,id,from,to,t=this.now()){
  if(!this.decisionAllowed(owner))throw new Error('leave-decisions-disabled');
  const changes={
   queued:['claimed'],
   claimed:['applying','changed','no-verification','already-resolved','expired'],
   applying:['confirmed','different-outcome','uncertain'],
   uncertain:['confirmed','different-outcome'],
  };
  if(!changes[from]?.includes(to))throw new Error('invalid-leave-transition');
  const updated=this.db.prepare('UPDATE decisions SET status=?,touched=? WHERE owner=? AND id=? AND status=?')
   .run(to,t,owner,workId(id),from);
  if(updated.changes!==1)throw new Error('leave-job-transition-not-confirmed');
  return to;
 }
 authorize(owner,id,proof){
  if(!this.decisionAllowed(owner))return false;
  return this.transaction(()=>{
   const t=this.now(),work=this.job(owner,id);
   if(!work||work.status!=='claimed')return false;
   if(t>=work.expires||t-work.touched>=CLAIM_MS){this.transition(owner,id,'claimed','expired',t);return false;}
   let live;
   try{live=exactObservation(proof);}
   catch{this.transition(owner,id,'claimed','no-verification',t);return false;}
   if(live.binding!==work.item.binding){this.transition(owner,id,'claimed','changed',t);return false;}
   if(live.status!=='pending'){this.transition(owner,id,'claimed','already-resolved',t);return false;}
   if(!live.direct||live.revision!==work.item.revision){this.transition(owner,id,'claimed','changed',t);return false;}
   this.transition(owner,id,'claimed','applying',t);
   return true;
  });
 }
 settle(owner,id,proof){
  if(!this.decisionAllowed(owner))return null;
  return this.transaction(()=>{
   const work=this.job(owner,id);
   if(!work||!['applying','uncertain'].includes(work.status))return null;
   let live;
   try{live=exactObservation(proof);}catch{}
   if(!live||live.binding!==work.item.binding||live.status==='pending'){
    return work.status==='uncertain'?'uncertain':this.transition(owner,id,'applying','uncertain');
   }
   return this.transition(owner,id,work.status,live.status===TERMINAL[work.action]?'confirmed':'different-outcome');
  });
 }
 close(){this.db.close();}
}
