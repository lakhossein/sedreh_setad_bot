import {performance} from 'node:perf_hooks';
import {Bale} from './clients.mjs';
import {benchmark,stats,DEADLINE_MS} from './performance.mjs';
try {
 const local=await benchmark({samples:12,delay:10});
 const b=new Bale(process.env.BALE_TOKEN),samples=[];
 for(let i=0;i<8;i++){
   const t=performance.now();
   const me=await b.me();
   if(!me?.is_bot)throw new Error('Not the bot token.');
   samples.push(performance.now()-t);
 }
 const live=stats(samples);
 console.log(JSON.stringify({deadline_ms:DEADLINE_MS,local_pass:local.pass,
   local_max_ms:Math.max(...Object.values(local.instant).map(x=>x.max)),
   read_only_bale_round_trip_ms:samples.map(m=>Math.round(m)),network_probe:live,
   live_instant_callback_not_yet_certified:true,release_allowed:false}));
 // A read-only network diagnostic cannot authorize a release, even if every sample is fast.
 process.exitCode=local.pass&&live.pass?3:2;
}catch{console.error('Live timing could not be verified. Release remains blocked.');process.exitCode=1;}
