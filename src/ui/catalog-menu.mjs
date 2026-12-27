import {jalali} from '../domain/attendance.mjs';
import {fa} from '../domain/fa.mjs';
import {cb,board} from './keyboard.mjs';
import {heading,label,sections} from './format.mjs';
import {navRow,rangeMenu,selectMenu} from './menu.mjs';
import {monthOf,readableMonth,reports,titleForReport} from '../domain/report-catalog.mjs';

const kinds={p:'performance',vr:'vacation-report',vd:'vacation-details',pj:'project-report'};
const monthNames=['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'];
const back=cb('بازگشت','catalog');
const fresh=cb('باز کردن فهرست خروجی‌ها','catalog');
const catalog={
 text:sections(heading('منوی اصلی ← خروجی‌های فینتو'),'نوع گزارش را انتخاب کنید.'),
 kb:board([cb('فایل‌های آماده','ready')],
  [cb('تردد پرسنل | PDF و Excel','reports'),cb('کارکرد | PDF و Excel','cat:p')],
  [cb('گزارش پروژه','cat:pj'),cb('مرخصی شرکت | Excel','cat:vr')],
  [cb('ریز سالانهٔ مرخصی','cat:vd')],navRow('home'))
};
function renderRange(code,m){
 if(!m)return null;
 const def=reports[kinds[code]];
 if(m.action==='zip'||m.action==='refresh'){
  return {action:'catalog-request',spec:{kind:kinds[code],range:m.range},update:m.action==='refresh'};
 }
 const kb=board(...m.kb.inline_keyboard.map(line=>line.map(b=>{
  const d=b.callback_data.slice(3);
  if(d==='home')return cb('منوی اصلی','home');
  if(d==='catalog')return back;
  if(d==='reports')return cb('تغییر بازه','cat:'+code);
  return cb(d.startsWith('zip:')?'دریافت '+(def.format==='zip'?'ZIP':'Excel'):
   d.startsWith('refresh:')?'دانلود تازه از فینتو':b.text,'cr:'+code+':'+d);
 })));
 const text=m.range
  ?sections(label('بازهٔ انتخابی',fa(m.range.from)+' تا '+fa(m.range.to)),
     def.scopes.length?'نام پروژه را وارد کنید، سپس پرسنل را از فهرست انتخاب کنید.':'خروجی اصلی از فینتو، بدون بازسازی.')
  :m.text.includes('فایل‌های ساعات کاری')?sections(heading(def.title),'بازهٔ گزارش را انتخاب کنید.'):m.text;
 return {text,kb};
}
function monthMenu(code,year,now){
 const today=jalali(now).split('/').map(Number), [y,m]=today;
 if(!/^1[34]\d\d$/.test(String(year))||year>y)return null;
 const months=monthNames.slice(0,year===y?m:12).map((name,k)=>cb(name,'cm:'+code+':'+year+':'+(k+1)));
 const pack=[];for(let i=0;i<months.length;i+=3)pack.push(months.slice(i,i+3));
 const shift=[];
 if(year>1300)shift.push(cb('سال قبل','cy:'+code+':'+(year-1)));
 if(year<y)shift.push(cb('سال بعد','cy:'+code+':'+(year+1)));
 return {text:sections(heading(reports[kinds[code]].title),'ماه گزارش را انتخاب کنید. '+label('سال',fa(year))),
  kb:board(...pack,...(shift.length?[shift]:[]),navRow('catalog'))};
}
function boundedMonth(y,m,now){
 if(!/^1[34]\d\d$/.test(y)||!(/^(?:[1-9]|1[0-2])$/).test(m))return null;
 try {
  const month=monthOf({year:Number(y),month:Number(m)});
  return readableMonth(month)<=jalali(now).slice(0,7)?month:null;
 }catch{return null;}
}
function yearMenu(code,year,now){
 const current=Number(jalali(now).slice(0,4));
 if(!Number.isSafeInteger(year)||year<1300||year>current)return null;
 const first=Math.max(1300,year-5);
 const yrs=Array.from({length:year-first+1},(_,i)=>year-i).map(y=>cb(fa(y),'cm:'+code+':'+y));
 const shift=[];
 if(first>1300)shift.push(cb('سال‌های قبل','cy:'+code+':'+(first-1)));
 if(year<current)shift.push(cb('سال‌های بعد','cy:'+code+':'+Math.min(current,year+6)));
 return {text:sections(heading('ریز سالانهٔ مرخصی پرسنل'),
   'فینتو ریز مرخصی را برای تمام سال صادر می‌کند. سال گزارش را انتخاب کنید.'),
  kb:board(...Array.from({length:Math.ceil(yrs.length/3)},(_,i)=>yrs.slice(i*3,i*3+3)),
   ...(shift.length?[shift]:[]),navRow('catalog'))};
}
export function selectCatalogMenu(data,now=new Date(),{projectReports=true}={}){
 if(typeof data!=='string'||!data.startsWith('v4:')||Buffer.byteLength(data)>64)return null;
 if(data==='v4:catalog')return catalog;
 const [action,code,a,b,c,...rest]=data.slice(3).split(':');
 if(action==='ct'&&typeof code==='string'&&/^[a-f0-9]{16}$/.test(code)&&a===undefined)
  return {action:'catalog-token',token:code};
 if(!Object.hasOwn(kinds,code)||!['cat','cr','cy','cm','cx'].includes(action))return null;
 const kind=kinds[code],def=reports[kind];
 if(kind==='project-report'&&!projectReports)return {text:'دانلود گزارش پروژه در این ربات فعلاً غیرفعال است.',kb:catalogNav};
 if(action==='cat'&&a===undefined){
  const year=Number(jalali(now).slice(0,4));
  return def.period==='range'?renderRange(code,rangeMenu(now)):def.period==='month'?monthMenu(code,year,now):yearMenu(code,year,now);
 }
 if(action==='cr'&&def.period==='range'){
  const actionData=[a,b,c,...rest].filter(p=>p!==undefined).join(':');
  if(!/^q:|^c:|^d:|^zip:|^refresh:/.test(actionData))return null;
  return renderRange(code,selectMenu('v4:'+actionData,now));
 }
 if(def.period==='year'){
  if(!/^1[34]\d\d$/.test(a??'')||Number(a)>Number(jalali(now).slice(0,4))||c!==undefined||rest.length)return null;
  const year=Number(a);
  if(action==='cy'&&b===undefined)return yearMenu(code,year,now);
  if(action==='cm'&&b===undefined)return {text:sections(heading(def.title+' | تمام سال '+fa(year)),'در گام بعد پرسنل را از فهرست انتخاب کنید.'),
   kb:board([cb('دریافت Excel','cx:'+code+':'+year+':c'),cb('دانلود تازه از فینتو','cx:'+code+':'+year+':r')],
    [cb('تغییر سال','cat:'+code)],navRow('catalog'))};
  if(action==='cx'&&['c','r'].includes(b))return {action:'catalog-request',spec:{kind,year},update:b==='r'};
  return null;
 }
 if(def.period!=='month'||rest.length)return null;
 if(action==='cy'&&b===undefined)return monthMenu(code,Number(a),now);
 const month=boundedMonth(a,b,now);
 if(!month)return null;
 if(action==='cm'&&c===undefined)return {text:sections(heading(def.title+' | '+monthNames[month.month-1]+' '+fa(month.year)),
   def.scopes.length?'در گام بعد پرسنل را از فهرست انتخاب کنید.':'خروجی اصلی Excel از فینتو، بدون بازسازی.'),
  kb:board([cb('دریافت Excel','cx:'+code+':'+a+':'+b+':c'),cb('دانلود تازه از فینتو','cx:'+code+':'+a+':'+b+':r')],
   [cb('تغییر ماه','cy:'+code+':'+a)],navRow('catalog'))};
 if(action==='cx'&&['c','r'].includes(c))return {action:'catalog-request',spec:{kind,month},update:c==='r'};
 return null;
}
export function requestScope(){
 return {text:sections(heading('نام پروژه را دقیقاً مثل فینتو بنویسید.'),
   'اگر پروژهٔ معتبر پیدا نشود، فایل ارسال نمی‌شود.'),kb:board(navRow('catalog'))};
}
export const confirmScope=(spec,token)=>({text:sections(titleForReport(spec),'نام انتخابی را بررسی و درخواست را ثبت کنید.'),
 kb:board([cb('ثبت درخواست','ct:'+token)],navRow('catalog'))});
export const catalogNav=board([fresh]);
