import {randomBytes} from 'node:crypto';
import { REPORT,allowed,parseRange,jalali } from '../domain/attendance.mjs';
import {HOME,RESTART,bottomKeyboard,allowedCallback,keyboard,title,nav,rangeMenu,selectMenu,summaryNav} from '../ui/menu.mjs';
import {stamp} from '../domain/report-range.mjs';
import {selectCatalogMenu,requestScope,confirmScope,catalogNav} from '../ui/catalog-menu.mjs';
import {nameOf,reports,selectReport} from '../domain/report-catalog.mjs';
import {makeAttendanceScan} from './attendance-scan.mjs';
import {makeReportRequests} from './report-requests.mjs';
export { keyboard };
const rangeHint='بازهٔ شمسی را وارد کنید. نمونه: ۱۴۰۵/۰۹/۰۱ تا ۱۴۰۵/۰۹/۱۵';
const rangeError='بازه نامعتبر است. تاریخ‌ها باید شمسی و به ترتیب، حداکثر تا امروز و برای ۹۳ روز باشند.';

export function makeApp({bale,finto,owner,originals,approver,remember,attempted,configured,relay,latest,cache,visual,background,responseCache,projectReports=true,lookback=31,max=20,now=()=>Date.now()}) {
  let pendingUntil=0,pendingScope=null,scopeConfirm=null;
  const span=range=>range?'\nبازه: '+range.from+' تا '+range.to:'';
  const {reportRange,reportFromCatalog}=makeReportRequests({owner,bale,originals,processAcknowledged,span});
  async function showMenu(query,v){
    const message=query.message;
    if(!Number.isSafeInteger(message.message_id)||typeof bale.edit!=='function'){
      await bale.send(owner,v.text,v.kb);
      return;
    }
    if(message.text===v.text&&JSON.stringify(message.reply_markup)===JSON.stringify(v.kb))return;
    try {await bale.edit(owner,message.message_id,v.text,v.kb);}
    catch(e){
      // Don't send a second menu after an edit whose outcome is uncertain.
      if([404,405,501].includes(e?.status))await bale.send(owner,v.text,v.kb);
      else throw e;
    }
  }
  async function processAcknowledged(updateId,kind,range,work){
    try {if(cache?.register&&!cache.register(updateId,kind,range))return;}
    catch {
      await bale.send(owner,'ثبت درخواست قطعی نشد؛ پردازش شروع نشد. کمی بعد دوباره امتحان کنید.',nav);
      return;
    }
    async function receipt(queued){
      try {
        await bale.send(owner,'درخواست شما ثبت شد و '+(queued?'در صف پردازش است.':'در حال پردازش است.')+'\nشمارهٔ پیگیری: '+updateId+span(range),nav);
      }catch{/* never retry an ambiguous receipt */}
    }
    async function processing(){
      try{
        cache?.transition?.(updateId,'processing');
        await work();
        cache?.transition?.(updateId,'finished');
      }catch{
        cache?.transition?.(updateId,'unconfirmed');
        await bale.send(owner,'نتیجهٔ درخواست '+updateId+' قطعی نشد؛ برای جلوگیری از ارسال تکراری، خودکار دوباره انجام نمی‌شود.',nav);
      }
    }
    if(background){
      const ticket=background.offer(processing);
      if(!ticket){
        cache?.transition?.(updateId,'interrupted');
        await bale.send(owner,'صف پر است و این درخواست شروع نشد. کمی بعد دوباره تلاش کنید.',nav);
        return;
      }
      void receipt(ticket.queued).finally(ticket.begin);
      return;
    }
    await receipt(false);
    await processing();
  }
  function summaries(result){
    const x=result?.value,s=x?.status;
    if(!s)return 'به‌روزرسانی دیگری در جریان است. دادهٔ ذخیره‌شده در دسترس می‌ماند.';
    const m=(name,val,result)=>name+': '+(val?stamp(val):'هیچ دادهٔ تأییدشده‌ای نیست')+(result==='stale'?' (تازه‌سازی ناموفق؛ نسخهٔ قبلی)':'');
    return 'وضعیت داده‌های ذخیره‌شده\n'+m('کارکرد',s.hours,x.hours)+'\n'+m('مرخصی',s.leave,x.leave)+'\n'+m('آخرین تأییدهای تردد',s.approval);
  }
  return {
    async callback(query,updateId) {
      if(!allowedCallback(query,owner)) return;
      const at=new Date(now());
      const pick=()=>selectCatalogMenu(query.data,at,{projectReports})??selectMenu(query.data,at);
      const v=responseCache&&typeof query.data==='string'&&Buffer.byteLength(query.data)<=64?
        responseCache.view('menu:'+jalali(at)+':'+query.data,pick):pick();
      try {void Promise.resolve(bale.answer(query.id,v?'در حال پردازش…':'این دکمه دیگر معتبر نیست.')).catch(()=>{});}catch{}
      if(!v)return;
      pendingUntil=0;pendingScope=null;
      if(v.action==='catalog-token'){
        const match=scopeConfirm;
        if(!match||match.token!==v.token||match.until<now()){
          await bale.send(owner,'این انتخاب منقضی یا نامعتبر است. گزارش را دوباره انتخاب کنید.',catalogNav);return;
        }
        scopeConfirm=null;await reportFromCatalog(updateId,match.spec,match.update);return;
      }
      scopeConfirm=null;
      if(v.text){await showMenu(query,v);return;}
      if(v.action==='catalog-request'){
        const scopes=reports[v.spec.kind].scopes;
        if(scopes.length){
          pendingScope={...v,scopes,choices:{},until:now()+10*60_000};
          await showMenu(query,requestScope(scopes[0]));
        }else await reportFromCatalog(updateId,v.spec,v.update);
      }else if(v.action==='zip'||v.action==='refresh'){
        await reportRange(updateId,v.range,{update:v.action==='refresh'});
      }else if(v.action==='fresh'){
        if(!cache){await bale.send(owner,'پایگاه داده هنوز فعال نیست.',nav);return;}
        await processAcknowledged(updateId,'fresh',null,async()=>{
          const result=await cache.refresh({force:true});
          responseCache?.clearViews();
          await bale.send(owner,summaries(result),nav);
        });
      }else if(v.action==='visual'){
        if(!visual?.available(v.kind)){await bale.send(owner,'هنوز نمودار قابل‌نمایش برای این گزارش ثبت نشده.',nav);return;}
        await processAcknowledged(updateId,'visual',null,async()=>{
          const card=await visual.get(v.kind);
          if(!card){await bale.send(owner,'نمای تصویری پیدا نشد.',nav);return;}
          await bale.photo(owner,card.bytes,'نمای تصویری گزارش | '+card.data.as_of);
        });
      }else if(v.action==='probe'){
        if(!relay){await bale.send(owner,'مسیر Dot هنوز فعال نیست.',nav);return;}
        const result=relay.enqueue(updateId,'وضعیت نسخه');
        if(result==='queued')await bale.send(owner,'درخواست آزمون '+updateId+' ثبت شد و در صف پردازش Dot است. پاسخ در همین ربات می‌آید.',nav);
        if(result==='full')await bale.send(owner,'صف Dot پر است. آزمون ثبت نشد.',nav);
      }else if(v.action==='recent'||v.action==='leave'){
        const get=()=>{
          const result=latest?.(v.action);
          return {texts:Array.isArray(result)&&result.length?result:['هنوز گزارش ثبت‌شده‌ای از این نوع نیست.'],hasCard:Boolean(visual?.available(v.action))};
        };
        const {texts,hasCard}=responseCache?responseCache.view('latest:'+v.action,get):get();
        for(let i=0;i<texts.length;i++)await bale.send(owner,texts[i],i===texts.length-1?summaryNav(v.action,hasCard):undefined);
      }
    },
    async message(message,updateId) {
      if(!allowed(message,owner)||typeof message.text!=='string') return;
      const text=message.text.trim();
      if(text==='/start'||text==='/version'||text===HOME||text===RESTART){
        pendingUntil=0;pendingScope=null;scopeConfirm=null;
        if(text==='/start'&&!cache?.bottomReady?.(owner)){
          const installed=await bale.send(owner,'دکمهٔ «شروع مجدد» در منوی پایین همین گفت‌وگوست.',bottomKeyboard);
          if(Number.isSafeInteger(installed?.message_id)&&installed.message_id>0)cache?.markBottom?.(owner);
        }
        await bale.send(owner,title,keyboard);
      } else if(text==='/cancel') {
        pendingUntil=0;pendingScope=null;scopeConfirm=null;
        await bale.send(owner,'گزارش لغو شد.',keyboard);
      } else if(text===REPORT||text==='/report'){
        pendingScope=null;scopeConfirm=null;
        pendingUntil=now()+10*60_000;
        const m=rangeMenu(new Date(now()));
        await bale.send(owner,m.text+'\n'+rangeHint,m.kb);
      } else if(pendingScope?.until>=now()){
        const step=pendingScope, scope=step.scopes.find(key=>!step.choices[key]);
        let name;
        try{
          name=nameOf(text);
          if(name.startsWith('/'))throw new Error('scope-command');
        }catch{
          await bale.send(owner,'نام واردشده معتبر نیست. نام را دقیقاً مثل فینتو بنویسید.',catalogNav);return;
        }
        step.choices[scope]={name};
        const next=step.scopes.find(key=>!step.choices[key]);
        if(next){
          step.until=now()+10*60_000;
          const view=requestScope(next);
          await bale.send(owner,view.text,view.kb);return;
        }
        pendingScope=null;
        const spec=selectReport({...step.spec,scope:step.choices});
        const token=randomBytes(8).toString('hex');
        scopeConfirm={spec,token,update:step.update,until:now()+10*60_000};
        const view=confirmScope(spec,token);
        await bale.send(owner,view.text,view.kb);
      } else if(pendingUntil>now()) {
        let range;
        try {range=parseRange(text);if(range.to>jalali(new Date(now())))throw new Error('future-date');} catch {await bale.send(owner,rangeError);return;}
        pendingUntil=0;
        await reportRange(updateId,range);
      } else if(relay && text && !message.forward_origin && !message.forward_from && !message.forward_from_chat &&
        !message.forward_sender_name && !message.forward_date && !message.is_automatic_forward && !message.via_bot &&
        Number.isSafeInteger(message.date) && now()-message.date*1000>=-60_000 && now()-message.date*1000<=24*60*60_000) {
        const request=text.replace(/^\/dot(?:\s+|$)/u,'').trim();
        if(!request){await bale.send(owner,'بعد از /dot درخواستت را بنویس.');return;}
        const status=relay.enqueue(updateId,request);
        if(status==='queued')await bale.send(owner,'درخواست '+updateId+' ثبت شد و در صف پردازش Dot است. پس از شروع، در همین گفت‌وگو اطلاع می‌دهم.');
        else if(status==='too-long')await bale.send(owner,'درخواست طولانی است. حداکثر ۳۰۰۰ نویسه بفرستید.');
        else if(status==='full')await bale.send(owner,'صف Dot پر است. این درخواست ثبت نشد.');
      }
    },
    scan:makeAttendanceScan({bale,finto,owner,approver,remember,attempted,configured,lookback,max}),
  };
}
