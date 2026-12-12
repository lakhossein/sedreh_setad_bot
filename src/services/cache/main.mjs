import {SnapshotStore,makeCache} from '../../adapters/storage/snapshots.mjs';
import {PersonnelRoster} from '../../adapters/storage/personnel-roster.mjs';
import {stamp} from '../../domain/report-range.mjs';
import {Finto} from '../../adapters/finto/client.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
import {lockState} from '../../runtime/state-guard.mjs';

export async function run({env=process.env,args=process.argv.slice(2),io=console,fintoFor=token=>new Finto(token)}={}) {
  let store, roster, writeLock;
  try{
    if(!env.STATE_DIR)throw new Error('STATE_DIR');
    const cmd=args[0]??'auto';
    if(!['status','auto','force'].includes(cmd))throw new Error('bad-command');
    writeLock=lockState(env.STATE_DIR,{create:true});
    store=new SnapshotStore(env.STATE_DIR);
    // Status does not read Finto; allow it even when the host has a rotated/missing token.
    roster=new PersonnelRoster(env.STATE_DIR,{busyMs:4000});
    const cache=makeCache(store,cmd==='status'?null:fintoFor(env.FINTO_TOKEN),{roster});
    const result=cmd==='status'?{status:'ok',value:{status:cache.status()}}:await cache.refresh({force:cmd==='force'});
    const raw=result.value?.status??{};
    const stamps=Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,v?stamp(v):null]));
    io.log(JSON.stringify({status:result.status,hours:result.value?.hours,leave:result.value?.leave,roster:result.value?.roster,outside:result.value?.outside,stamps}));
    if(result.status==='ok'&&(result.value?.hours==='stale'||result.value?.leave==='stale'||result.value?.roster==='stale'))return 2;
  }catch{io.error('Snapshot refresh unavailable. Stored records preserved.');return 1;}
  finally { try { roster?.close(); } finally {
    try { store?.close(); } finally { writeLock?.release(); }
  } }
  return 0;
}

export function main(){
  process.umask(0o077);
  return run();
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
