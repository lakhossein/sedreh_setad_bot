import {performance} from 'node:perf_hooks';
import {makeApp} from './app.mjs';
export const DEADLINE_MS=500;
const flow=[
 ['منوی اصلی','v4:home'],['وضعیت نسخه','v4:ver'],['انتخاب بازه','v4:reports'],
 ['نمایش تقویم','v4:c:S:1405-09'],['آخرین مرخصی','v4:leave'],['آخرین تأیید تردد','v4:recent']
];
const fakeOwner='99';
export function stats(xs){
 const sorted=[...xs].sort((a,b)=>a-b);
 if(!sorted.length)throw new Error('no timings');
 return {n:sorted.length,p50:Math.round(sorted[Math.ceil(sorted.length*.5)-1]*10)/10,
  p95:Math.round(sorted[Math.ceil(sorted.length*.95)-1]*10)/10,
  max:Math.round(sorted.at(-1)*10)/10,pass:sorted.every(m=>m<=DEADLINE_MS)};
}
export async function benchmark({samples=12,delay=0}={}){
 const instant={},t=Date.parse('2026-12-12T14:30:00Z');
 let calls=0,sends=0,answers=0;
 const after=()=>delay?new Promise(r=>setTimeout(r,delay)):Promise.resolve();
 const app=makeApp({owner:fakeOwner,now:()=>t,archive:async()=>{calls++;throw new Error('not instant');},
  finto:new Proxy({}, {get(){return ()=>{calls++;throw new Error('live Finto');};}}),
  latest:k=>[k==='leave'?'آخرین گزارش: ۰ مرخصی':'آخرین گزارش تردد: ۳ تأیید'],
  bale:{answer:async()=>{answers++;await after();},send:async()=>{sends++;await after();}}});
 for(const [title,data] of [...flow,['منوی پایین: شروع مجدد','text:شروع مجدد'],['دستور /start','text:/start']]){
  const xs=[];
  for(let i=0;i<samples;i++){
   const sent=sends, start=performance.now();
   if(data.startsWith('text:')) await app.message({text:data.slice(5),date:t/1000,
    from:{id:99},chat:{id:99,type:'private'}},100+i);
   else await app.callback({id:'fake-button',data,from:{id:99},message:{chat:{id:99,type:'private'}}},100+i);
   if(sends===sent)throw new Error('No response on supported fast path.');
   xs.push(performance.now()-start);
  }
  instant[title]=stats(xs);
 }
 if(calls!==0)throw new Error('An instant request reached Finto or the archive worker.');
 return {deadline_ms:DEADLINE_MS,pass:Object.values(instant).every(x=>x.pass),instant,checks:{fintoCalls:calls,answeredCallbacks:answers}};
}
