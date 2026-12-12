import {constants,mkdirSync,lstatSync,fstatSync,openSync,closeSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';

export const maintenanceMarker='.request-reset-in-progress';

export function privateState(path,{create=false}={}) {
  if(typeof path!=='string'||!path.trim())throw new Error('state-directory-required');
  const folder=resolve(path);
  if(create)mkdirSync(folder,{recursive:true,mode:0o700});
  const info=lstatSync(folder);
  if(!info.isDirectory()||(info.mode&0o077)!==0)throw new Error('state-directory-not-private');
  return folder;
}

export function hasMaintenanceMarker(folder){
  try{lstatSync(join(folder,maintenanceMarker));return true;}
  catch(error){if(error.code==='ENOENT')return false;throw error;}
}

// util-linux locks the inherited *open file description*, so this process keeps the
// lock by retaining the descriptor after flock exits. All 0.0.12 writers take shared.
export function lockState(path,{exclusive=false,create=false,watchdog=false}={}){
  const folder=privateState(path,{create});
  const file=join(folder,watchdog?'.state-watchdog.lock':'.state-process.lock');
  const fd=openSync(file,constants.O_CREAT|constants.O_NOFOLLOW|constants.O_RDWR,0o600);
  try{
    const stat=fstatSync(fd);
    if(!stat.isFile()||stat.nlink!==1||(stat.mode&0o077)!==0)throw new Error('unsafe-state-lock');
    const result=spawnSync('/usr/bin/flock',[exclusive?'--exclusive':'--shared','--nonblock','--conflict-exit-code','75','3'],
      {stdio:['ignore','ignore','ignore',fd],timeout:3000});
    if(result.status===75)throw new Error('state-lock-busy');
    if(result.status!==0)throw new Error('state-lock-unavailable');
    if(!exclusive&&!watchdog&&hasMaintenanceMarker(folder))throw new Error('state-maintenance-pending');
  }catch(e){closeSync(fd);throw e;}
  let closed=false;
  return {folder,release(){if(!closed){closed=true;closeSync(fd);}}};
}
