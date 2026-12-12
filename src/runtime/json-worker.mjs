import {spawn} from 'node:child_process';

const baseKeys=['PATH','HOME','LANG','LC_ALL','LC_CTYPE','XDG_DATA_HOME','XDG_CACHE_HOME','FONTCONFIG_FILE','FONTCONFIG_PATH'];
const browserKeys=['FINTO_UI_CONFIG','FINTO_UI_SESSION','PLAYWRIGHT_BROWSERS_PATH'];
export function workerEnv(env,{browser=false}={}) {
  const keys=browser?[...baseKeys,...browserKeys]:baseKeys;
  return Object.fromEntries(keys.filter(key=>typeof env[key]==='string').map(key=>[key,env[key]]));
}

export function runJsonWorker(command,file,input,{maxBytes,timeoutMs,env=process.env,browser=false}){
  const body=JSON.stringify(input);
  return new Promise((resolve,reject)=>{
    const child=spawn(command,[file],{stdio:['pipe','pipe','ignore'],env:workerEnv(env,{browser})});
    const chunks=[];
    let size=0;
    let settled=false;
    const finish=(error,value)=>{
      if(settled)return;
      settled=true;clearTimeout(timer);
      if(error)reject(new Error(error));else resolve(value);
    };
    const timer=setTimeout(()=>{finish('child-timeout');child.kill('SIGKILL');},timeoutMs);
    child.stdout.on('data',buf=>{
      if(settled)return;
      size+=buf.length;
      if(size>maxBytes){finish('child-size');child.kill('SIGKILL');}else chunks.push(buf);
    });
    child.stdin.on('error',()=>{});
    child.on('error',()=>finish('child-error'));
    child.on('close',code=>{if(!settled){if(code===0)finish(null,Buffer.concat(chunks));else finish('child-failed');}});
    child.stdin.end(body);
  });
}
