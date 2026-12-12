import {due} from '../../domain/attendance.mjs';

export function makeScheduler({app,cache,visual,responseCache,state,innerCache,innerScan,log=console}) {
  let scanJob=null,cacheJob=null,lastCacheCheck=-Infinity,lastCardReady=false;
  return function tick(now) {
    if(innerCache&&!cacheJob&&+now-lastCacheCheck>=5*60_000) {
      lastCacheCheck=+now;
      cacheJob=Promise.resolve().then(()=>cache.refresh()).then(r=>{
        if(r.value?.hours==='stale'||r.value?.leave==='stale'||r.value?.roster==='stale')log.error('A cached source could not update.');
        if(r.value?.leave==='updated'||r.value?.hours==='updated')responseCache.clearViews();
        if(r.value?.leave==='updated'||!lastCardReady){
          lastCardReady=true;
          void visual.prewarm().catch(()=>{});
        }
      }).catch(()=>log.error('Cached refresh unavailable.')).finally(()=>{cacheJob=null;});
    }
    const slot=innerScan?due(now):null;
    if(slot&&slot!==state.slot&&!scanJob){
      state.rememberSlot(slot); // Durable checkpoint: never replay an ambiguous run.
      scanJob=Promise.resolve().then(()=>app.scan(now)).catch(()=>{
        log.error('Scheduled run unconfirmed; no automatic retry.');
      }).finally(()=>{scanJob=null;});
    }
  };
}
