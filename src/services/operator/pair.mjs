import {randomBytes} from 'node:crypto';
import {Bale} from '../../adapters/bale/client.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
import {resolveTokens} from '../../runtime/credentials.mjs';

export async function run({env=process.env,io=console,now=Date.now,
  pinFor=()=>randomBytes(12).toString('hex'),baleFor=token=>new Bale(token)}={}) {
  const bale=baleFor(env.BALE_TOKEN), me=await bale.me();
  if((await bale.webhook())?.url)throw new Error('Webhook active. Use a new bot.');
  const pin=pinFor(), start=Math.floor(now()/1000);
  io.log('Send this exact code (within 3 minutes) to https://ble.ir/'+me.username+' in a private chat: '+pin);
  let offset=0;
  while(now()/1000-start<180){
    const updates=await bale.updates(offset);
    for(const u of updates){
      offset=Math.max(offset,u.update_id+1);
      const m=u.message;
      if(m?.date>=start&&m.text?.trim()===pin&&m.chat?.type==='private'&&m.from?.id===m.chat.id&&Number.isSafeInteger(m.from?.id)&&m.from?.id>0) {
        io.log('BALE_OWNER_ID='+m.chat.id);
        return 0;
      }
    }
  }
  return 1;
}

export async function main(){
  try{return await run({env:await resolveTokens(process.env,{need:['BALE_TOKEN']})});}
  catch{console.error('Pairing unavailable. Check the bot token and webhook.');return 1;}
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
