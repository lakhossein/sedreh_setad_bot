import {readFileSync,writeFileSync,existsSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {Bale} from '../../adapters/bale/client.mjs';
import {leaveReport} from '../../domain/leave.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
import {lockState} from '../../runtime/state-guard.mjs';

export async function run({env=process.env,args=process.argv.slice(2),io=console,
  read=()=>readFileSync(0,'utf8'),baleFor=token=>new Bale(token),now=()=>new Date()}={}) {
  const slot=args[0]??'';
  let writeLock;
  try{
    if(!/^(?:manual-)?\d{4}-\d{2}-\d{2}-(?:10|12|14|21|\d{4})$/.test(slot)||!env.STATE_DIR||
      !/^[1-9]\d{1,19}$/.test(env.BALE_OWNER_ID??''))throw new Error('configuration');
    writeLock=lockState(env.STATE_DIR,{create:true});
    const time=now(), report=leaveReport(JSON.parse(read()),time);
    const folder=resolve(env.STATE_DIR,'leave-reports');
    mkdirSync(folder,{recursive:true,mode:0o700});
    const file=resolve(folder,slot+'.json');
    if(existsSync(file)){io.log('Already submitted or recorded; no repeat.');return 2;}
    const b=baleFor(env.BALE_TOKEN), receipt={created:time.toISOString(),count:report.count,
      items:report.items,status:'submitted',acknowledged:0};
    writeFileSync(file,JSON.stringify(receipt),{flag:'wx',mode:0o600,flush:true});
    try{
      for(const msg of report.messages){
        const response=await b.send(env.BALE_OWNER_ID,msg);
        if(!Number.isSafeInteger(response?.message_id))throw new Error('unconfirmed');
        receipt.acknowledged++;
        writeFileSync(file,JSON.stringify(receipt),{mode:0o600,flush:true});
      }
      receipt.status='confirmed';
      writeFileSync(file,JSON.stringify(receipt),{mode:0o600,flush:true});
      io.log('Separate leave report confirmed. Request count:',report.count);
    }catch{
      receipt.status='uncertain';
      writeFileSync(file,JSON.stringify(receipt),{mode:0o600,flush:true});
      io.error('Leave report partially delivered or unconfirmed; do not resend automatically.');return 2;
    }
  }catch{io.error('Unverified leave report; nothing sent.');return 1;}
  finally{writeLock?.release();}
  return 0;
}

export function main(){
  process.umask(0o077);
  return run();
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
