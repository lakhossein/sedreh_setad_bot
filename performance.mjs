import {performance} from 'node:perf_hooks';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {makeApp} from './app.mjs';
import {SnapshotStore,makeCache} from './cache.mjs';
import {latestProvider} from './latest.mjs';
import {OriginalExports} from './original-exports.mjs';
import {makeResponseCache} from './response-cache.mjs';

export const DEADLINE_MS=500;
const instantFlow=[
 ['فعال‌سازی اولیهٔ منوی پایین','install','/start'],
 ['دستور /start پس از فعال‌سازی','message','/start'],
 ['شروع مجدد پایین','message','شروع مجدد'],
 ['منوی اصلی','edit','v4:home'],['راهنما','edit','v4:ver'],['نسخه','edit','v4:version'],
 ['فهرست خروجی‌های رسمی','edit','v4:catalog'],['انتخاب بازهٔ کارکرد','edit','v4:cat:p'],
 ['ماه مرخصی شرکت','edit','v4:cat:vr'],['تأیید ماه مرخصی شرکت','edit','v4:cm:vr:1405:9'],
 ['سال ریز مرخصی','edit','v4:cat:vd'],['گرفتن نام پرسنل','edit','v4:cx:vd:1405:c'],
 ['تأیید بازهٔ پروژه','edit','v4:cr:pj:q:today'],
 ['ورود به بخش ZIP','edit','v4:reports'],['میان‌بر بازهٔ امروز','edit','v4:q:today'],
 ['انتخاب روز شروع','edit','v4:c:S:1405-09'],['ماه قبل','edit','v4:c:S:1405-08'],
 ['انتخاب روز پایان','edit','v4:d:S:1405-09-10'],
 ['تأیید بازه','edit','v4:d:E:1405-09-21:1405-09-10'],
 ['فهرست گزارش‌ها','edit','v4:summaries'],['آخرین گزارش مرخصی','send','v4:leave'],
 ['آخرین تأیید تردد','send','v4:recent'],['صفحهٔ ارتباط با Dot','edit','v4:dot'],
 ['دکمهٔ نامعتبر','toast','v4:invalid'],
];
const receipts=[
 ['آزمون ارتباط با Dot: ثبت درخواست','send','v4:probe'],
 ['ZIP اصلی: ثبت دانلود در نبود فایل','enqueue','v4:zip:1405-09-10:1405-09-21'],
 ['ZIP اصلی: ثبت دانلود تازه','enqueue','v4:refresh:1405-09-10:1405-09-21'],
 ['کارکرد: ثبت دانلود رسمی','enqueue-work','v4:cr:p:zip:1405-09-10:1405-09-21'],
 ['مرخصی شرکت: ثبت دانلود رسمی','enqueue-month','v4:cx:vr:1405:9:c'],
];
const fakeOwner='99';
const tick=Date.parse('2026-12-12T14:30:00Z');
const round=n=>Math.round(n*1000)/1000;

export function stats(xs){
 const sorted=[...xs].sort((a,b)=>a-b);
 if(!sorted.length)throw new Error('no timings');
 return {n:sorted.length,p50:round(sorted[Math.ceil(sorted.length*.5)-1]),
  p95:round(sorted[Math.ceil(sorted.length*.95)-1]),max:round(sorted.at(-1)),
  pass:sorted.every(m=>Number.isFinite(m)&&m<DEADLINE_MS)};
}

export async function benchmark({samples=12,delay=0}={}){
 if(!Number.isInteger(samples)||samples<1||samples>500||!Number.isFinite(delay)||delay<0)
  throw new Error('invalid offline benchmark bounds');
 const directory=mkdtempSync(join(tmpdir(),'finto-instant-bench-'));
 const instant={},receipt={};
 const check={fintoCalls:0,fallbackRenderCalls:0,archiveUploads:0,sends:0,edits:0,answeredCallbacks:0,queuedOriginals:0,queuedCatalog:0};
 let originals,store;
 try{
  store=new SnapshotStore(directory,{now:()=>tick});
  originals=new OriginalExports(directory,{now:()=>tick});
  store.put('approval','recent',null,{text:'۳ تردد تأیید شد.',confirmed_count:3},tick);
  store.put('leave','auto',{from:'1405/09/01',to:'1405/09/21'},
   {count:2,items:[{name:'نمونه الف',duration:'۱ ساعت'},{name:'نمونه ب',duration:'۲ ساعت'}]},tick);
  const cache=makeCache(store,null,{now:()=>tick});
  const after=()=>delay?new Promise(r=>setTimeout(r,delay)):Promise.resolve();
  const app=makeApp({owner:fakeOwner,now:()=>tick,cache,
   latest:latestProvider(directory,cache),responseCache:makeResponseCache(),visual:{available:()=>true},originals,
   finto:new Proxy({}, {get(){check.fintoCalls++;throw new Error('Instant route reached Finto');}}),
   archive:()=>{check.fallbackRenderCalls++;throw new Error('Legacy renderer called');},
   relay:{enqueue:()=> 'queued'},
   bale:{
    answer:async()=>{check.answeredCallbacks++;await after();},
    send:async()=>{check.sends++;await after();return {message_id:42};},
    edit:async()=>{check.edits++;await after();return {message_id:41};},
    archive:async()=>{check.archiveUploads++;throw new Error('Instant route tried uploading an archive');},
    document:async()=>{check.archiveUploads++;throw new Error('Instant route tried uploading a document');},
   }
  });
  let id=99;
  for(const [target,flow] of [[instant,instantFlow],[receipt,receipts]])for(const [label,kind,data] of flow){
   const xs=[];
   for(let i=0;i<samples;i++){
    id++;
    if(kind==='install'){
     store.db.prepare("DELETE FROM settings WHERE k=?").run('bottom-keyboard:'+fakeOwner);
    }
    const previous={...check};
    const start=performance.now();
    if(kind==='install'||kind==='message'){
     await app.message({text:data,date:tick/1000,from:{id:99},chat:{id:99,type:'private'}},id);
    }else{
     await app.callback({id:'timing-fixture',data,from:{id:99},message:{chat:{type:'private',id:99},message_id:41}},id);
    }
    xs.push(performance.now()-start);
    const changes={answers:check.answeredCallbacks-previous.answeredCallbacks,sends:check.sends-previous.sends,edits:check.edits-previous.edits};
    const expected={install:[0,2,0],message:[0,1,0],edit:[1,0,1],send:[1,1,0],enqueue:[1,1,0],'enqueue-work':[1,1,0],'enqueue-month':[1,1,0],toast:[1,0,0]}[kind];
    if([changes.answers,changes.sends,changes.edits].some((x,i)=>x!==expected[i]))
     throw new Error('Wrong offline response pattern: '+label);
    if(kind.startsWith('enqueue')){
     const job=originals.claim();
     const good=kind==='enqueue-month'?job?.kind==='vacation-report'&&job?.month?.year===1405&&job.month.month===9:
       job?.range?.from==='1405/09/10'&&job.range.to==='1405/09/21'&&
       (kind==='enqueue-work'?job.kind==='performance':job.kind===undefined);
     if(job?.id!==String(id)||!good)throw new Error('Original export not durably enqueued: '+label);
     if(job.kind)check.queuedCatalog++;
     else check.queuedOriginals++;
     originals.mark(job.id,'claimed','failed'); // clean up the synthetic job, never run a worker
    }
   }
   target[label]=stats(xs);
  }
  if(check.fintoCalls||check.fallbackRenderCalls||check.archiveUploads)throw new Error('Unexpected upstream work');
  return {deadline_ms:DEADLINE_MS,pass:[...Object.values(instant),...Object.values(receipt)].every(x=>x.pass),
   instant,receipt,checks:check};
 }finally{
  originals?.close();store?.close();rmSync(directory,{recursive:true,force:true});
 }
}
