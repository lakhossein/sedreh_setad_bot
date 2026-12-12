import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync,writeFileSync,renameSync,readFileSync,chmodSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { Bale,Finto } from './clients.mjs';
import { due,VERSION } from './core.mjs';
import { makeApp } from './app.mjs';
import { Relay } from './bridge.mjs';
import { latestProvider } from './latest.mjs';
import { SnapshotStore,makeCache } from './cache.mjs';
import { visualProvider } from './visual.mjs';
import { BackgroundJobs } from './jobs.mjs';
import { OriginalExports } from './original-exports.mjs';
import {makeResponseCache} from './response-cache.mjs';
import { WarmBaleTransport } from './warm-transport.mjs';
const root=dirname(fileURLToPath(import.meta.url));
const env=process.env;
process.umask(0o077);
let link;
for(const signal of ['SIGINT','SIGTERM']) process.once(signal,()=>{link?.close();process.exit(signal==='SIGINT'?130:143);});

function run(command,file,input,limit,timeout) {
  return new Promise((resolvePromise,reject)=>{
    const child=spawn(command,[file],{stdio:['pipe','pipe','ignore'],
      env:file.endsWith('approve.py')?{PATH:env.PATH,HOME:env.HOME,FINTO_UI_CONFIG:env.FINTO_UI_CONFIG,
        FINTO_UI_SESSION:env.FINTO_UI_SESSION,PLAYWRIGHT_BROWSERS_PATH:env.PLAYWRIGHT_BROWSERS_PATH}:env});
    const chunks=[]; let size=0;
    const killer=setTimeout(()=>{child.kill('SIGKILL');reject(new Error('child-timeout'));},timeout);
    child.stdout.on('data',buf=>{
      size+=buf.length;
      if(size>limit){child.kill('SIGKILL');reject(new Error('child-size'));}
      else chunks.push(buf);
    });
    child.stdin.on('error',()=>{});
    child.on('error',()=>{clearTimeout(killer);reject(new Error('child-error'));});
    child.on('close',code=>{clearTimeout(killer);code===0?resolvePromise(Buffer.concat(chunks)):reject(new Error('child-failed'));});
    child.stdin.end(JSON.stringify(input));
  });
}
function int(v,min,max) {
  const n=Number(v);
  if(!Number.isSafeInteger(n)||n<min||n>max) throw new Error('config-number');
  return n;
}
async function main(){
  const owner=env.BALE_OWNER_ID;
  if(!/^[1-9]\d{1,19}$/.test(owner??'')) throw new Error('BALE_OWNER_ID');
  link=new WarmBaleTransport(env.BALE_TOKEN,{python:env.PDF_PYTHON||'/usr/bin/python3'});
  await link.prewarm();
  const bale=new Bale(env.BALE_TOKEN,link.fetch), finto=new Finto(env.FINTO_TOKEN);
  if(!(await bale.me())?.is_bot) throw new Error('bot-token');
  if((await bale.webhook())?.url) throw new Error('webhook-already-active');
  const folder=resolve(env.STATE_DIR||root+'/state');
  mkdirSync(folder,{recursive:true,mode:0o700});chmodSync(folder,0o700);
  const stateFile=folder+'/state.json';
  let state;
  try {state=JSON.parse(readFileSync(stateFile,'utf-8'));}
  catch(e){if(e.code!=='ENOENT') throw e;state={offset:0,last:'',attempts:[]};}
  if(!Number.isSafeInteger(state.offset)||!Array.isArray(state.attempts)||typeof state.last!=='string') throw new Error('state');
  let faulty=false;
  function save(){
    try {writeFileSync(stateFile+'.tmp',JSON.stringify(state),{mode:0o600,flush:true});renameSync(stateFile+'.tmp',stateFile);}
    catch(e){faulty=true; throw e;}
  }
  const live=env.APPROVAL_MODE==='browser';
  if(live && (!env.FINTO_UI_CONFIG||!env.FINTO_UI_SESSION)) throw new Error('browser-config');
  const store=new SnapshotStore(folder),cache=makeCache(store,finto);
  store.recoverInterrupted();
  const visual=visualProvider(folder,cache,doc=>run(env.PDF_PYTHON||'/usr/bin/python3',root+'/render-card.py',doc,300000,10000));
  const responseCache=makeResponseCache();
  const app=makeApp({
    owner,bale,finto,cache,visual,responseCache,projectReports:env.FINTO_PROJECT_REPORTS!=='off',originals:new OriginalExports(folder),background:new BackgroundJobs({parallel:1,capacity:8}),latest:latestProvider(folder,cache),relay:env.DOT_BRIDGE==='queue'?new Relay(folder,owner):null, configured:[...new Set((env.FINTO_WORK_TYPES||'entrance').split(',').map(x=>x.trim()).filter(Boolean))],
    lookback:int(env.FINTO_LOOKBACK_DAYS||31,1,93),max:int(env.MAX_APPROVALS||20,1,100),
    approver:live?async ({id,title,person})=>(await run(env.BROWSER_PYTHON||'python3',root+'/approve.py',
      {id,title,person:{personnel_code:person.personnel_code}},1024,55_000)).toString().trim()==='verified':null,
    attempted:id=>state.attempts.includes(id),
    remember:id=>{state.attempts.push(id);save();}
  });
  let scanJob=null,cacheJob=null,lastCacheCheck=0,lastCardReady=false;
  console.log('Finto/Bale v'+VERSION+' ('+(live?'browser':'preview')+')');
  for(;;){
    if(faulty) throw new Error('state-write-failed');
    if(!cacheJob&&Date.now()-lastCacheCheck>=5*60_000){
      lastCacheCheck=Date.now();
      cacheJob=cache.refresh().then(r=>{if(r.value?.hours==='stale'||r.value?.leave==='stale')console.error('A cached source could not update.'); if(r.value?.leave==='updated'||r.value?.hours==='updated')responseCache.clearViews(); if(r.value?.leave==='updated'||!lastCardReady){lastCardReady=true;void visual.prewarm().catch(()=>{});}})
        .catch(()=>console.error('Cached refresh unavailable.')).finally(()=>{cacheJob=null;});
    }
    const now=new Date(), slot=env.FINTO_SCAN_MODE==='external'?null:due(now);
    if(slot&&slot!==state.last&&!scanJob) {
      state.last=slot;save();
      scanJob=app.scan(now).catch(()=>console.error('Scheduled run unconfirmed; no automatic retry.')).finally(()=>{scanJob=null;});
    }
    try{
      const updates=await bale.updates(state.offset);
      if(!Array.isArray(updates)) throw new Error('updates');
      for(const update of updates) {
        if(!Number.isSafeInteger(update.update_id)||update.update_id<state.offset) continue;
        if(faulty) break;
        state.offset=update.update_id+1;save();
        try {if(update.callback_query)await app.callback(update.callback_query,update.update_id);else await app.message(update.message,update.update_id);}
        catch {console.error('Bot message operation unconfirmed; no automatic retry.');}
      }
    } catch {
      console.error('Bale polling unavailable; retrying polling only.');
      await delay(5000);
    }
  }
}
main().catch(()=>{link?.close();console.error('Startup or local state error. Check env, credentials, webhook and permissions.');process.exitCode=1;});
