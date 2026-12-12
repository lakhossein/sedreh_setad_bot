import {setTimeout as delay} from 'node:timers/promises';

export async function dispatchBatch(updates,{app,state,log=console}) {
  if(!Array.isArray(updates))throw new Error('updates');
  for(const update of updates){
    const id=update?.update_id;
    if(!Number.isSafeInteger(id)||!Number.isSafeInteger(id+1)||id<state.offset)continue;
    if(state.faulty)throw new Error('state-write-failed');
    state.rememberUpdate(id); // Checkpoint before handler: no duplicate callback/message sends.
    try{
      if(update.callback_query)await app.callback(update.callback_query,id);
      else await app.message(update.message,id);
    }catch{log.error('Bot message operation unconfirmed; no automatic retry.');}
  }
}

export async function pollForever({bale,app,state,tick,signal,log=console,now=()=>new Date(),wait=delay,onPoll=()=>{}}){
  while(!signal?.aborted){
    if(state.faulty)throw new Error('state-write-failed');
    tick(now());
    try{
      const updates=await bale.updates(state.offset);
      if(!signal?.aborted){
        if(Array.isArray(updates))try{onPoll();}catch{/* observability must not rewrite the transport outcome */}
        await dispatchBatch(updates,{app,state,log});
      }
    }catch(e){
      if(signal?.aborted)return;
      if(state.faulty)throw e;
      log.error('Bale polling unavailable; retrying polling only.');
      try{await wait(5000,null,{signal});}catch(err){if(!signal?.aborted)throw err;}
    }
  }
}
