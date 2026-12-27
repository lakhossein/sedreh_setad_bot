import {randomBytes} from 'node:crypto';
import {ACTION_LABEL,decisionOutcome} from '../domain/leave-decisions.mjs';
import {snapshotTime} from '../domain/report-range.mjs';
import {escape,heading,label,sections} from './format.mjs';

const SIZE=7;
const VIEW_MS=10*60_000;
const num=x=>String(x).replace(/\d/g,d=>'۰۱۲۳۴۵۶۷۸۹'[+d]);
const row=(text,data)=>[{text,callback_data:data}];
const main=row('بازگشت به گزارش‌ها','v4:summaries');
const open=row('درخواست‌های مرخصی','v4:pending-leave');
const refresh=row('تازه‌سازی فهرست','v4:leave-reload');
const log=row('پیگیری تصمیم‌ها','v4:leave-history');
const keyboard=(...inline_keyboard)=>({inline_keyboard});
const trim=(s,n)=>Array.from(s).length>n?Array.from(s).slice(0,n-1).join('')+'…':s;

export function decodeLeaveCallback(data){
 if(typeof data!=='string'||Buffer.byteLength(data)>64)return null;
 if(data==='v4:pending-leave')return {kind:'open'};
 if(data==='v4:leave-reload')return {kind:'refresh'};
 if(data==='v4:leave-history')return {kind:'history'};
 const v=/^v4:ld:([a-f0-9]{16}):([pdar]):(0|[1-9]\d{0,2})$/.exec(data);
 if(v)return {kind:v[2],token:v[1],n:Number(v[3])};
 const c=/^v4:l([cx]):([a-f0-9]{24})$/.exec(data);
 return c?{kind:c[1]==='c'?'confirm':'cancel',token:c[2]}:null;
}
function reference(item){return num(item.id);}
function exactLines(item){
 return [label('پرسنل',item.person.name),label('نوع',item.title),label('از',num(item.from)),
  label('تا',num(item.to)),label('مدت',item.duration),label('شناسهٔ درخواست',reference(item))].join('\n');
}
const note=text=>({text,kb:keyboard(open,main)});

export class LeaveReviewView {
 constructor({owner,store,now=Date.now}){
  this.owner=owner;this.store=store;this.now=now;this.view=null;this.confirm=null;
 }
 dropConfirm(){
  if(this.confirm){try{this.store?.cancel(this.owner,this.confirm);}catch{}}
  this.confirm=null;
 }
 clear(){this.dropConfirm();this.view=null;}
 dataset(){
  try{return this.store?.snapshot(this.owner)??null;}catch{return null;}
 }
 reload(){
  this.clear();
  const snap=this.dataset();
  if(!snap)return {text:'هنوز فهرست تأییدشده‌ای از مرخصی در دسترس نیست. تازه‌سازی فقط فهرست را می‌خواند و درخواستی را تغییر نمی‌دهد.',
   kb:keyboard(...(typeof this.store?.refresh==='function'?[refresh]:[]),main)};
  this.view={token:randomBytes(8).toString('hex'),until:this.now()+VIEW_MS,
   items:snap.items.map(({id,revision,title,person,from})=>({id,revision,title,name:person.name,from})),captured:snap.captured,range:snap.range};
  return this.page(this.view,0);
 }
 match(tap){
  const v=this.view;
  return v&&v.until>this.now()&&v.token===tap.token?v:null;
 }
 link(v,op,n){return 'v4:ld:'+v.token+':'+op+':'+n;}
 page(v,n){
  const pages=Math.max(1,Math.ceil(v.items.length/SIZE));
  if(!Number.isInteger(n)||n<0||n>=pages)return note('این صفحه در دسترس نیست. فهرست را دوباره باز کنید.');
  const first=n*SIZE, entries=v.items.slice(first,first+SIZE);
  const buttons=entries.map((item,i)=>row(num(first+i+1)+'. '+trim(item.name,26)+' | '+num(item.from.slice(5,10)),this.link(v,'d',first+i)));
  if(n<pages-1)buttons.push(row('صفحهٔ بعد',this.link(v,'p',n+1)));
  if(n>0)buttons.push(row('صفحهٔ قبل',this.link(v,'p',n-1)));
  buttons.push(refresh);
  if(this.store?.enabled===true)buttons.push(log);
  buttons.push(main);
  const status=label('بازهٔ فینتو',num(v.range.from)+' تا '+num(v.range.to))+'\n'+snapshotTime(v.captured);
  return {text:sections(heading('درخواست‌های مرخصیِ در انتظار'),status,entries.length
    ?label('تعداد',num(v.items.length))+' | '+label('صفحه',num(n+1)+' از '+num(pages))+'\nبرای دیدن جزئیات، یک مورد را انتخاب کنید.'
    :'در نسخهٔ ثبت‌شدهٔ این بازه، درخواست معلقی نبود.'),kb:keyboard(...buttons)};
 }
 lookup(v,n){
  const expected=v.items[n];
  if(!expected)return null;
  try{
   const record=this.store.item(this.owner,expected.id);
   return record?.item.revision===expected.revision?record:null;
  }catch{return null;}
 }
 details(v,n){
  const found=this.lookup(v,n);
  if(!found)return note('این درخواست دیگر با نسخهٔ فهرست یکسان نیست. فهرست را دوباره باز یا تازه‌سازی کنید.');
  const buttons=[];
  if(found.canDecide)buttons.push(row('بررسی برای تأیید',this.link(v,'a',n)),row('بررسی برای رد',this.link(v,'r',n)));
  if(!found.snapshot.fresh)buttons.push(refresh);
  buttons.push(row('بازگشت به فهرست',this.link(v,'p',Math.floor(n/SIZE))),main);
  let suffix='';
  if(!found.snapshot.fresh)suffix='\nفهرست قدیمی است. پیش از تصمیم، تازه‌سازی کنید.';
  else if(!found.item.direct)suffix='\nمسیر تأیید این درخواست مستقیم نیست؛ در ربات تغییر نمی‌کند.';
  else if(this.store?.enabled!==true)suffix='\nفعلاً فقط نمایش جزئیات فعال است؛ تأیید یا رد به فینتو ارسال نمی‌شود.';
  else if(!found.canDecide)suffix='\nتصمیم قبلی نیاز به پیگیری دارد؛ دوباره ثبت نمی‌شود.';
  return {text:sections(heading('جزئیات مرخصی'),exactLines(found.item),
    label('وضعیت ثبت‌شده','در انتظار بررسی')+'\n'+snapshotTime(found.snapshot.captured)+suffix),
   kb:keyboard(...buttons)};
 }
 startConfirm(v,n,action){
  const record=this.lookup(v,n);
  if(!record?.canDecide)return note('این درخواست اکنون قابل تصمیم‌گیری نیست. برای بازبینی، فهرست را تازه کنید.');
  if(this.confirm){try{this.store.cancel(this.owner,this.confirm);}catch{}this.confirm=null;}
  let r;
  try{r=this.store.issue(this.owner,record.item.id,record.item.revision,action);}catch{}
  if(r?.status!=='issued')return note('امکان صدور تأیید نهایی نبود. هیچ درخواستی ثبت نشد.');
  this.confirm=r.token;
  const label=ACTION_LABEL[action];
  return {text:sections(heading('تأیید تصمیم: '+label+' همین مرخصی'),exactLines(r.item),
    'هیچ درخواست دیگری تغییر نمی‌کند. فقط اگر همین تصمیم را می‌خواهید، دکمهٔ «'+label+' نهایی» را بزنید.'),
   kb:keyboard(row(label+' نهایی','v4:lc:'+r.token),row('انصراف','v4:lx:'+r.token))};
 }
 finish(token,id,cancel=false){
  if(!this.confirm||this.confirm!==token)return note('این تأیید منقضی یا استفاده شده است. هیچ تصمیم تازه‌ای ثبت نشد.');
  this.confirm=null;
  if(cancel){
   try{this.store.cancel(this.owner,token);}catch{}
   return note('انصراف ثبت شد. هیچ تصمیمی برای فینتو ثبت نشد.');
  }
  let result;
  try{result=this.store.confirm(this.owner,token,id);}catch{}
  if(result?.status==='queued')
   return {text:sections('درخواست '+ACTION_LABEL[result.action]+' مرخصی '+escape(result.item.person.name)+' ثبت شد؛ هنوز در فینتو انجام نشده است.',
     'شمارهٔ پیگیری: '+result.id),kb:keyboard(log,open,main)};
  if(result?.status==='full')return note('صف تصمیم‌ها پر است. تصمیم ثبت نشد؛ بعداً درخواست را دوباره بررسی کنید.');
  return note('نسخهٔ درخواست تغییر کرده، منقضی شده یا قبلاً انتخاب شده است. تصمیم تازه‌ای ثبت نشد.');
 }
 history(){
  let rows;
  try{rows=this.store?.history(this.owner,6);}catch{}
  return {text:sections(heading('پیگیری تصمیم‌های مرخصی'),
    rows?.length?rows.map(decisionOutcome).join('\n\n'):'تصمیمی برای پیگیری ثبت نشده است.'),
   kb:keyboard(open,main)};
 }
}
