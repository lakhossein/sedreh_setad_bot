import {performance} from 'node:perf_hooks';
import {makeApp} from './app.mjs';
import {stats} from './performance.mjs';
import {WarmBaleTransport} from './warm-transport.mjs';
import {SnapshotStore,makeCache} from './cache.mjs';
import {latestProvider} from './latest.mjs';
import {makeResponseCache} from './response-cache.mjs';
import {jalali} from './core.mjs';
const now=Date.now(),today=jalali(new Date(now)),dash=today.replaceAll('/','-');
const date=dash.slice(0,7),fakeOwner='99';
const paths=[
 ['فعال‌سازی اولیه منوی پایین','install','/start'],['دستور /start پس از فعال‌سازی','message','/start'],['شروع مجدد پایین','message','شروع مجدد'],
 ['منوی اصلی','callback','v4:home'],['راهنما و نسخه','callback','v4:ver'],
 ['ورود به بخش ZIP','callback','v4:reports'],['انتخاب روز شروع','callback','v4:c:S:'+date],
 ['انتخاب روز پایان','callback','v4:d:S:'+dash],['تأیید بازه','callback','v4:d:E:'+dash+':'+dash],
 ['فهرست گزارش‌ها','callback','v4:summaries'],['آخرین گزارش مرخصی','callback','v4:leave'],
 ['آخرین تأیید تردد','callback','v4:recent'],['صفحه ارتباط با Dot','callback','v4:dot']
];
let link,store;
try{
 if(!process.env.STATE_DIR)throw new Error('missing-state');
 const samples=Math.max(1,Math.min(12,Number(process.env.PERF_SAMPLES||6)));
 store=new SnapshotStore(process.env.STATE_DIR);
 const cache=makeCache(store,null), latest=latestProvider(process.env.STATE_DIR,cache);
 link=new WarmBaleTransport(process.env.BALE_TOKEN);
 const cold=await link.prewarm();
 async function run(withNetwork){
  let sent=0,liveSockets=0,bottom=true;
  const stub={...cache,bottomReady:()=>bottom,markBottom:()=>{bottom=true;}};
  const app=makeApp({owner:fakeOwner,now:()=>now,latest,cache:stub,responseCache:makeResponseCache(),
   visual:{available:()=>true},
   finto:new Proxy({}, {get(){return ()=>{throw new Error('Instant route tried Finto.');};}}),
   bale:{answer:async()=>{},send:async()=>{
    sent++;
    if(withNetwork){
     const r=await link.request('getMe',{});
     if(r.newConnections)liveSockets++;
     const body=await r.response.json();
     if(body?.ok!==true||body?.result?.is_bot!==true)throw new Error('Probe not verified.');
    }
    return {message_id:1};
   }}});
  const timings={};
  for(const [label,kind,data] of paths){
   const rows=[];
   for(let i=0;i<samples;i++){
    const begin=performance.now(),s=sent;
    if(kind==='install')bottom=false;
    if(kind==='message'||kind==='install')await app.message({text:data,date:Math.floor(now/1000),from:{id:99},chat:{type:'private',id:99}},i+1);
    else await app.callback({id:'timing-fixture',data,from:{id:99},message:{chat:{type:'private',id:99}}},i+1);
    if(sent===s)throw new Error('No simulated response for '+label);
    rows.push(performance.now()-begin);
   }
   timings[label]=stats(rows);
  }
  return {timings,liveSockets};
 }
 const local=await run(false), simulated=await run(true);
 const rows=paths.map(([route])=>({route,local:local.timings[route],warm:simulated.timings[route]})).sort((a,b)=>b.warm.max-a.warm.max);
 console.log(JSON.stringify({samples,cold,rows,warmReconnections:simulated.liveSockets,
   methodology:'Actual app paths + read-only getMe mail delivery surrogate; no user messages sent. Not live user click certification.'}));
}catch{console.error('Per-action benchmark unavailable; do not claim a release pass.');process.exitCode=1;}
finally{link?.close();store?.close();}
