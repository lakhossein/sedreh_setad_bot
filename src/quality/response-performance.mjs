import {performance} from 'node:perf_hooks';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {makeApp} from '../app/router.mjs';
import {SnapshotStore,makeCache} from '../adapters/storage/snapshots.mjs';
import {PersonnelRoster} from '../adapters/storage/personnel-roster.mjs';
import {latestProvider} from '../app/latest-reports.mjs';
import {OriginalExports} from '../adapters/finto/original-exports.mjs';
import {makeResponseCache} from '../app/response-cache.mjs';
import {reportKey} from '../domain/report-catalog.mjs';

export const DEADLINE_MS=500;
const instantFlow=[
 ['فعال‌سازی اولیهٔ منوی پایین','install','/start'],
 ['دستور /start پس از فعال‌سازی','message','/start'],
 ['شروع مجدد پایین','message','شروع مجدد'],
 ['نمایش نسخه با پیام','message','/version'],['انصراف','message','/cancel'],
 ['راهنمای بازهٔ متنی','message','/report'],['بازهٔ متنی نامعتبر','bad-range','نامعتبر'],
 ['منوی اصلی','edit','v4:home'],['راهنما','edit','v4:ver'],['نسخه','edit','v4:version'],
 ['فهرست خروجی‌های رسمی','edit','v4:catalog'],['فهرست خروجی‌های آماده','edit','v4:ready'],
 ['تردد ناقص ذخیره‌شده','edit','v4:rd:i'],['انتخاب بازهٔ کارکرد','edit','v4:cat:p'],
 ['ماه مرخصی شرکت','edit','v4:cat:vr'],['تأیید ماه مرخصی شرکت','edit','v4:cm:vr:1405:9'],
 ['سال قبلِ مرخصی شرکت','edit','v4:cy:vr:1404'],
 ['سال ریز مرخصی','edit','v4:cat:vd'],['انتخاب سال ریز مرخصی','edit','v4:cm:vd:1405'],
 ['نمایش فهرست پرسنل','edit','v4:cx:vd:1405:c'],
 ['انتخاب پرسنل','picker-annual',null],
 ['نام متنی به جای دکمه','scope-annual-name','نام نمونه'],
 ['تأیید بازهٔ پروژه','edit','v4:cr:pj:q:today'],
 ['دریافت نام پروژه','edit','v4:cr:pj:zip:1405-09-10:1405-09-21'],
 ['ثبت نام پروژه','scope-project-name','پروژه نمونه'],
 ['انتخاب پرسنلِ پروژه','picker-project',null],
 ['تأیید نام منقضی‌شده','send','v4:ct:0000000000000000'],
 ['ورود به بخش ZIP','edit','v4:reports'],['میان‌بر بازهٔ امروز','edit','v4:q:today'],
 ['میان‌بر بازهٔ دیروز','edit','v4:q:yesterday'],['هفت روز اخیر','edit','v4:q:week'],
 ['این ماه تا امروز','edit','v4:q:month'],
 ['انتخاب روز شروع','edit','v4:c:S:1405-09'],['ماه قبل','edit','v4:c:S:1405-08'],
 ['انتخاب روز پایان','edit','v4:d:S:1405-09-10'],
 ['تأیید بازه','edit','v4:d:E:1405-09-21:1405-09-10'],
 ['فهرست گزارش‌ها','edit','v4:summaries'],['آخرین گزارش مرخصی','send','v4:leave'],
 ['آخرین تأیید تردد','send','v4:recent'],['صفحهٔ ارتباط با Muse','edit','v4:muse'],
 ['دکمهٔ نامعتبر','toast','v4:invalid'],
];
const receipts=[
 ['آزمون ارتباط با Muse: ثبت درخواست','send','v4:probe'],
 ['ارسال متن به Muse: ثبت درخواست','message','آزمون وضعیت'],
 ['ZIP اصلی: ثبت دانلود در نبود فایل','enqueue','v4:zip:1405-09-10:1405-09-21'],
 ['ZIP اصلی: ثبت دانلود تازه','enqueue','v4:refresh:1405-09-10:1405-09-21'],
 ['ZIP اصلی: ثبت بازهٔ متنی','text-enqueue','۱۴۰۵/۰۹/۱۰ تا ۱۴۰۵/۰۹/۲۱'],
 ['ZIP اصلی: ثبت بازهٔ بلند','long-enqueue','v4:zip:1404-12-25:1405-09-21'],
 ['تردد آماده: ثبت رسید','background','v4:rd:a'],
 ['مرخصی آماده: ثبت رسید','background','v4:rd:m'],
 ['ZIP اصلی ذخیره‌شده: رسید','background','v4:zip:1405-09-01:1405-09-02'],
 ['کارکرد: ثبت دانلود رسمی','catalog-work','v4:cr:p:zip:1405-09-10:1405-09-21'],
 ['کارکرد: ثبت دانلود تازه','catalog-work','v4:cr:p:refresh:1405-09-10:1405-09-21'],
 ['مرخصی شرکت: ثبت دانلود رسمی','catalog-month','v4:cx:vr:1405:9:c'],
 ['مرخصی شرکت: ثبت دانلود تازه','catalog-month','v4:cx:vr:1405:9:r'],
 ['مرخصی شرکت ذخیره‌شده: رسید','background','v4:cx:vr:1405:8:c'],
 ['ریز سالانهٔ مرخصی: ثبت درخواستِ تأییدشده','catalog-annual',null],
 ['گزارش پروژه: ثبت درخواستِ تأییدشده','catalog-project',null],
 ['تازه‌سازی: رسید','background','v4:fresh'],
 ['نمای تصویری مرخصی: رسید','background','v4:visual:leave'],
 ['نمای تصویری تردد: رسید','background','v4:visual:recent'],
];
const fakeOwner='99';
const tick=Date.parse('2026-12-12T14:30:00Z');
const round=n=>Math.round(n*1000)/1000;

export function stats(xs){
 const sorted=[...xs].sort((a,b)=>a-b);
 if(!sorted.length)throw new Error('no timings');
 return {n:sorted.length,p50:round(sorted[Math.ceil(sorted.length*.5)-1]),
  p95:round(sorted[Math.ceil(sorted.length*.95)-1]),max:round(sorted.at(-1)),
  pass:sorted.every(m=>Number.isFinite(m)&&m>=0&&m<DEADLINE_MS)};
}

export async function benchmark({samples=12,delay=0}={}){
 if(!Number.isInteger(samples)||samples<1||samples>500||!Number.isFinite(delay)||delay<0)
  throw new Error('invalid offline benchmark bounds');
 const directory=mkdtempSync(join(tmpdir(),'finto-instant-bench-'));
 const instant={},receipt={};
 const check={fintoCalls:0,fallbackRenderCalls:0,archiveUploads:0,sends:0,edits:0,answeredCallbacks:0,queuedOriginals:0,queuedCatalog:0,queuedSaved:0,backgroundTickets:0};
 let originals,store,roster;
 try{
  store=new SnapshotStore(directory,{now:()=>tick});
  originals=new OriginalExports(directory,{now:()=>tick});
  roster=new PersonnelRoster(directory,{now:()=>tick});
  const fixturePerson={id:'fixture-staff-id',name:'نام نمونه',code:'007'};
  await roster.refresh({persons:()=>[{id:fixturePerson.id,first_name:'نام',last_name:'نمونه',personnel_code:fixturePerson.code,is_active:true}]});
  const syntheticHash='a'.repeat(64);
  originals.db.prepare('INSERT INTO files VALUES(?,?,?,?,?,?)').run('1405/09/01:1405/09/02',tick,syntheticHash+'.zip',syntheticHash,100,1);
  originals.db.prepare('INSERT INTO catalog_files VALUES(?,?,?,?,?,?)').run(
   reportKey({kind:'vacation-report',month:{year:1405,month:8}}),tick,syntheticHash+'.xlsx',syntheticHash,100,'xlsx');
  store.put('approval','recent',null,{text:'۳ تردد تأیید شد.',confirmed_count:3},tick);
  store.put('leave','auto',{from:'1405/09/01',to:'1405/09/21'},
   {count:2,items:[{name:'نمونه الف',duration:'۱ ساعت'},{name:'نمونه ب',duration:'۲ ساعت'}]},tick);
  store.put('incomplete','latest',{from:'1405/09/01',to:'1405/09/20'},{people:[]},tick);
  const cache=makeCache(store,null,{now:()=>tick});
  const after=()=>delay?new Promise(r=>setTimeout(r,delay)):Promise.resolve();
  let lastMarkup;
  const app=makeApp({owner:fakeOwner,now:()=>tick,cache,
   latest:latestProvider(directory,cache),responseCache:makeResponseCache(),visual:{available:()=>true},originals,roster,
   finto:new Proxy({}, {get(){check.fintoCalls++;throw new Error('Instant route reached Finto');}}),
   archive:()=>{check.fallbackRenderCalls++;throw new Error('Legacy renderer called');},
   relay:{enqueue:()=> 'queued'},
   background:{offer:()=>{check.backgroundTickets++;return {queued:false,begin:()=>{}};}},
   bale:{
    answer:async()=>{check.answeredCallbacks++;await after();},
    send:async(_owner,_text,kb)=>{lastMarkup=kb;check.sends++;await after();return {message_id:42};},
    edit:async(_owner,_id,_text,kb)=>{lastMarkup=kb;check.edits++;await after();return {message_id:41};},
    archive:async()=>{check.archiveUploads++;throw new Error('Instant route tried uploading an archive');},
    document:async()=>{check.archiveUploads++;throw new Error('Instant route tried uploading a document');},
   }
  });
  const ownerMessage=text=>({text,date:tick/1000,from:{id:99},chat:{id:99,type:'private'}});
  const press=(data,id)=>app.callback({id:'timing-fixture',data,from:{id:99},message:{chat:{type:'private',id:99},message_id:41}},id);
  const annual='v4:cx:vd:1405:c', project='v4:cr:pj:zip:1405-09-10:1405-09-21';
  const choices={project:'پروژه نمونه',person:'نام نمونه'};
  let id=99;
  for(const [target,flow] of [[instant,instantFlow],[receipt,receipts]])for(const [label,kind,data] of flow){
   const xs=[];
   for(let i=0;i<samples;i++){
    id++;
    if(kind==='install'){
     store.db.prepare("DELETE FROM settings WHERE k=?").run('bottom-keyboard:'+fakeOwner);
    }
    if(['bad-range','text-enqueue'].includes(kind))await app.message(ownerMessage('/report'),id);
    if(['scope-annual-name','picker-annual','catalog-annual'].includes(kind))await press(annual,id);
    if(['scope-project-name','picker-project','catalog-project'].includes(kind))await press(project,id);
    if(['picker-project','catalog-project'].includes(kind))await app.message(ownerMessage(choices.project),id);
    if(['catalog-annual','catalog-project'].includes(kind))await press(lastMarkup?.inline_keyboard?.[0]?.[0]?.callback_data,id);
    const callbackData=data??lastMarkup?.inline_keyboard?.[0]?.[0]?.callback_data;
    if(kind.startsWith('picker-')&&!/^v4:ps:[a-f0-9]{16}:s:0$/.test(callbackData??''))throw new Error('Missing personnel picker token');
    if(data===null&&!kind.startsWith('picker-')&&!/^v4:ct:[a-f0-9]{16}$/.test(callbackData??''))throw new Error('Missing scope approval token');
    const previous={...check};
    const start=performance.now();
    const scope=kind.startsWith('scope-');
    if(scope||['install','message','bad-range','text-enqueue'].includes(kind)){
     await app.message(ownerMessage(data),id);
    }else{
     await press(callbackData,id);
    }
    xs.push(performance.now()-start);
    const changes={answers:check.answeredCallbacks-previous.answeredCallbacks,sends:check.sends-previous.sends,edits:check.edits-previous.edits};
    const catalog=kind.startsWith('catalog-');
    const expected=scope?[0,1,0]:catalog?[1,1,0]:kind.startsWith('picker-')?[1,0,1]:{
     install:[0,2,0],message:[0,1,0],edit:[1,0,1],send:[1,1,0],enqueue:[1,1,0],
     toast:[1,0,0],'long-enqueue':[1,1,0],'bad-range':[0,1,0],'text-enqueue':[0,1,0],background:[1,1,0]}[kind];
    if([changes.answers,changes.sends,changes.edits].some((x,i)=>x!==expected[i]))
     throw new Error('Wrong offline response pattern: '+label);
    if(kind==='background'&&check.backgroundTickets-previous.backgroundTickets!==1)
     throw new Error('Expected one background receipt: '+label);
    if(kind==='background'&&(/^(?:v4:zip|v4:cx:vr|v4:rd:[am])/.test(callbackData))){
     const job=originals.claim();
     if(job?.id!==String(id)||!job.reuseSaved)throw new Error('Cached request not durably enqueued: '+label);
     check.queuedSaved++;originals.mark(job.id,'claimed','failed');
    }
    if(catalog||['enqueue','text-enqueue','long-enqueue'].includes(kind)){
     const job=originals.claim();
     const rangeGood=job?.range?.from==='1405/09/10'&&job.range.to==='1405/09/21';
     const good=kind==='catalog-month'?job?.kind==='vacation-report'&&job?.month?.year===1405&&job.month.month===9:
      kind==='catalog-annual'?job?.kind==='vacation-details'&&job?.year===1405&&job.scope?.person?.name===choices.person&&job.scope.person.id===fixturePerson.id&&job.scope.person.code===fixturePerson.code:
      kind==='catalog-project'?job?.kind==='project-report'&&rangeGood&&job.scope?.person?.name===choices.person&&job.scope.person.id===fixturePerson.id&&job.scope.person.code===fixturePerson.code&&job.scope?.project?.name===choices.project:
      kind==='catalog-work'?job?.kind==='performance'&&rangeGood:
      kind==='long-enqueue'?job?.kind===undefined&&job?.segment?.index===1&&job?.segment?.total===3&&job?.requestedRange?.to==='1405/09/21':
       job?.kind===undefined&&rangeGood;
     if(job?.id!==String(id)||!good)
      throw new Error('Original export not durably enqueued: '+label);
     if(catalog)check.queuedCatalog++;else check.queuedOriginals++;
     originals.mark(job.id,'claimed','failed'); // clean up the synthetic job, never run a worker
    }
   }
   target[label]=stats(xs);
  }
  if(check.fintoCalls||check.fallbackRenderCalls||check.archiveUploads)throw new Error('Unexpected upstream work');
  return {deadline_ms:DEADLINE_MS,pass:[...Object.values(instant),...Object.values(receipt)].every(x=>x.pass),
   instant,receipt,checks:check};
 }finally{
  roster?.close();originals?.close();store?.close();rmSync(directory,{recursive:true,force:true});
 }
}
