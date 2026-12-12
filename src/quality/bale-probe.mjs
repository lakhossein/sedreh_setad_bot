import {performance} from 'node:perf_hooks';
import {WarmBaleTransport} from '../adapters/bale/warm-transport.mjs';
import {stats} from './response-performance.mjs';
import {isEntryPoint} from '../runtime/entrypoint.mjs';

export async function run({env=process.env,io=console,transportFor=(token,options)=>new WarmBaleTransport(token,options)}={}){
  let transport;
  try{
    transport=transportFor(env.BALE_TOKEN,{keepAliveMs:0});
    const measure=async()=>{
      const started=performance.now();
      const receipt=await transport.request('getMe');
      const data=receipt.response.ok?await receipt.response.json():null;
      if(data?.ok!==true||data.result?.is_bot!==true)throw new Error('unverified-bot');
      return {wall:performance.now()-started,newConnections:receipt.newConnections};
    };
    const cold=await measure(), samples=[];
    for(let i=0;i<8;i++)samples.push(await measure());
    const network=stats(samples.map(r=>r.wall));
    io.log(JSON.stringify({method:'getMe (read only)',cold_wall_ms:Math.round(cold.wall),
      warm_wall_ms:samples.map(x=>Math.round(x.wall)),new_connections_after_cold:samples.map(x=>x.newConnections),
      network_probe:network,live_instant_callback_certified:false,release_allowed:false}));
    return network.pass?3:2;
  }catch{io.error('Bale network timing could not be verified. This is not a release gate.');return 1;}
  finally{transport?.close();}
}

if(isEntryPoint(import.meta.url))process.exitCode=await run();
