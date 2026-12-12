import { readFileSync } from 'node:fs';
import { Relay } from './bridge.mjs';
import { Bale } from './clients.mjs';
process.umask(0o077);
try{
  if(!process.env.STATE_DIR||process.env.DOT_BRIDGE!=='queue') throw new Error('bridge-off');
  const queue=new Relay(process.env.STATE_DIR,process.env.BALE_OWNER_ID);
  const [cmd,id]=process.argv.slice(2);
  if(cmd==='claim'){
    const message=queue.claim();
    if(message)try{await new Bale(process.env.BALE_TOKEN).send(process.env.BALE_OWNER_ID,'درخواست '+message.id+' از صف برداشته شد و در حال بررسی است.');}catch{}
    console.log(JSON.stringify(message));
  }else if(cmd==='reply'){
    const result=await queue.reply(id,readFileSync(0,'utf-8'),new Bale(process.env.BALE_TOKEN));
    console.log(result);
    if(result!=='sent')process.exitCode=2;
  }else if(cmd==='withhold'){
    queue.readClaim(id);
    queue.close(id,'withheld');
    console.log('withheld');
  }else throw new Error('bad-command');
}catch{console.error('Bridge operation failed. Check mode, state permissions and job status.');process.exitCode=1;}
