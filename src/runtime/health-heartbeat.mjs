import {constants,readFileSync} from 'node:fs';
import {open,rename,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
const age=30_000;
export const HEARTBEAT_FILE='listener-health.json';
const bootPattern=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

export function processIdentity(pid,{read=readFileSync}={}){
  if(!Number.isSafeInteger(pid)||pid<1)return null;
  const boot=read('/proc/sys/kernel/random/boot_id','utf8').trim();
  if(!bootPattern.test(boot))throw new Error('invalid-host-identity');
  let processStat;
  try{processStat=read('/proc/'+pid+'/stat','utf8');}catch(e){if(e.code==='ENOENT'||e.code==='ESRCH')return null;throw e;}
  const start=processStat.indexOf('('), end=processStat.lastIndexOf(')');
  if(start<0||end<=start)return null;
  const parts=processStat.slice(end+2).trim().split(/\s+/), state=parts[0], startTicks=parts[19];
  if(['Z','X','x'].includes(state)||!/^\d+$/.test(startTicks??''))return null;
  return {boot,startTicks};
}

export function createHeartbeat(folder,{pid=process.pid,clock=Date.now,identity=processIdentity}={}){
  let host;
  try{host=identity(pid);}catch{return null;}
  if(!host)return null;
  const file=join(folder,HEARTBEAT_FILE), temp=file+'.'+pid+'.'+randomUUID()+'.tmp';
  let last=0, mode, chain=Promise.resolve();
  return {
    mark(state){
      const observed=clock();
      if(!Number.isSafeInteger(observed)||!['starting','polling'].includes(state)||
         (mode===state&&observed-last<age))return;
      last=observed;mode=state;
      const data=JSON.stringify({schema:1,pid,...host,state,observed});
      chain=chain.then(async()=>{
        const fd=await open(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
        try{await fd.writeFile(data,'utf8');}
        finally{await fd.close();}
        await rename(temp,file);
      }).catch(()=>unlink(temp).catch(()=>{}));
    },
    settled:()=>chain,
  };
}
