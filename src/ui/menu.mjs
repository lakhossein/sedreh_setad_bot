import { VERSION,jalali,periodDays } from '../domain/attendance.mjs';
import {parseReportRange} from '../domain/report-range.mjs';
import {fa} from '../domain/fa.mjs';
import {cb,board} from './keyboard.mjs';
import {bold,heading,label,sections} from './format.mjs';

export const HOME='منوی اصلی';
export const RESTART='شروع مجدد';
export const bottomKeyboard={keyboard:[[{text:RESTART}]],resize_keyboard:true,one_time_keyboard:false,is_persistent:true};
const D=86400000;
const monthNames=['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'];
const slash=s=>s.replaceAll('-','/');
const dash=s=>s.replaceAll('/','-');
const M=/^1[34]\d\d-(0[1-9]|1[0-2])$/;
const DATE=/^1[34]\d\d-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const h=()=>cb('منوی اصلی','home');
const back=()=>cb('بازگشت','reports');
export const navRow=backData=>[cb('بازگشت',backData),h()];
export const keyboard=board([cb('وضعیت امروز','today')],
  [cb('خروجی‌های فینتو','catalog'),cb('گزارش‌ها','summaries')],
  [cb('درخواست به Muse','muse')],
  [cb('راهنما','ver'),cb('نسخهٔ ربات','version')]);
const brand='بازوی ستاد سدره';
export const handle='sedreh_setad_bot';
export const title=bold(brand)+' | نسخهٔ '+VERSION;
export const nav=board([h()]);
export const summaryNav=(action,hasCard)=>board(...(hasCard?[[cb('نمای تصویری','visual:'+action)]]:[]),
 ...(action==='leave'?[[cb('درخواست‌های مرخصی','pending-leave')]]:[]),navRow('summaries'));
const help=board([cb('نسخهٔ ربات','version')],navRow('home'));
export const todayMenu=board(
 [cb('آخرین تأییدهای تردد','recent'),cb('درخواست‌های مرخصی','pending-leave')],
 [cb('🔄 به‌روزرسانی الان','fresh')],navRow('home'));
const guide=[
 heading('راهنمای بازوی ستاد سدره'),
 '*خروجی‌های فینتو:* برای «تردد پرسنل» یا «کارکرد»، بازه را انتخاب کنید. ربات PDF و Excel اصلی را در یک ZIP می‌فرستد.',
 '*مرخصی:* «مرخصی شرکت» یک Excel برای ماه انتخابی است. «ریز سالانهٔ مرخصی» یک Excel برای تمام سال و یک نفر از فهرست پرسنل است.',
 '*پروژه:* بازه و نام پروژه را مشخص کنید و پرسنل را از فهرست انتخاب کنید. خروجی Excel برای همان پروژه و همان نفر است.',
 '*دریافت فایل:* اگر خروجی همان انتخاب ذخیره شده باشد، زمان دریافت داده در پیام فایل می‌آید. با «دانلود تازه از فینتو» دوباره از فینتو می‌گیرد. برای کارهای طولانی شمارهٔ پیگیری می‌بینید.',
 '*تردد ناقص:* هر روز ساعت ۹ تهران، گزارش از اول ماه شمسی تا دیروز به تفکیک نفر و تاریخ ارسال می‌شود.',
 '*گزارش‌ها:* آخرین تأییدهای تردد و گزارش جداگانهٔ مرخصی را ببینید. ربات در ساعت ۱۰، ۱۴ و ۲۱ تهران بررسی می‌کند و مرخصی را خودکار تغییر نمی‌دهد. جزئیات مرخصی‌های معلق در «درخواست‌های مرخصی» دیده می‌شود.',
 '*درخواست به Muse:* پیامتان را در همین گفت‌وگو بنویسید. برای برگشت به منوی اصلی، «شروع مجدد» پایین صفحه را بزنید یا /start را انتخاب کنید.',
].join('\n\n');
const muses=board([cb('آزمون ارتباط با Muse','probe')],navRow('home'));
const summaryMenu=board([cb('آخرین تأییدهای تردد','recent'),cb('آخرین گزارش مرخصی','leave')],
  [cb('درخواست‌های مرخصی','pending-leave')],[cb('🔄 به‌روزرسانی الان','fresh')],navRow('home'));
export function rangeMenu(now=new Date()) {
  const m=dash(jalali(now)).slice(0,7);
  return {text:sections(heading('خروجی‌های فینتو ← تردد پرسنل ← انتخاب بازه'),
    'فایل‌های ساعات کاری؛ برای دریافت فایل‌های اصلی PDF و Excel از فینتو، بازه را انتخاب کنید.'),kb:board(
    [cb('امروز','q:today'),cb('دیروز','q:yesterday')],
    [cb('۷ روز اخیر','q:week'),cb('این ماه تا امروز','q:month')],
    [cb('انتخاب شروع و پایان','c:S:'+m)],navRow('catalog'))};
}
function monthShift(ym,int){
  let [y,m]=ym.split('-').map(Number);
  m+=int;
  if(m===0){y--;m=12;}else if(m===13){y++;m=1;}
  return String(y)+'-'+String(m).padStart(2,'0');
}
const endOfYear=new Map();
function monthDays(ym){
 const m=+ym.slice(5);
 if(m<=6)return 31;
 if(m<12)return 30;
 if(!endOfYear.has(ym)){
  const last=slash(ym+'-30');
  // Let the same Persian calendar used for range validation decide leap years.
  try {periodDays(last,last); endOfYear.set(ym,30);}catch{endOfYear.set(ym,29);}
 }
 return endOfYear.get(ym);
}
function validDay(day,floor,today){
 if(!DATE.test(day)||day>today||+day.slice(8)>monthDays(day.slice(0,7))||floor&&day<floor)return false;
 return true;
}
function calendarBounds(ym,floor,today){
 const todayMonth=today.slice(0,7), floorMonth=floor?.slice(0,7);
 if(!M.test(ym)||ym>todayMonth||floorMonth&&ym<floorMonth)return null;
 const first=floorMonth===ym?+floor.slice(8):1;
 let last=monthDays(ym);
 if(ym===todayMonth)last=Math.min(last,+today.slice(8));
 return first<=last?[first,last]:null;
}
function calendar(mode,ym,floor,today) {
 if(floor&&!validDay(floor,null,today))return null;
 const bounds=calendarBounds(ym,floor,today);
 if(!bounds)return null;
 const [y,m]=ym.split('-');
 const [first,last]=bounds;
 const buttons=[];
 for(let d=first;d<=last;d++){
  const date=ym+'-'+String(d).padStart(2,'0');
  buttons.push(cb(fa(d),['d',mode,date,...(floor?[floor]:[])].join(':')));
 }
 const pack=[];for(let i=0;i<buttons.length;i+=7)pack.push(buttons.slice(i,i+7));
 const shift=[];
 const previous=monthShift(ym,-1), next=monthShift(ym,1);
 const clickYM=dest=>['c',mode,dest,...(floor?[floor]:[])].join(':');
 if(calendarBounds(previous,floor,today))shift.push(cb('ماه قبل',clickYM(previous)));
 if(calendarBounds(next,floor,today))shift.push(cb('ماه بعد',clickYM(next)));
 const prompt=sections(heading((mode==='S'?'۱ از ۲ | روز شروع':'۲ از ۲ | روز پایان')+' — '+monthNames[+m-1]+' '+fa(y)),
   floor?label('شروع',fa(slash(floor))):null);
 return {text:prompt,kb:board(...pack,...(shift.length?[shift]:[]),navRow('reports'))};
}
function datesConfirm(a,b,today) {
 if(!validDay(a,null,today)||!validDay(b,a,today))return null;
 const range=parseReportRange(slash(a)+' تا '+slash(b));
 return {range,text:sections(label('بازهٔ انتخابی',fa(range.from)+' تا '+fa(range.to)),
    'فایل‌های اصلی PDF و Excel ارسال می‌شوند. برای بازه‌های طولانی ممکن است چند فایل بگیرید.'),
   kb:board([cb('دریافت ZIP','zip:'+a+':'+b),cb('دانلود تازه از فینتو','refresh:'+a+':'+b)],
    [cb('تغییر بازه','reports')],navRow('catalog'))};
}
export function selectMenu(data,now=new Date()) {
 if(typeof data!=='string'||!data.startsWith('v4:')||Buffer.byteLength(data)>64)return null;
 const [action,a,b,c,...rest]=data.slice(3).split(':');
 if(rest.length)return null;
 if(a===undefined){
  if(action==='home'||action==='start')return {text:title,kb:keyboard}; // legacy inline start remains routable only
  if(action==='reports')return rangeMenu(now);
  if(action==='summaries')return {text:sections(heading('منوی اصلی ← گزارش‌ها'),
    'آخرین گزارش ذخیره‌شده را ببینید یا داده‌ها را تازه کنید.'),kb:summaryMenu};
  if(action==='muse'||action==='dot')return {text:sections(heading('منوی اصلی ← درخواست به Muse'),
    'پیامتان را همین‌جا برای Muse بنویسید. درخواست‌ها هر دقیقه بررسی می‌شوند و پاسخ در همین گفت‌وگو می‌آید.'),kb:muses};
  if(action==='ver')return {text:guide,kb:help};
  if(action==='version')return {text:title,kb:board(navRow('ver'))};
  if(['today','recent','leave','probe','fresh'].includes(action))return {action};
  return null;
 }
 if(action==='visual'&&b===undefined&&['recent','leave'].includes(a))return {action,kind:a};
 const today=dash(jalali(now));
 if(action==='q'&&b===undefined){
   const days={today:0,yesterday:1,week:6};
   if(a==='month')return datesConfirm(today.slice(0,7)+'-01',today,today);
   if(!Object.hasOwn(days,a))return null;
   const start=dash(jalali(new Date(+now-days[a]*D)));
   return datesConfirm(start,a==='yesterday'?start:today,today);
 }
 if(action==='c'&&b&&['S','E'].includes(a)&&((a==='S'&&c===undefined)||(a==='E'&&c)))return calendar(a,b,c,today);
 if(action==='d'&&b&&((a==='S'&&c===undefined)||(a==='E'&&c))){
   if(a==='S'&&validDay(b,null,today))return calendar('E',b.slice(0,7),b,today);
   if(a==='E')return datesConfirm(c,b,today);
 }
 if(['zip','refresh'].includes(action)&&a&&b&&c===undefined&&validDay(a,null,today)&&validDay(b,a,today)){
   return {action,range:parseReportRange(slash(a)+' تا '+slash(b))};
 }
 return null;
}
export function allowedCallback(cb,owner) {
 return typeof cb?.id==='string'&&cb.id.length>0&&cb.id.length<256&&
  String(cb.from?.id)===owner&&cb.message?.chat?.type==='private'&&String(cb.message?.chat?.id)===owner;
}

export const refreshRange=r=>board([cb('دانلود تازه از فینتو','refresh:'+dash(r.from)+':'+dash(r.to))],navRow('reports'));
