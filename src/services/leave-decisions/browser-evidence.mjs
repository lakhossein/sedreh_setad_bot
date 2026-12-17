import {digest,exactObservation} from '../../domain/leave-decisions.mjs';

const origin='https://attendance.finto.ir';
const actions=['approve','reject'];
const stages=['pending','approved','rejected'];
const maxProfileAge=30*86400_000;
export const observationAgeMs=15_000;
const unsafe=/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u;
const label=x=>typeof x==='string'&&!!x.trim()&&x===x.trim()&&x.length<=150&&!unsafe.test(x);
const tabRef=x=>typeof x==='string'&&/^[A-Za-z0-9_-]{1,100}$/.test(x);
const keys=(value,exact)=>value&&typeof value==='object'&&!Array.isArray(value)&&
 Object.keys(value).length===exact.length&&exact.every(k=>Object.hasOwn(value,k));
const path=x=>typeof x==='string'&&/^\/[A-Za-z0-9/_-]{1,160}$/.test(x)&&!x.includes('//');
const fail=()=>{throw new Error('unverified-native-leave-ui');};

export function reviewedProfile(input,now){
 if(!keys(input,['schema','origin','pathname','company','verifiedAt','mode','observed','tabs','controls'])||
    input.schema!==1||input.origin!==origin||input.mode!=='finto-cua-observed'||!path(input.pathname)||
    !label(input.company)||!Number.isSafeInteger(input.verifiedAt)||input.verifiedAt>now||
    now-input.verifiedAt>=maxProfileAge||!keys(input.tabs,stages)||!keys(input.controls,actions))fail();
 const boundaries=['tenant','pending','approve','reject','approved','rejected','revision'];
 if(!keys(input.observed,boundaries)||boundaries.some(k=>input.observed[k]!==true))fail();
 const tabs=Object.fromEntries(stages.map(k=>{
   const value=input.tabs[k];
   if(!keys(value,['label','rowStatus'])||!label(value.label)||!label(value.rowStatus))fail();
   return [k,{label:value.label,rowStatus:value.rowStatus}];
 }));
 if(new Set(stages.map(k=>tabs[k].label)).size!==3||new Set(stages.map(k=>tabs[k].rowStatus)).size!==3)fail();
 const controls=Object.fromEntries(actions.map(k=>{
   const value=input.controls[k];
   // A dialog-opening control is not sufficient: this must be the only deciding click.
   if(!keys(value,['label','role','effect'])||!label(value.label)||value.role!=='button'||value.effect!=='one-final-click')fail();
   return [k,{label:value.label,role:value.role,effect:value.effect}];
 }));
 if(controls.approve.label===controls.reject.label)fail();
 const clean={origin,pathname:input.pathname,company:input.company,verifiedAt:input.verifiedAt,tabs,controls};
 return {...clean,id:digest(clean)};
}

export function browserEvidence(input,{profile,job,now,notBefore,stage,tab}){
 if(!keys(input,['native','observation'])||!input.native||!input.observation||
    !keys(input.observation,['verified','kind','item'])||
    !keys(input.observation.item?.person,['id','code','name']))fail();
 const row=exactObservation(input.observation), live=input.native;
 const pending=row.status==='pending';
 const allowed=['origin','pathname','company','companyMatches','tabId','observedAt','activeTab','rowStatus','matches','refreshed'];
 if(!keys(live,pending?[...allowed,'control']:allowed)||
    live.origin!==profile.origin||live.pathname!==profile.pathname||live.company!==profile.company||live.companyMatches!==1||
    !tabRef(live.tabId)||(tab!==undefined&&live.tabId!==tab)||live.matches!==1||live.refreshed!==true||
    !Number.isSafeInteger(live.observedAt)||live.observedAt<notBefore||live.observedAt>now||
    now-live.observedAt>=observationAgeMs||!Object.hasOwn(profile.tabs,row.status)||
    live.activeTab!==profile.tabs[row.status].label||live.rowStatus!==profile.tabs[row.status].rowStatus)fail();
 if(stage==='terminal'&&pending)fail();
 if(pending){
  const c=live.control, expected=profile.controls[job.action];
  if(!expected||!keys(c,['role','label','matches','enabled','visible','sameRow'])||
     c.role!==expected.role||c.label!==expected.label||c.matches!==1||
     c.enabled!==true||c.visible!==true||c.sameRow!==true)fail();
 }
 return {row,proof:input.observation,tabId:live.tabId,observedAt:live.observedAt};
}
