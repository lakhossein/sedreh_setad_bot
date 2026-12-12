import { randomBytes } from 'node:crypto';
import { Bale } from './clients.mjs';
const bale=new Bale(process.env.BALE_TOKEN);
const me=await bale.me();
if((await bale.webhook())?.url) throw new Error('Webhook active. Use a new bot.');
const pin=randomBytes(12).toString('hex');
const start=Math.floor(Date.now()/1000);
console.log('Send this exact code (within 3 minutes) to https://ble.ir/'+me.username+' in a private chat: '+pin);
let offset=0;
while(Date.now()/1000-start<180) {
  const updates=await bale.updates(offset);
  for(const u of updates) {
    offset=Math.max(offset,u.update_id+1);
    const m=u.message;
    if(m?.date>=start&&m.text?.trim()===pin&&m.chat?.type==='private'&&m.from?.id===m.chat.id&&Number.isSafeInteger(m.from?.id)&&m.from?.id>0) {
      console.log('BALE_OWNER_ID='+m.chat.id);
      process.exit(0);
    }
  }
}
process.exitCode=1;
