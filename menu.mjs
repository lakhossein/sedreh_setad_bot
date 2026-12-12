import { VERSION,jalali,parseRange,periodDays } from './core.mjs';

export const HOME='منوی اصلی';
const D=86400000;
const monthNames=['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'];
const fa=s=>String(s).replace(/[0-9]/g,n=>'۰۱۲۳۴۵۶۷۸۹'[+n]);
const cb=(text,data)=>({text,callback_data:'v4:'+data});
const board=(...inline_keyboard)=>({inline_keyboard});
const slash=s=>s.replaceAll('-','/');
const dash=s=>s.replaceAll('/','-');
const M=/^1[34]\d\d-(0[1-9]|1[0-2])$/;
const DATE=/^1[34]\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const h=()=>cb('منوی اصلی','home');
export const keyboard=board([cb('دریافت ZIP ساعات کاری','reports')],
  [cb('آخرین تأییدهای تردد','recent'),cb('آخرین گزارش مرخصی','leave')],
  [cb('🔄 به‌روزرسانی الان','fresh')],
  [cb('درخواست به Dot','dot'),cb('وضعیت و نسخه','ver')],
  [cb('🔁 شروع مجدد','start')]);
export const title='ربات کارکرد فینتو | نسخه '+VERSION;
export const nav=board([h()]);
const dots=board([cb('آزمون ارتباط با Dot','probe')],[h()]);
export function rangeMenu(now=new Date()) {
  const m=dash(jalali(now)).slice(0,7);
  return {text:'بازهٔ گزارش ساعات کاری را انتخاب کنید:',kb:board(
    [cb('امروز','q:today'),cb('دیروز','q:yesterday')],
    [cb('۷ روز اخیر','q:week'),cb('ماه جاری تا امروز','q:month')],
    [cb('انتخاب تاریخ شروع و پایان','c:S:'+m)],[h()])};
}
function monthShift(ym,int){
  let [y,m]=ym.split('-').map(Number);
  m+=int;
  if(m===0){y--;m=12;}else if(m===13){y++;m=1;}
  return String(y)+'-'+String(m).padStart(2,'0');
}
function validDay(day,floor,today){
  if(!DATE.test(day)||day>today||floor&&day<floor)return false;
  try {return floor?periodDays(slash(floor),slash(day))<93:periodDays(slash(day),slash(day))===0;}catch{return false;}
}
function calendar(mode,ym,floor,today) {
 if(!M.test(ym)||ym>today.slice(0,7)||floor&&!validDay(floor,null,today))return null;
 const [y,m]=ym.split('-');
 const buttons=[];
 for(let d=1;d<=31;d++){
  const date=ym+'-'+String(d).padStart(2,'0');
  if(validDay(date,floor,today))buttons.push(cb(fa(d),['d',mode,date,...(floor?[floor]:[])].join(':')));
 }
 const pack=[];for(let i=0;i<buttons.length;i+=7)pack.push(buttons.slice(i,i+7));
 const shift=[];
 const previous=monthShift(ym,-1), next=monthShift(ym,1);
 const clickYM=dest=>['c',mode,dest,...(floor?[floor]:[])].join(':');
 if(M.test(previous)&&(!floor||previous>=floor.slice(0,7)))shift.push(cb('ماه قبل',clickYM(previous)));
 if(next<=today.slice(0,7)&&(!floor||validDay(next+'-01',floor,today)))shift.push(cb('ماه بعد',clickYM(next)));
 const prompt=(mode==='S'?'تاریخ شروع را انتخاب کنید':'تاریخ پایان را انتخاب کنید'+(floor?'\nشروع: '+fa(slash(floor)):''))+'\n'+monthNames[+m-1]+' '+fa(y);
 return {text:prompt,kb:board(...pack,...(shift.length?[shift]:[]),[cb('بازگشت به انتخاب بازه','reports'),h()])};
}
function datesConfirm(a,b,today) {
 if(!validDay(a,null,today)||!validDay(b,a,today))return null;
 const range=parseRange(slash(a)+' تا '+slash(b));
 return {range,text:'بازهٔ گزارش: '+fa(range.from)+' تا '+fa(range.to)+'\nفایل ZIP برای این بازه ساخته شود؟',
   kb:board([cb('دریافت ZIP ذخیره‌شده','zip:'+a+':'+b)],[cb('به‌روزرسانی بازه و دریافت ZIP','refresh:'+a+':'+b)],[cb('تغییر بازه','reports'),h()])};
}
export function selectMenu(data,now=new Date()) {
 const today=dash(jalali(now));
 if(typeof data!=='string'||!data.startsWith('v4:')||Buffer.byteLength(data)>64)return null;
 const [action,a,b,c,...rest]=data.slice(3).split(':');
 if(rest.length)return null;
 if(!a){
  if(action==='home'||action==='start')return {text:title,kb:keyboard};
  if(action==='reports')return rangeMenu(now);
  if(action==='dot')return {text:'درخواست‌های آزاد را می‌توانید به‌صورت پیام بفرستید. برای تست این مسیر، دکمهٔ زیر را بزنید.',kb:dots};
  if(action==='ver')return {text:title+'\nتأیید تردد و گزارش مرخصی: ساعت ۱۲ و ۲۱ تهران. صف Dot: هر ۳۰ دقیقه.',kb:nav};
  if(['recent','leave','probe','fresh'].includes(action))return {action};
  return null;
 }
 if(action==='q'&&!b){
   const days={today:0,yesterday:1,week:6};
   if(a==='month')return datesConfirm(today.slice(0,7)+'-01',today,today);
   if(!Object.hasOwn(days,a))return null;
   const start=dash(jalali(new Date(+now-days[a]*D)));
   return datesConfirm(start,a==='yesterday'?start:today,today);
 }
 if(action==='c'&&b&&['S','E'].includes(a)&&((a==='S'&&!c)||(a==='E'&&c)))return calendar(a,b,c,today);
 if(action==='d'&&b&&((a==='S'&&!c)||(a==='E'&&c))){
   if(a==='S'&&validDay(b,null,today))return calendar('E',b.slice(0,7),b,today);
   if(a==='E')return datesConfirm(c,b,today);
 }
 if(['zip','refresh'].includes(action)&&a&&b&&!c&&validDay(a,null,today)&&validDay(b,a,today)){
   return {action,range:parseRange(slash(a)+' تا '+slash(b))};
 }
 return null;
}
export function allowedCallback(cb,owner) {
 return typeof cb?.id==='string'&&cb.id.length>0&&cb.id.length<256&&
  String(cb.from?.id)===owner&&cb.message?.chat?.type==='private'&&String(cb.message?.chat?.id)===owner;
}

export const refreshRange=r=>board([cb('به‌روزرسانی بازه و دریافت ZIP','refresh:'+dash(r.from)+':'+dash(r.to))],[cb('تغییر بازه','reports'),h()]);
