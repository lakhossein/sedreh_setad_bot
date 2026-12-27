import {randomBytes} from 'node:crypto';
import { REPORT,allowed,jalali } from '../domain/attendance.mjs';
import {HOME,RESTART,bottomKeyboard,allowedCallback,keyboard,title,nav,rangeMenu,selectMenu,summaryNav,todayMenu} from '../ui/menu.mjs';
import {stamp,parseReportRange} from '../domain/report-range.mjs';
import {fa} from '../domain/fa.mjs';
import {selectCatalogMenu,requestScope,confirmScope,catalogNav} from '../ui/catalog-menu.mjs';
import {nameOf,personIdentity,reports,selectReport} from '../domain/report-catalog.mjs';
import {makeAttendanceScan} from './attendance-scan.mjs';
import {makeReportRequests} from './report-requests.mjs';
import {readyCode,readyMenu,latestOriginal,incompleteView} from './ready-reports.mjs';
import {PersonnelPicker,parsePersonnelCallback} from '../ui/personnel-picker.mjs';
import {LeaveReviewView,decodeLeaveCallback} from '../ui/leave-decisions.mjs';
import {heading,label,sections} from '../domain/format.mjs';
export { keyboard };
const rangeHint='بازهٔ شمسی را وارد کنید. نمونه: *۱۴۰۵/۰۹/۰۱ تا ۱۴۰۵/۰۹/۱۵*';
const rangeError='بازه نامعتبر است. تاریخ‌ها باید شمسی و به ترتیب، حداکثر تا امروز باشند.';

export function makeApp({bale,finto,owner,originals,roster,leaveDecisions,approver,remember,attempted,configured,relay,latest,cache,visual,background,responseCache,projectReports=true,lookback=31,max=20,now=()=>Date.now()}) {
  let pendingUntil=0,pendingScope=null,scopeConfirm=null;
  const leaveView=new LeaveReviewView({owner,store:leaveDecisions,now});
  const picker=new PersonnelPicker(roster,{now});
  function acknowledge(query,text){
    try {void Promise.resolve(bale.answer(query.id,text)).catch(()=>{});}catch{}
  }
  async function replyMenu(view){await bale.send(owner,view.text,view.kb);}
  function prepareScope(step,person){
    const spec=selectReport({...step.spec,scope:{...step.choices,person:personIdentity(person)}});
    const token=randomBytes(8).toString('hex');
    scopeConfirm={spec,token,person,update:step.update,until:now()+10*60_000};
    return confirmScope(spec,token);
  }
  const span=range=>range?'\n'+label('بازه',range.from+' تا '+range.to):'';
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
  async function processAcknowledged(updateId,kind,range,work,{defer,durable=false}={}){
    try {if(!durable&&cache?.register&&!cache.register(updateId,kind,range))return;}
    catch {
      await bale.send(owner,'ثبت درخواست قطعی نشد؛ پردازش شروع نشد. کمی بعد دوباره امتحان کنید.',nav);
      return;
    }
    async function receipt(queued){
      try {
        await bale.send(owner,sections(heading('درخواست شما ثبت شد و '+(queued?'در صف پردازش است.':'در حال پردازش است.')),
          'شمارهٔ پیگیری: '+updateId+span(range)),nav);
      }catch{/* never retry an ambiguous receipt */}
    }
    async function processing(){
      try{
        if(!durable)cache?.transition?.(updateId,'processing');
        await work();
        if(!durable)cache?.transition?.(updateId,'finished');
      }catch{
        if(!durable)cache?.transition?.(updateId,'unconfirmed');
        await bale.send(owner,'نتیجهٔ درخواست '+updateId+' قطعی نشد؛ برای جلوگیری از ارسال تکراری، خودکار دوباره انجام نمی‌شود.',nav);
      }
    }
    if(background){
      const ticket=background.offer(processing);
      if(!ticket){
        if(durable){await receipt(true);return;}
        cache?.transition?.(updateId,'interrupted');
        if(defer){await defer();return;}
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
    const m=(name,val,result)=>label(name,(val?stamp(val):'هیچ دادهٔ تأییدشده‌ای نیست')+(result==='stale'?' (تازه‌سازی ناموفق؛ نسخهٔ قبلی)':''));
    return sections(heading('وضعیت داده‌های ذخیره‌شده'),
      [m('کارکرد',s.hours,x.hours),m('مرخصی',s.leave,x.leave),m('آخرین تأییدهای تردد',s.approval),
       ...(Object.hasOwn(s,'roster')?[m('فهرست پرسنل',s.roster,x.roster)]:[])].join('\n'));
  }
  async function handleLeave(query,updateId,tap){
    picker.clear();pendingUntil=0;pendingScope=null;scopeConfirm=null;
    if(tap.kind==='open'){await showMenu(query,leaveView.reload());return;}
    if(tap.kind==='history'){leaveView.clear();await showMenu(query,leaveView.history());return;}
    if(tap.kind==='refresh'){
      leaveView.clear();
      if(!leaveDecisions?.refresh){
        await showMenu(query,leaveView.reload());return;
      }
      await processAcknowledged(updateId,'leave-review',null,async()=>{
        try{await leaveDecisions.refresh(finto,owner);}
        catch{
          await bale.send(owner,'فهرست تازه از فینتو تأیید نشد. هیچ درخواستی تغییر نکرد.',nav);return;
        }
        const view=leaveView.reload();
        await bale.send(owner,view.text,view.kb);
      });
      return;
    }
    if(tap.kind==='confirm'||tap.kind==='cancel'){
      await showMenu(query,leaveView.finish(tap.token,updateId,tap.kind==='cancel'));return;
    }
    const screen=leaveView.match(tap);
    if(!screen){await showMenu(query,leaveView.reload());return;}
    if(tap.kind==='p'||tap.kind==='d'){
      leaveView.dropConfirm();
      await showMenu(query,tap.kind==='p'?leaveView.page(screen,tap.n):leaveView.details(screen,tap.n));
    }else if(tap.kind==='a')await showMenu(query,leaveView.startConfirm(screen,tap.n,'approve'));
    else if(tap.kind==='r')await showMenu(query,leaveView.startConfirm(screen,tap.n,'reject'));
  }
  return {
    async callback(query,updateId) {
      if(!allowedCallback(query,owner)) return;
      const leaveTap=decodeLeaveCallback(query.data);
      if(leaveTap){
        acknowledge(query,'در حال پردازش…');
        await handleLeave(query,updateId,leaveTap);return;
      }
      const ready=readyCode(query.data);
      if(ready){
        leaveView.clear();acknowledge(query,'در حال پردازش…');
        if(ready==='menu'){await showMenu(query,readyMenu({projectReports}));return;}
        if(ready==='j'&&!projectReports){await replyMenu(readyMenu({projectReports}));return;}
        if(ready==='i'){
          const view=incompleteView(cache?.incomplete?.());
          if(!view.parts)await showMenu(query,view);
          else if(view.parts.length===1)await showMenu(query,{text:view.parts[0],kb:view.kb});
          else for(const text of view.parts)await bale.send(owner,text,view.kb);
          return;
        }
        let saved;
        try{saved=latestOriginal(originals,ready);}catch{/* no validated saved file */}
        if(saved?.range)await reportRange(updateId,saved.range);
        else if(saved?.spec)await reportFromCatalog(updateId,saved.spec,false);
        else await showMenu(query,{text:'برای این گزارش، فایل آمادهٔ معتبر پیدا نشد. گزارش تازه را از منو درخواست کنید.',kb:catalogNav});
        return;
      }
      const staffTap=parsePersonnelCallback(query.data);
      if(staffTap){
        const session=picker.match(staffTap);
        acknowledge(query,session?'در حال پردازش…':'این فهرست منقضی شده است.');
        if(!session)return;
        leaveView.clear();
        if(staffTap.action==='a'||staffTap.action==='i'){
          const view=picker.view(session,staffTap.action,staffTap.n);
          if(view)await showMenu(query,view);
        }else if(staffTap.action==='s'){
          const selected=picker.select(session,staffTap.n);
          if(selected)await showMenu(query,prepareScope(selected.step,selected.chosen));
          else await showMenu(query,picker.open(session.step));
        }else if(staffTap.action==='r'&&staffTap.n===0&&typeof roster?.refresh==='function'){
          await processAcknowledged(updateId,'roster',null,async()=>{
            try{await roster.refresh(finto);}
            catch{
              if(picker.session===session)await bale.send(owner,'فینتو فهرست تازه نداد؛ دادهٔ قبلی تغییر نکرد.',catalogNav);
              return;
            }
            if(picker.session===session)await replyMenu(picker.open(session.step));
          });
        }
        return;
      }
      const at=new Date(now());
      const pick=()=>selectCatalogMenu(query.data,at,{projectReports})??selectMenu(query.data,at);
      const v=responseCache&&typeof query.data==='string'&&Buffer.byteLength(query.data)<=64?
        responseCache.view('menu:'+jalali(at)+':'+query.data,pick):pick();
      acknowledge(query,v?'در حال پردازش…':'این دکمه دیگر معتبر نیست.');
      if(!v)return;
      leaveView.clear();pendingUntil=0;pendingScope=null;
      if(v.action==='catalog-token'){
        const match=scopeConfirm;
        if(!match||match.token!==v.token||match.until<=now()){
          await bale.send(owner,'این انتخاب منقضی یا نامعتبر است. گزارش را دوباره انتخاب کنید.',catalogNav);return;
        }
        scopeConfirm=null;picker.clear();
        if(!picker.current(match.person)){
          await bale.send(owner,'اطلاعات این پرسنل تغییر کرده یا فهرست معتبر نیست. نام را دوباره انتخاب کنید.',catalogNav);
          return;
        }
        await reportFromCatalog(updateId,match.spec,match.update);return;
      }
      scopeConfirm=null;picker.clear();
      if(v.text){await showMenu(query,v);return;}
      if(v.action==='catalog-request'){
        const scopes=reports[v.spec.kind].scopes;
        if(scopes.length){
          const step={...v,scopes,choices:{},until:now()+10*60_000};
          if(scopes[0]==='person')await showMenu(query,picker.open(step));
          else{pendingScope=step;await showMenu(query,requestScope());}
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
          await bale.photo(owner,card.bytes,heading('نمای تصویری گزارش')+' | '+card.data.as_of);
        });
      }else if(v.action==='probe'){
        if(!relay){await bale.send(owner,'مسیر Muse هنوز فعال نیست.',nav);return;}
        const result=relay.enqueue(updateId,'وضعیت نسخه');
        if(result==='queued')await bale.send(owner,'درخواست آزمون '+updateId+' ثبت شد و در صف پردازش Muse است. پاسخ در همین ربات می‌آید.',nav);
        if(result==='full')await bale.send(owner,'صف Muse پر است. آزمون ثبت نشد.',nav);
      }else if(v.action==='today'){
        const leave=cache?.leave?.(), incomplete=cache?.incomplete?.(), approval=cache?.approval?.();
        const line=(name,value,captured)=>label(name,(value===null?'داده‌ای نیست':fa(value))+
          (captured?' (ثبت '+stamp(captured)+')':''));
        await showMenu(query,{text:sections(heading('منوی اصلی ← وضعیت امروز'),
          [line('مرخصی معلق',leave?.data?.count??null,leave?.captured),
           line('تردد ناقص این ماه (نفر)',incomplete?.data?.people?.length??null,incomplete?.captured),
           label('آخرین تأییدهای تردد',approval?'ثبت '+stamp(approval.captured):'داده‌ای نیست')].join('\n')),
          kb:todayMenu});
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
        leaveView.clear();pendingUntil=0;pendingScope=null;scopeConfirm=null;picker.clear();
        if(text==='/start'&&!cache?.bottomReady?.(owner)){
          const installed=await bale.send(owner,'دکمهٔ «شروع مجدد» در منوی پایین همین گفت‌وگوست.',bottomKeyboard);
          if(Number.isSafeInteger(installed?.message_id)&&installed.message_id>0)cache?.markBottom?.(owner);
        }
        await bale.send(owner,title,keyboard);
      } else if(text==='/cancel') {
        leaveView.clear();pendingUntil=0;pendingScope=null;scopeConfirm=null;picker.clear();
        await bale.send(owner,'گزارش لغو شد.',keyboard);
      } else if(text===REPORT||text==='/report'){
        leaveView.clear();pendingScope=null;scopeConfirm=null;picker.clear();
        pendingUntil=now()+10*60_000;
        const m=rangeMenu(new Date(now()));
        await bale.send(owner,sections(m.text,rangeHint),m.kb);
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
        pendingScope=null;
        await replyMenu(picker.open(step));
      } else if(picker.session?.until>now()||scopeConfirm?.until>now()){
        await bale.send(owner,'برای انتخاب یا تأیید پرسنل از دکمه‌های بالا استفاده کنید.',catalogNav);
      } else if(pendingUntil>now()) {
        let range;
        try {range=parseReportRange(text);if(range.to>jalali(new Date(now())))throw new Error('future-date');} catch {await bale.send(owner,rangeError);return;}
        pendingUntil=0;
        await reportRange(updateId,range);
      } else if(relay && text && !message.forward_origin && !message.forward_from && !message.forward_from_chat &&
        !message.forward_sender_name && !message.forward_date && !message.is_automatic_forward && !message.via_bot &&
        Number.isSafeInteger(message.date) && now()-message.date*1000>=-60_000 && now()-message.date*1000<=24*60*60_000) {
        const request=text.replace(/^\/(?:muse|dot)(?:\s+|$)/u,'').trim();
        if(!request){await bale.send(owner,'بعد از /muse درخواستت را بنویس.');return;}
        const status=relay.enqueue(updateId,request);
        if(status==='queued')await bale.send(owner,'درخواست '+updateId+' ثبت شد و در صف پردازش Muse است. پس از شروع، در همین گفت‌وگو اطلاع می‌دهم.');
        else if(status==='too-long')await bale.send(owner,'درخواست طولانی است. حداکثر ۳۰۰۰ نویسه بفرستید.');
        else if(status==='full')await bale.send(owner,'صف Muse پر است. این درخواست ثبت نشد.');
      }
    },
    scan:makeAttendanceScan({bale,finto,owner,approver,remember,attempted,configured,lookback,max}),
  };
}
