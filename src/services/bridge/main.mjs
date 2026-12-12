import {readFileSync} from 'node:fs';
import {Relay} from '../../adapters/dot/relay.mjs';
import {Bale} from '../../adapters/bale/client.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
import {lockState} from '../../runtime/state-guard.mjs';

export async function run({env=process.env,args=process.argv.slice(2),io=console,
  read=()=>readFileSync(0,'utf8'),baleFor=token=>new Bale(token)}={}) {
  let writeLock;
  try{
    if(!env.STATE_DIR||env.DOT_BRIDGE!=='queue')throw new Error('bridge-off');
    writeLock=lockState(env.STATE_DIR,{create:true});
    const queue=new Relay(env.STATE_DIR,env.BALE_OWNER_ID);
    const [cmd,id]=args;
    if(cmd==='claim'){
      const message=queue.claim();
      if(message)try{await baleFor(env.BALE_TOKEN).send(env.BALE_OWNER_ID,'درخواست '+message.id+' از صف برداشته شد و در حال بررسی است.');}catch{}
      io.log(JSON.stringify(message));
    }else if(cmd==='reply'){
      const result=await queue.reply(id,read(),baleFor(env.BALE_TOKEN));
      io.log(result);
      if(result!=='sent')return 2;
    }else if(cmd==='withhold'){
      queue.readClaim(id);
      queue.close(id,'withheld');
      io.log('withheld');
    }else throw new Error('bad-command');
  }catch{io.error('Bridge operation failed. Check mode, state permissions and job status.');return 1;}
  finally{writeLock?.release();}
  return 0;
}

export function main(){
  process.umask(0o077);
  return run();
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
