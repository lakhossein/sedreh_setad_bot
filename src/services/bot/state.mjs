import {resolve} from 'node:path';
import {mkdirSync,writeFileSync,renameSync,readFileSync,chmodSync} from 'node:fs';

export function openBotState(folder) {
  mkdirSync(folder,{recursive:true,mode:0o700});chmodSync(folder,0o700);
  const file=resolve(folder,'state.json');
  let state;
  try{state=JSON.parse(readFileSync(file,'utf8'));}
  catch(e){if(e.code!=='ENOENT')throw e;state={offset:0,last:'',attempts:[]};}
  if(!Number.isSafeInteger(state.offset)||state.offset<0||!Array.isArray(state.attempts)||typeof state.last!=='string')
    throw new Error('state');
  let faulty=false;
  function save(){
    try{
      writeFileSync(file+'.tmp',JSON.stringify(state),{mode:0o600,flush:true});
      renameSync(file+'.tmp',file);
    }catch(e){faulty=true;throw e;}
  }
  return Object.freeze({
    get faulty(){return faulty;},get offset(){return state.offset;},get slot(){return state.last;},
    rememberUpdate(id){state.offset=id+1;save();},
    rememberSlot(slot){state.last=slot;save();},
    attempted:id=>state.attempts.includes(id),
    remember(id){state.attempts.push(id);save();},
  });
}
