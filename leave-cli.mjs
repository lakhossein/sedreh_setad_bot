import { readFileSync,writeFileSync,existsSync,mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { Bale } from './clients.mjs';
import { leaveReport } from './leave.mjs';
process.umask(0o077);
const slot=process.argv[2]??'';
try{
 if(!/^(?:manual-)?\d{4}-\d{2}-\d{2}-(?:12|21|\d{4})$/.test(slot)||!process.env.STATE_DIR||
   !/^[1-9]\d{1,19}$/.test(process.env.BALE_OWNER_ID??''))throw new Error('configuration');
 const input=JSON.parse(readFileSync(0,'utf8'));
 const report=leaveReport(input);
 const folder=resolve(process.env.STATE_DIR,'leave-reports');
 mkdirSync(folder,{recursive:true,mode:0o700});
 const file=resolve(folder,slot+'.json');
 if(existsSync(file)){console.log('Already submitted or recorded; no repeat.'); process.exitCode=2;}
 else {
  const b=new Bale(process.env.BALE_TOKEN), receipt={created:new Date().toISOString(),count:report.count,
      items:report.items,status:'submitted',acknowledged:0};
  writeFileSync(file,JSON.stringify(receipt),{flag:'wx',mode:0o600,flush:true});
  try {
   for(const msg of report.messages){
    const response=await b.send(process.env.BALE_OWNER_ID,msg);
    if(!Number.isSafeInteger(response?.message_id))throw new Error('unconfirmed');
    receipt.acknowledged++;
    writeFileSync(file,JSON.stringify(receipt),{mode:0o600,flush:true});
   }
   receipt.status='confirmed';
   writeFileSync(file,JSON.stringify(receipt),{mode:0o600,flush:true});
   console.log('Separate leave report confirmed. Request count:',report.count);
  }catch{
   receipt.status='uncertain';
   writeFileSync(file,JSON.stringify(receipt),{mode:0o600,flush:true});
   console.error('Leave report partially delivered or unconfirmed; do not resend automatically.');process.exitCode=2;
  }
 }
}catch{console.error('Unverified leave report; nothing sent.');process.exitCode=1;}
