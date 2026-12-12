import {constants,openSync,closeSync,readFileSync,fstatSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {privateState,hasMaintenanceMarker,lockState} from '../../runtime/state-guard.mjs';
import {HEARTBEAT_FILE,processIdentity} from '../../runtime/health-heartbeat.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';

const idleMs=120_000;
function readObservation(folder){
  const fd=openSync(join(folder,HEARTBEAT_FILE),constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const st=fstatSync(fd);
    if(!st.isFile()||st.nlink!==1||(st.mode&0o077)!==0||st.size<20||st.size>512)throw new Error('unsafe-heartbeat');
    return JSON.parse(readFileSync(fd,'utf8'));
  }finally{closeSync(fd);}
}

// A healthy check proves recent Bale polling on this same host, not user-visible delivery.
export function inspectHealth(state,{now=Date.now,identity=processIdentity}={}){
  let folder, row;
  try{
    folder=privateState(state);
    if(hasMaintenanceMarker(folder))return {state:'maintenance',observed:false,deliveryVerified:false};
    row=readObservation(folder);
  }catch(e){return {state:e.code==='ENOENT'?'missing':'unverifiable',observed:false,deliveryVerified:false};}
  if(row?.schema!==1||!Number.isSafeInteger(row.pid)||row.pid<1||!Number.isSafeInteger(row.observed)||
     !['starting','polling'].includes(row?.state))return {state:'unverifiable',observed:false,deliveryVerified:false};
  let current;
  try{current=identity(row.pid);}catch{return {state:'unverifiable',observed:false,deliveryVerified:false};}
  if(!current||current.boot!==row.boot||current.startTicks!==row.startTicks)
    return {state:'inactive',observed:true,deliveryVerified:false};
  const elapsed=now()-row.observed;
  if(!Number.isSafeInteger(elapsed)||elapsed<-1000)
    return {state:'unverifiable',observed:false,deliveryVerified:false};
  const condition=elapsed>idleMs?'stale':row.state==='starting'?'starting':'healthy';
  return {state:condition,observed:true,sincePollMs:row.state==='polling'?Math.max(elapsed,0):null,deliveryVerified:false};
}

export async function runWatchdog({env=process.env,args=process.argv.slice(2),io=console,
  check=inspectHealth,wait=delay,signal}={}){
  const state=env.STATE_DIR;
  if(!args.length){
    const health=check(state);
    io.log(JSON.stringify(health));
    return health.state==='healthy'?0:['stale','inactive','missing'].includes(health.state)?1:2;
  }
  if(args.length!==1||args[0]!=='--loop')return 2;
  let watchdogLock;
  try{
    watchdogLock=lockState(state,{exclusive:true,watchdog:true});
    let last;
    while(!signal?.aborted){
      const observed=check(state);
      if(observed.state!==last){io.log(JSON.stringify(observed));last=observed.state;}
      // Same-host best effort; host suspension pauses checks as well as the bot.
      await wait(300_000,null,{signal});
    }
  }catch{
    if(!signal?.aborted){io.error('watchdog-loop-unavailable');return 2;}
  }finally{watchdogLock?.release();}
  return 0;
}

if(isEntryPoint(import.meta.url))process.exitCode=await runWatchdog();
