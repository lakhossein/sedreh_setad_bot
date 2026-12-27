import {escape} from './format.mjs';
import {createHash} from 'node:crypto';
import {jalali,normalize,periodDays,TZ} from './attendance.mjs';
import {duration} from './leave.mjs';
import {personIdentity} from './report-catalog.mjs';

const stable=/^[A-Za-z0-9_-]{1,100}$/;
const label=/^مرخصی(?:\s|$|[(:])/u;
const dayMs=86400000;
const states=Object.freeze(['pending','approved','rejected']);
const clock=new Intl.DateTimeFormat('en-GB',{timeZone:TZ,hourCycle:'h23',hour:'2-digit',minute:'2-digit'});
const unsafe=/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u;
export const ACTION_LABEL=Object.freeze({approve:'تأیید',reject:'رد'});
export const TERMINAL=Object.freeze({approve:'approved',reject:'rejected'});
export const stableId=x=>typeof x==='string'&&stable.test(x);
export const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const sameKeys=(x,keys)=>Object.keys(x).every(k=>keys.includes(k));

function clean(value,max=125){
 if(typeof value!=='string'||unsafe.test(value)||value.length>max)throw new Error('unverified-leave-text');
 const text=value.normalize('NFKC').replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/[\u200c\s]+/gu,' ').trim();
 if(!text||text.length>max)throw new Error('unverified-leave-text');
 return text;
}
function datePart(value){
 if(typeof value!=='string'||value.length>35)throw new Error('unverified-leave-date');
 const text=normalize(value);
 const maybeZ=/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(text);
 const m=/^(\d{4})[-/](\d{2})[-/](\d{2})(?:[ T]([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?)?$/.exec(text);
 if(!m&&!maybeZ)throw new Error('unverified-leave-date');
 if(maybeZ){
  const instant=new Date(text);
  if(!Number.isFinite(+instant)||instant.toISOString().slice(0,19)!==text.slice(0,19))throw new Error('unverified-leave-date');
  return jalali(instant)+' '+clock.format(instant);
 }
 const original=m.slice(1,4).join('/');
 let date=original;
 if(/^20/.test(original)){
  const iso=original.replaceAll('/','-');
  const instant=new Date(iso+'T12:00:00Z');
  if(!Number.isFinite(+instant)||instant.toISOString().slice(0,10)!==iso)throw new Error('unverified-leave-date');
  date=jalali(instant);
 }else periodDays(date,date);
 return date+(m[4]?' '+m[4]+':'+m[5]:'');
}
function sourceMeta(data){
 if(data===undefined||data===null||data==='')return '';
 if(typeof data!=='string'||data.length>64||!/^[A-Za-z0-9:/ ._+-]+$/.test(data))throw new Error('invalid-provider-revision');
 return data;
}
export function decisionRecord(input) {
 if(!input||!stableId(input.id)||!stableId(input.type)||!states.includes(input.status)||
    typeof input.direct!=='boolean')
  throw new Error('unverified-leave-decision-record');
 const title=clean(input.title);
 if(!label.test(title))throw new Error('not-leave');
 const start=datePart(input.from),end=datePart(input.to);
 if(start>end)throw new Error('reversed-leave-dates');
 const person=personIdentity({...input.person,name:clean(input.person?.name)});
 const basis={id:input.id,type:input.type,title,person,
  from:start,to:end};
 const binding=digest(basis);
 const state={...basis,status:input.status,direct:input.direct,sourceRevision:sourceMeta(input.sourceRevision)};
 return {...state,binding,revision:digest(state),duration:duration(title,start,end)};
}
export function activeLeaveTypes(config) {
 if(!Array.isArray(config))throw new Error('unverified-leave-type-catalog');
 const sections=config.filter(c=>c?.category_enName==='vacation'&&clean(c.category_name)==='مرخصی');
 if(sections.length!==1||!Array.isArray(sections[0].category_items))throw new Error('unverified-leave-type-catalog');
 const others=new Set(config.filter(c=>c!==sections[0]).flatMap(c=>(c?.category_items??[]).flatMap(i=>[i?.enName,...(i?.configs??[]).map(c=>c?.enName)])));
 const out=new Map();
 for(const item of sections[0].category_items){
  if(!Array.isArray(item?.configs))continue;
  for(const c of item.configs){
   if(c?.is_active!==true)continue;
   if(!stableId(c.enName)||others.has(c.enName)||out.has(c.enName))throw new Error('ambiguous-leave-type');
   const titles=new Set([c.fa_name,...(c.enName===item.enName?[item.fa_name]:[])].filter(x=>x!==undefined&&x!==null&&x!=='').map(x=>clean(x)));
   if(!titles.size||[...titles].some(t=>!label.test(t)))throw new Error('unverified-leave-title');
   out.set(c.enName,titles);
  }
 }
 if(!out.size||out.size>30)throw new Error('no-verified-active-leave-type');
 return out;
}
function decisionRange(now) {
 if(!Number.isSafeInteger(now)||now<0)throw new Error('bad-leave-snapshot-clock');
 return {from:jalali(new Date(now-30*dayMs)),to:jalali(new Date(now+30*dayMs))};
}
function readRoster(people){
 if(!Array.isArray(people)||people.length>1000)throw new Error('invalid-leave-roster');
 const byId=new Map(), identity=new Set();
 for(const p of people){
  const code=String(p?.personnel_code??'').trim();
  const name=clean([p?.first_name,p?.last_name].filter(x=>typeof x==='string'&&x.trim()).join(' '));
  const person=personIdentity({id:p?.id,code,name});
  // A code alone is not an identity: valid Finto records may reuse it for different names.
  const discriminator=JSON.stringify([person.code,person.name]);
  if(byId.has(person.id)||identity.has(discriminator))throw new Error('unverified-leave-roster');
  byId.set(person.id,person);identity.add(discriminator);
 }
 return byId;
}
// This adapter only uses official, nonmutating methods already supported by the Finto client.
export async function readPendingLeaves(finto,at=Date.now()) {
 const range=decisionRange(at);
 const [catalog,people,groups]=await Promise.all([finto.config(),finto.persons(false),finto.groups()]);
 const types=activeLeaveTypes(catalog), roster=readRoster(people);
 if(!Array.isArray(groups)||!groups.length||groups.length>200||groups.some(g=>!stableId(g?.id))||
    new Set(groups.map(g=>g.id)).size!==groups.length)throw new Error('unverified-leave-group');
 const gids=groups.map(g=>g.id), codes=[...new Set([...roster.values()].map(p=>p.code))];
 const seen=new Set(), items=[];
 for(const [type,titles] of types){
  if(!codes.length)break;
  const rows=await finto.requests(range,type,gids,codes);
  if(!Array.isArray(rows)||rows.length+items.length>500)throw new Error('leave-list-incomplete');
  for(const r of rows){
   const person=roster.get(r?.person?.id);
   if(!person||String(r.person.personnel_code??'').trim()!==person.code||![0,'0'].includes(r.status)||!titles.has(clean(r.title))||
     !stableId(r.id)||seen.has(r.id))throw new Error('unverified-pending-leave-row');
   seen.add(r.id);
   const data=decisionRecord({id:r.id,type,title:r.title,person,from:r.from_date,to:r.to_date,
    status:'pending',direct:r.disable===false&&Array.isArray(r.work_flow)&&r.work_flow.length===0,sourceRevision:r.updated_at});
   if(data.from.slice(0,10)>range.to||data.to.slice(0,10)<range.from)throw new Error('leave-outside-window');
   items.push(data);
  }
 }
 return {range,items:items.sort((a,b)=>a.from.localeCompare(b.from)||a.person.name.localeCompare(b.person.name,'fa')||a.id.localeCompare(b.id))};
}

export function exactObservation(value) {
 if(value?.verified!==true||value.kind!=='leave'||!value.item||
    !sameKeys(value.item,['id','type','title','person','from','to','status','direct','sourceRevision']))
  throw new Error('unverified-official-leave-state');
 return decisionRecord(value.item);
}

const outcomeLabel=Object.freeze({
 queued:'در صف بررسی', claimed:'در حال بازبینی فینتو', applying:'در انتظار راستی‌آزمایی',
 confirmed:'وضعیت نهایی در فینتو تأیید شد', 'already-resolved':'قبلاً تعیین تکلیف شده بود؛ تغییری انجام نشد',
 'different-outcome':'وضعیت فینتو با انتخاب شما متفاوت است', expired:'مهلت گذشته؛ تصمیم تازه لازم است',
 changed:'درخواست عوض شد؛ از روی فهرست تازه دوباره بررسی کنید',
 'no-verification':'وضعیت قطعی نبود؛ تغییری انجام نشد',
 uncertain:'نتیجه قطعی نیست؛ خودکار تکرار نمی‌شود',
});
export function decisionOutcome(job){
 return '*پیگیری '+job.id+'* | '+ACTION_LABEL[job.action]+' '+escape(job.item.title)+'، '+escape(job.item.person.name)+'\n'+
  outcomeLabel[job.status];
}
