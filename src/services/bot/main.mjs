import {Bale} from '../../adapters/bale/client.mjs';
import {WarmBaleTransport} from '../../adapters/bale/warm-transport.mjs';
import {Finto} from '../../adapters/finto/client.mjs';
import {OriginalExports} from '../../adapters/finto/original-exports.mjs';
import {Relay} from '../../adapters/relay/relay.mjs';
import {SnapshotStore,makeCache} from '../../adapters/storage/snapshots.mjs';
import {PersonnelRoster} from '../../adapters/storage/personnel-roster.mjs';
import {LeaveDecisionStore} from '../../adapters/storage/leave-decision-store.mjs';
import {visualProvider} from '../../adapters/visual/cards.mjs';
import {VERSION} from '../../domain/attendance.mjs';
import {makeApp} from '../../app/router.mjs';
import {latestProvider} from '../../app/latest-reports.mjs';
import {BackgroundJobs} from '../../app/background-jobs.mjs';
import {makeResponseCache} from '../../app/response-cache.mjs';
import {approvalWorker,reportWorker} from '../../runtime/locations.mjs';
import {runJsonWorker} from '../../runtime/json-worker.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
import {botConfig} from './config.mjs';
import {openBotState} from './state.mjs';
import {makeScheduler} from './scheduler.mjs';
import {makeMizitoJobs} from './mizito-jobs.mjs';
import {pollForever} from './poll.mjs';
import {lockState} from '../../runtime/state-guard.mjs';
import {resolveTokens} from '../../runtime/credentials.mjs';
import {createHeartbeat} from '../../runtime/health-heartbeat.mjs';

export const FOREGROUND_SQLITE_WAIT_MS=50;

export async function runBot({
  env=process.env, linkFor=(token,options)=>new WarmBaleTransport(token,options),
  clients=(env,link)=>({bale:new Bale(env.BALE_TOKEN,link.fetch),finto:new Finto(env.FINTO_TOKEN)}),
  runWorker=runJsonWorker,poll=pollForever,signal,log=console,mizitoRelease,
}={}) {
  const config=botConfig(env);
  const {owner,managers,folder,live}=config;
  const link=linkFor(env.BALE_TOKEN,{python:config.python});
  const closeLink=()=>link.close();
  signal?.addEventListener('abort',closeLink,{once:true});
  let store, originals, roster, leaveDecisions, writeLock, heartbeat;
  try {
    if(signal?.aborted)return;
    writeLock=lockState(folder,{create:true});
    const {bale,finto}=clients(env,link);
    await link.prewarm();
    if(!(await bale.me())?.is_bot)throw new Error('bot-token');
    if((await bale.webhook())?.url)throw new Error('webhook-already-active');
    const state=openBotState(folder);
    store=new SnapshotStore(folder,{busyMs:FOREGROUND_SQLITE_WAIT_MS});
    originals=new OriginalExports(folder,{busyMs:FOREGROUND_SQLITE_WAIT_MS});
    roster=new PersonnelRoster(folder,{busyMs:FOREGROUND_SQLITE_WAIT_MS});
    // The live composition is read-only: no queue grants, operator, or mutation adapter.
    leaveDecisions=new LeaveDecisionStore(folder,{owner,owners:managers,busyMs:FOREGROUND_SQLITE_WAIT_MS});
    const cache=makeCache(store,finto,{roster});
    store.recoverInterrupted();
    const visual=visualProvider(folder,cache,doc=>runWorker(config.python,reportWorker('render-card.py'),doc,{maxBytes:300000,timeoutMs:10000,env}));
    const responseCache=makeResponseCache();
    const background=new BackgroundJobs({parallel:1,capacity:8});
    // One app instance per manager: menu/session state stays separate per
    // chat, while stores, cache and the background queue are shared.
    // Scheduled scans and notifications run on the primary owner's app.
    const apps=new Map(managers.map(manager=>[manager,makeApp({
      owner:manager,bale,finto,cache,visual,responseCache,originals,roster,leaveDecisions,projectReports:config.projectReports,
      background,latest:latestProvider(folder,cache),
      relay:config.bridge?new Relay(folder,manager,undefined,managers):null,configured:config.configured,lookback:config.lookback,max:config.max,
      approver:live?async ({id,title,person})=>(await runWorker(config.browserPython,approvalWorker,
        {id,title,person:{personnel_code:person.personnel_code}},
        {maxBytes:1024,timeoutMs:55000,env,browser:true})).toString().trim()==='verified':null,
      attempted:state.attempted,remember:state.remember,
    })]));
    const primaryApp=apps.get(owner);
    const app={
      message:(message,updateId)=>apps.get(String(message?.chat?.id))?.message(message,updateId),
      callback:(query,updateId)=>apps.get(String(query?.message?.chat?.id))?.callback(query,updateId),
      scan:primaryApp.scan,
    };
    const tick=makeScheduler({app,cache,visual,responseCache,state,innerCache:config.innerCache,innerScan:config.innerScan,log});
    log.log('Finto/Bale v'+VERSION+' ('+(live?'browser':'preview')+')');
    heartbeat=createHeartbeat(folder);
    heartbeat?.mark('starting');
    const mizitoTick=makeMizitoJobs({...mizitoRelease,log});
    await poll({bale,app,state,tick: now=>{tick(now);mizitoTick(now);},log,signal,onPoll:()=>heartbeat?.mark('polling')});
  }finally{
    signal?.removeEventListener('abort',closeLink);
    try {
      closeLink();
      try { originals?.close(); } finally {
        try { roster?.close(); } finally {
          try { leaveDecisions?.close(); } finally { store?.close(); }
        }
      }
      await heartbeat?.settled();
    } finally { writeLock?.release(); }
  }
}

export async function main(){
  process.umask(0o077);
  const controller=new AbortController();
  const halt=code=>()=>{
    // Exit promptly as before; durable receipts decide recovery at the next startup.
    controller.abort();
    process.exit(code);
  };
  const stopInt=halt(130),stopTerm=halt(143);
  process.once('SIGINT',stopInt);process.once('SIGTERM',stopTerm);
  try{await runBot({env:await resolveTokens(process.env),signal:controller.signal});}
  catch{console.error('Startup or local state error. Check env, credentials, webhook and permissions.');return 1;}
  finally{process.removeListener('SIGINT',stopInt);process.removeListener('SIGTERM',stopTerm);}
  return 0;
}

if(isEntryPoint(import.meta.url))process.exitCode=await main();
