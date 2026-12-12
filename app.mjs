import {createHash} from 'node:crypto';
import { VERSION,REPORT,allowed,parseRange,shortWindow,workTypes,classify,rowsForArchive,jalali } from './core.mjs';
import {HOME,RESTART,bottomKeyboard,allowedCallback,keyboard,title,nav,rangeMenu,selectMenu,refreshRange,summaryNav} from './menu.mjs';
import {snapshotTime,stamp} from './cache.mjs';
export { keyboard };
const rangeHint='بازهٔ شمسی را وارد کنید. نمونه: ۱۴۰۵/۰۹/۰۱ تا ۱۴۰۵/۰۹/۱۵';
const rangeError='تاریخ نامعتبر است. تاریخ‌ها را شمسی و به ترتیب، حداکثر برای ۹۳ روز وارد کنید.';

export function makeApp({bale,finto,owner,archive,approver,remember,attempted,configured,relay,latest,cache,visual,background,responseCache,lookback=31,max=20,now=()=>Date.now()}) {
  let pendingUntil=0;
  async function reportRange(range,{update=false}={}) {
    let zip,source,snapshotId;
    try {
      let reports;
      if(cache){
        cache.record(range);
        let snap=cache.work(range);
        if(update){
          try {
            const r=await cache.exact(range);
            snap=r.snapshot??snap;
            if(r.status==='busy')await bale.send(owner,'به‌روزرسانی دیگری در حال اجراست. اگر نسخهٔ ذخیره‌شده‌ای باشد، همان ارائه می‌شود.',nav);
          }catch {
            if(snap)await bale.send(owner,'فینتو دادهٔ تازه نداد؛ نسخهٔ قبلی با زمان اصلی‌اش ارسال می‌شود.',nav);
          }
        }
        if(!snap){await bale.send(owner,'هنوز داده‌ای برای کل این بازه ذخیره نیست.',refreshRange(range));return;}
        reports=snap.persons;
        source=snapshotTime(snap.captured);
        snapshotId=snap.captured;
      }else{
        const people=await finto.persons(true);
        const ids=people.filter(x=>x.is_active===true).map(x=>x.id);
        if(!ids.length){await bale.send(owner,'پرسنل فعالی برای گزارش پیدا نشد.',nav);return;}
        if(ids.some(x=>typeof x!=='string'||!x)||new Set(ids).size!==ids.length)throw new Error('invalid-ids');
        reports=rowsForArchive(people,await finto.timesheet(range,ids),range);
      }
      if(!reports.length){await bale.send(owner,'پرسنل فعالی برای این گزارش ثبت نشده.'+(source?'\n'+source:''),nav);return;}
      const renderDoc={...range,persons:reports};
      if(responseCache&&snapshotId!==undefined){
        const identity=createHash('sha256').update(JSON.stringify(renderDoc)).digest('hex');
        zip=await responseCache.zip('hours:'+snapshotId+':'+range.from+':'+range.to+':'+identity,()=>archive(renderDoc));
      }else zip=await archive(renderDoc);
    } catch {
      await bale.send(owner,'گزارش کامل و قابل‌تأیید نیست؛ فایل ناقص ارسال نشد.',refreshRange(range));
      return;
    }
    await bale.archive(owner,zip,range,source);
  }
  async function processAcknowledged(updateId,kind,range,work){
    if(cache?.register&&!cache.register(updateId,kind,range))return;
    const span=range?'\nبازه: '+range.from+' تا '+range.to:'';
    async function receipt(queued){
      try {
        await bale.send(owner,'درخواست شما ثبت شد و '+(queued?'در صف پردازش است.':'در حال پردازش است.')+'\nشمارهٔ پیگیری: '+updateId+span,nav);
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
      const v=responseCache&&typeof query.data==='string'&&Buffer.byteLength(query.data)<=64?
        responseCache.view('menu:'+jalali(at)+':'+query.data,()=>selectMenu(query.data,at)):selectMenu(query.data,at);
      void Promise.resolve().then(()=>bale.answer(query.id,v?undefined:'این دکمه دیگر معتبر نیست.')).catch(()=>{});
      if(!v)return;
      pendingUntil=0;
      if(v.text){await bale.send(owner,v.text,v.kb);return;}
      if(v.action==='zip'||v.action==='refresh'){
        const refreshing=v.action==='refresh';
        await processAcknowledged(updateId,v.action,v.range,()=>reportRange(v.range,{update:refreshing}));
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
        const get=()=>{const result=latest?.(v.action);return {texts:Array.isArray(result)&&result.length?result:['هنوز گزارش ثبت‌شده‌ای از این نوع نیست.'],hasCard:Boolean(visual?.available(v.action))};};
        const {texts,hasCard}=responseCache?responseCache.view('latest:'+v.action,get):get();
        for(let i=0;i<texts.length;i++)await bale.send(owner,texts[i],i===texts.length-1?summaryNav(v.action,hasCard):undefined);
      }
    },
    async message(message,updateId) {
      if(!allowed(message,owner)||typeof message.text!=='string') return;
      const text=message.text.trim();
      if(text==='/start'||text==='/version'||text===HOME||text===RESTART){
        pendingUntil=0;
        if(text==='/start'&&!cache?.bottomReady?.()){
          const installed=await bale.send(owner,'دکمهٔ «شروع مجدد» در منوی پایین همین گفت‌وگوست.',bottomKeyboard);
          if(Number.isSafeInteger(installed?.message_id))cache?.markBottom?.();
        }
        await bale.send(owner,title,keyboard);
      } else if(text==='/cancel') {
        pendingUntil=0;
        await bale.send(owner,'گزارش لغو شد.',keyboard);
      } else if(text===REPORT||text==='/report'){
        pendingUntil=now()+10*60_000;
        const m=rangeMenu(new Date(now()));
        await bale.send(owner,m.text+'\n'+rangeHint,m.kb);
      } else if(pendingUntil>now()) {
        let range;
        try {range=parseRange(text);} catch {await bale.send(owner,rangeError);return;}
        pendingUntil=0;
        await processAcknowledged(updateId,'zip',range,()=>reportRange(range));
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
    async scan(date) {
      const range=shortWindow(date,lookback);
      let scan;
      try {
        const [cat,people,groups]=await Promise.all([finto.config(),finto.persons(true),finto.groups()]);
        const enabled=workTypes(cat,configured);
        if(!enabled.length) throw new Error('no-verified-types');
        const codes=new Set(people.filter(p=>p.is_active===true&&p.personnel_code).map(p=>String(p.personnel_code)));
        const gids=groups.map(g=>g.id);
        if(gids.some(g=>typeof g!=='string'||!g)) throw new Error('invalid-group');
        const seen=new Set(), candidates=[];
        let skipped=0,total=0;
        for(const type of enabled) {
          const rs=codes.size?await finto.requests(range,type.code,gids,[...codes]):[];
          total+=rs.length;
          for(const r of rs) {
            if(!r?.id||seen.has(r.id)) throw new Error('cross-type-duplicate');
            seen.add(r.id);
          }
          const {eligible,skipped:ignored}=classify(rs,type,codes);
          for(const r of eligible) candidates.push({r,type});
          skipped+=ignored.length;
        }
        scan={skipped,total,candidates,codes,gids};
      } catch {
        await bale.send(owner,'بررسی فینتو تکمیل نشد. فهرست درخواست‌ها یا نوع آن‌ها قابل‌تأیید نبود؛ هیچ درخواستی تغییر نکرد.');
        return;
      }
      let approved=0,unknown=0,knownSkipped=0;
      let status = approver ? '' : '\nحالت آزمایشی است؛ هیچ درخواستی تغییر نکرد.';
      if(approver && scan.candidates.length>max) {
        status='\nتعداد از سقف مجاز هر نوبت بالاتر بود؛ هیچ موردی تغییر نکرد.';
      } else if(approver) for(const {r,type} of scan.candidates){
        if(attempted(r.id)){knownSkipped++;continue;}
        // Verify current type, pending state, identity and lack of hierarchy on Finto
        // before handing the request to the browser for independent live checks.
        try{
          const fresh=await finto.requests(range,type.code,scan.gids,[String(r.person.personnel_code)]);
          const hit=classify(fresh,type,scan.codes).eligible.filter(x=>x.id===r.id && x.title===r.title &&
            x.person.id===r.person.id && String(x.person.personnel_code)===String(r.person.personnel_code));
          if(hit.length!==1) {knownSkipped++; continue;}
        }catch{status='\nبازبینی قبل از تأیید کامل نشد؛ ادامه متوقف شد.';break;}
        try{
          remember(r.id);
          if(await approver(r)!==true) throw new Error('unverified-approval');
          approved++;
        }catch{
          unknown++;status='\nنتیجهٔ یک مورد نیاز به بررسی دستی دارد. ربات آن را تکرار نمی‌کند و این نوبت را متوقف کرده است.';break;
        }
      }
      await bale.send(owner,`خلاصهٔ فینتو | ${range.from} تا ${range.to}\nدر فهرست: ${scan.total} | واجد شرایط: ${scan.candidates.length}\nتأیید قطعی: ${approved} | نیازمند بررسی یا تغییر نکرده: ${scan.skipped+knownSkipped+unknown}${status}\nمرخصی‌ها تغییر نکردند.`);
    }
  };
}
