import {randomBytes} from 'node:crypto';
import {stamp} from '../domain/report-range.mjs';
import {personIdentity} from '../domain/report-catalog.mjs';
import {fa} from '../domain/fa.mjs';
import {heading,label,sections} from './format.mjs';

const PAGE=8;
const TEN_MINUTES=10*60_000;
const MAX_AGE=24*60*60_000;
const MAX_PEOPLE=1000;
const back={text:'بازگشت',callback_data:'v4:catalog'};
const line=(text,id,action,n)=>[{text,callback_data:'v4:ps:'+id+':'+action+':'+n}];
const clipped=(s,len)=>Array.from(s).length<=len?s:Array.from(s).slice(0,len-1).join('')+'…';

export const parsePersonnelCallback=(data)=>{
 if(typeof data!=='string'||Buffer.byteLength(data)>64)return null;
 const m=/^v4:ps:([a-f0-9]{16}):([aisr]):(0|[1-9]\d{0,3})$/.exec(data);
 return m?{token:m[1],action:m[2],n:Number(m[3])}:null;
};
export class PersonnelPicker {
 constructor(roster,{now=Date.now}={}) {
  this.roster=roster;this.now=now;this.session=null;
 }
 clear(){this.session=null;}
 verifiedSnapshot(){
  try{
   const snap=this.roster?.snapshot();
   const now=this.now();
   if(!snap||!Number.isSafeInteger(snap.captured)||snap.captured>now||now-snap.captured>MAX_AGE||
      !Array.isArray(snap.people)||!snap.people.length||snap.people.length>MAX_PEOPLE)return null;
   const people=snap.people.map(p=>{
    if(typeof p?.active!=='boolean')throw new Error('invalid-roster-status');
    return {...personIdentity(p),active:p.active};
   });
   if(new Set(people.map(p=>p.id)).size!==people.length||new Set(people.map(p=>p.code)).size!==people.length)return null;
   return {captured:snap.captured,people};
  }catch{return null;}
 }
 open(step){
  const roster=this.verifiedSnapshot();
  const session={token:randomBytes(8).toString('hex'),until:this.now()+TEN_MINUTES,step,
   captured:roster?.captured,people:roster?.people??[]};
  this.session=session;
  return this.view(session,session.people.some(p=>p.active)?'a':'i',0);
 }
 match(binding){
  const s=this.session;
  return s&&s.token===binding.token&&this.now()<s.until?s:null;
 }
 view(s,mode,page){
  if(!Number.isSafeInteger(page)||page<0||!['a','i'].includes(mode))return null;
  const rows=[];
  if(!s.people.length){
   if(page!==0)return null;
   if(this.roster&&typeof this.roster.refresh==='function')rows.push(line('تازه‌سازی فهرست پرسنل',s.token,'r',0));
   rows.push([back]);
   return {text:'فهرست تأییدشدهٔ پرسنل در دسترس نیست. بعد از به‌روزرسانی، از دکمه‌ها انتخاب کنید.',kb:{inline_keyboard:rows}};
  }
  const active=mode==='a', matches=s.people.map((p,index)=>({p,index})).filter(x=>x.p.active===active);
  const pages=Math.max(1,Math.ceil(matches.length/PAGE));
  if(page>=pages)return null;
  const counts=new Map();
  for(const p of s.people){
   const visible=clipped(p.name,42);
   counts.set(visible,1+(counts.get(visible)??0));
  }
  const first=page*PAGE;
  for(const {p,index} of matches.slice(first,first+PAGE)){
   const label=counts.get(clipped(p.name,42))>1?clipped(p.name,26)+' | کد '+fa(p.code):clipped(p.name,42);
   rows.push(line(label,s.token,'s',index));
  }
  if(page>0)rows.push(line('صفحهٔ قبل',s.token,mode,page-1));
  if(page+1<pages)rows.push(line('صفحهٔ بعد',s.token,mode,page+1));
  if(s.people.some(p=>p.active!==active))rows.push(line(active?'پرسنل غیرفعال':'پرسنل فعال',s.token,active?'i':'a',0));
  rows.push([back]);
  const text=sections(heading((active?'پرسنل فعال':'پرسنل غیرفعال')+' | '+fa(page+1)+' از '+fa(pages)),
   'نام را از فهرست انتخاب کنید.\n'+label('آخرین دریافت فهرست',stamp(s.captured)));
  return {text,kb:{inline_keyboard:rows}};
 }
 current(picked){
  const recent=this.verifiedSnapshot(), p=recent?.people.find(p=>p.id===picked.id);
  return p&&p.name===picked.name&&p.code===picked.code&&p.active===picked.active?p:null;
 }
 select(s,index){
  const chosen=s.people[index], match=chosen&&this.current(chosen);
  if(!match)return null;
  this.clear();
  return {...s,chosen:match};
 }
}
