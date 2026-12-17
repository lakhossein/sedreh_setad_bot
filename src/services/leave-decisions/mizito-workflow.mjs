import {digest, exactObservation, stableId, TERMINAL} from '../../domain/leave-decisions.mjs';
import {dateValue} from '../../domain/attendance.mjs';
import {leaveLetter} from './mizito-letter.mjs';

export const APPROVED_TAG='مرخصی تأیید شده';
const controlled=/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u;
const freshMs=30_000;
const isText=(x,n=100)=>typeof x==='string'&&x.length>0&&x.length<=n&&!controlled.test(x)&&x.trim()===x;
const tie=(p,item)=>p?.verified===true&&p.personId===item.person.id&&p.binding===item.binding;
const datesOf=item=>[item.from.slice(0,10),item.to.slice(0,10)];
const cleanDate=x=>typeof x==='string'&&/^\d{4}\/\d{2}\/\d{2}$/.test(x);
const isDecision=(d,r,now)=>d?.verified===true&&d.explicit===true&&d.unambiguous===true&&
 d.letterId===r.letterId&&d.correlation===r.item.binding&&d.authorId===r.recipientIds[1]&&
 stableId(d.decisionId)&&Object.hasOwn(TERMINAL,d.action)&&Number.isSafeInteger(d.at)&&d.at>=r.openedAt&&d.at<=now;

/** Strict text-only fallback for replies that the adapter authenticated as original manager replies. */
export function managerCommand(text){
 if(!isText(text,40))return null;
 const exact=text.normalize('NFKC').replace(/[يى]/gu,'ی').replace(/\u200c/gu,' ');
 if(new Set(['تأیید','تایید','تأیید می کنم','تایید می کنم','تأیید میکنم','تایید میکنم','تأیید است','تایید است']).has(exact))return 'approve';
 if(new Set(['رد','رد می کنم','رد میکنم']).has(exact))return 'reject';
 return null;
}

const sameUsers=(actual,expected)=>Array.isArray(actual)&&actual.length===expected.length&&
 [...actual].sort().every((id,i)=>id===[...expected].sort()[i]);

function recipients(mapping,item){
 if(mapping?.verified!==true||mapping.personId!==item.person.id||
    ![mapping.employeeId,mapping.managerId].every(stableId)||mapping.employeeId===mapping.managerId)
  throw new Error('mizito-identity-not-verified');
 return [mapping.employeeId,mapping.managerId];
}

function metrics(balance,attendance,item,now){
 const [from,to]=datesOf(item);
 if(!tie(balance,item)||balance.scope!=='annual-entitlement'||!isText(balance.remaining)||!isText(balance.asOf,35)||!cleanDate(balance.asOf))
  throw new Error('official-leave-balance-not-verified');
 if(!tie(attendance,item)||attendance.complete!==true||attendance.from!==from||attendance.to!==to||
    !Array.isArray(attendance.days)||attendance.days.length>365||new Set(attendance.days).size!==attendance.days.length||
    attendance.days.some(day=>!cleanDate(day)||day<from||day>to)||!Number.isSafeInteger(attendance.observedAt)||
    attendance.observedAt>now||now-attendance.observedAt>freshMs)
  throw new Error('attendance-conflict-not-verified');
 return [...attendance.days].sort();
}

function registeredTime(proof){
 const raw=proof.registeredAt;
 if(typeof raw!=='string'||!/^\d{4}\/\d{2}\/\d{2} (?:[01]\d|2[0-3]):[0-5]\d$/.test(raw))
  throw new Error('official-leave-registration-not-verified');
 dateValue(raw.slice(0,10));
 return raw;
}

const honorifics=new Set(['آقای','خانم']);
function letterNames(mapping){
 if(!isText(mapping?.managerName))throw new Error('mizito-manager-name-not-verified');
 return {managerName:mapping.managerName,
  employeeHonorific:honorifics.has(mapping.employeeHonorific)?mapping.employeeHonorific:'',
  managerHonorific:honorifics.has(mapping.managerHonorific)?mapping.managerHonorific:''};
}

function letterProof(proof,r,senderId,letterId){
 return proof?.verified===true&&proof.private===true&&stableId(proof.letterId)&&
  (!letterId||letterId===proof.letterId)&&proof.senderId===senderId&&
  proof.correlation===r.item.binding&&sameUsers(proof.recipientIds,r.recipientIds);
}

function requireAdapter(adapter,methods){
 if(!adapter||methods.some(m=>typeof adapter[m]!=='function'))throw new Error('mizito-leave-adapter-required');
}

export class MizitoLeaveWorkflow{
 constructor({store,mizito,finto,bale,directory,senderId,baleOwnerId,now=Date.now,enabled=false}){
  this.enabled=enabled===true;
  if(this.enabled){
   if(!stableId(senderId)||!stableId(baleOwnerId)||typeof now!=='function')throw new Error('invalid-mizito-leave-config');
   requireAdapter(store,['get','insert','move']);
   requireAdapter(mizito,['createPrivateLetter','readPrivateLetter','readDecision','tagLetter','postOutcome']);
   requireAdapter(finto,['observe','balance','attendance','decide']);
   requireAdapter(bale,['reportLeaveOutcome']);
   requireAdapter(directory,['resolve']);
  }
  Object.assign(this,{store,mizito,finto,bale,directory,senderId,baleOwnerId,now});
 }
 observation(proof,id){
  const item=exactObservation(proof),at=proof.observedAt,now=this.now();
  if(item.id!==id||!Number.isSafeInteger(at)||at>now||now-at>freshMs)
   throw new Error('live-finto-leave-not-verified');
  return item;
 }
 async open(requestId){
  if(!this.enabled)return 'disabled';
  if(!stableId(requestId))throw new Error('invalid-finto-leave-id');
  const existing=this.store.get(requestId);
  if(existing)return existing.phase;
  const source=await this.finto.observe(requestId);
  const item=this.observation(source,requestId);
  if(item.status!=='pending'||!item.direct)return 'not-actionable';
  const [mapping,balance,attendance]=await Promise.all([
   this.directory.resolve(item.person.id),this.finto.balance(item),this.finto.attendance(item)]);
  const recipientIds=recipients(mapping,item),days=metrics(balance,attendance,item,this.now());
  const registeredAt=registeredTime(source),names=letterNames(mapping);
  const currentProof=await this.finto.observe(requestId);
  const current=this.observation(currentProof,requestId);
  if(current.revision!==item.revision||registeredTime(currentProof)!==registeredAt)return 'changed';
  const record={item,recipientIds,openedAt:this.now()};
  if(!this.store.insert(requestId,record))return this.store.get(requestId).phase;
  try{
   const proof=await this.mizito.createPrivateLetter({senderId:this.senderId,recipientIds,correlation:item.binding,...leaveLetter({item,balance,days,registeredAt,...names})});
   if(!letterProof(proof,record,this.senderId))return 'opening';
   const {letterId}=proof;
   this.store.move(requestId,'opening','awaiting-manager',{...record,letterId});
   return 'awaiting-manager';
  }catch{return 'opening';}
 }
 /** Only an authenticated decision control, or an explicitly typed command on its own, is actionable in the adapter contract. */
 async review(requestId){
  if(!this.enabled)return 'disabled';
  if(!stableId(requestId))throw new Error('invalid-finto-leave-id');
  const got=this.store.get(requestId);
  if(!got)return 'missing';
  const {phase,...r}=got;
  if(phase==='awaiting-manager'){
   const letter=await this.mizito.readPrivateLetter(r.letterId);
   if(!letterProof(letter,r,this.senderId,r.letterId))return 'unverified-letter';
   const mapping=await this.directory.resolve(r.item.person.id);
   if(!recipients(mapping,r.item).every((id,i)=>r.recipientIds[i]===id))return 'manager-changed';
   const d=await this.mizito.readDecision(r.letterId);
   if(!isDecision(d,r,this.now()))return 'awaiting-manager';
   const current=this.observation(await this.finto.observe(requestId),requestId);
   if(current.revision!==r.item.revision)return 'changed';
   const next={...r,action:d.action,decisionId:d.decisionId};
   const updated=this.store.move(requestId,'awaiting-manager',d.action==='approve'?'tag-ready':'finto-ready',next);
   if(!updated)return this.store.get(requestId).phase;
   return this.review(requestId);
  }
  if(phase==='tag-ready'){
   if(!this.store.move(requestId,phase,'tag-uncertain',r))return this.store.get(requestId).phase;
   try{
    await this.mizito.tagLetter({letterId:r.letterId,tag:APPROVED_TAG,correlation:r.item.binding});
    const proof=await this.mizito.readPrivateLetter(r.letterId);
    if(!letterProof(proof,r,this.senderId,r.letterId)||!Array.isArray(proof.tags)||!proof.tags.includes(APPROVED_TAG))
     return 'tag-uncertain';
    this.store.move(requestId,'tag-uncertain','finto-ready',r);
   }catch{return 'tag-uncertain';}
   return this.review(requestId);
  }
  if(phase==='finto-ready'){
   const letter=await this.mizito.readPrivateLetter(r.letterId);
   if(!letterProof(letter,r,this.senderId,r.letterId))return 'unverified-letter';
   const mapping=await this.directory.resolve(r.item.person.id);
   if(!recipients(mapping,r.item).every((id,i)=>r.recipientIds[i]===id))return 'manager-changed';
   if(r.action==='approve'&&(!Array.isArray(letter.tags)||!letter.tags.includes(APPROVED_TAG)))
    return 'approval-tag-missing';
   const d=await this.mizito.readDecision(r.letterId);
   if(!isDecision(d,r,this.now())||d.decisionId!==r.decisionId||d.action!==r.action)
    return 'decision-changed';
   const current=this.observation(await this.finto.observe(requestId),requestId);
   if(current.revision!==r.item.revision)return 'changed';
   if(!this.store.move(requestId,phase,'finto-uncertain',r))return this.store.get(requestId).phase;
   try{
    await this.finto.decide({item:current,action:r.action,decisionId:r.decisionId});
    const final=this.observation(await this.finto.observe(requestId),requestId);
    if(final.binding!==r.item.binding||final.status!==TERMINAL[r.action])return 'finto-uncertain';
    this.store.move(requestId,'finto-uncertain','letter-report-ready',{...r,confirmedAt:this.now()});
   }catch{return 'finto-uncertain';}
   return this.review(requestId);
  }
  if(phase==='letter-report-ready'||phase==='bale-report-ready'){
   const letter=phase==='letter-report-ready';
   const uncertain=letter?'letter-report-uncertain':'bale-report-uncertain';
   if(letter&&!letterProof(await this.mizito.readPrivateLetter(r.letterId),r,this.senderId,r.letterId))return 'unverified-letter';
   if(!this.store.move(requestId,phase,uncertain,r))return this.store.get(requestId).phase;
   const {item}=r;
   const outcome={correlation:digest([item.binding,r.decisionId,r.action]),status:TERMINAL[r.action],confirmedAt:r.confirmedAt,
    text:[item.person.name+' | '+item.title,item.from+' تا '+item.to,
     r.action==='approve'?'تأیید در فینتو ثبت شد.':'رد در فینتو ثبت شد.'].join('\n')};
   try{
    const receipt=await (letter?this.mizito.postOutcome({letterId:r.letterId,...outcome}):this.bale.reportLeaveOutcome({recipientId:this.baleOwnerId,...outcome}));
    if(receipt?.verified!==true||receipt.private!==true||receipt.correlation!==outcome.correlation||
       (letter ? receipt.letterId!==r.letterId : receipt.recipientId!==this.baleOwnerId))return uncertain;
    this.store.move(requestId,uncertain,letter&&r.action==='approve'?'bale-report-ready':'complete',r);
   }catch{return uncertain;}
   return letter?this.review(requestId):'complete';
  }
  // Any in-flight write lacking read-back verification is held for manual reconciliation.
  return phase;
 }
}
