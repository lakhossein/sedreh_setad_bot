import { SnapshotStore,makeCache,stamp } from './cache.mjs';
import { Finto } from './clients.mjs';
process.umask(0o077);
let store;
try{
 if(!process.env.STATE_DIR)throw new Error('STATE_DIR');
 store=new SnapshotStore(process.env.STATE_DIR);
 const cache=makeCache(store,new Finto(process.env.FINTO_TOKEN));
 const cmd=process.argv[2]??'auto';
 const result=cmd==='status'?{status:'ok',value:{status:cache.status()}}:await cache.refresh({force:cmd==='force'});
 const raw=result.value?.status??{};
 const stamps=Object.fromEntries(Object.entries(raw).map(([k,v])=>[k,v?stamp(v):null]));
 console.log(JSON.stringify({status:result.status,hours:result.value?.hours,leave:result.value?.leave,outside:result.value?.outside,stamps}));
 if(result.status==='ok'&&(result.value?.hours==='stale'||result.value?.leave==='stale'))process.exitCode=2;
}catch{console.error('Snapshot refresh unavailable. Stored records preserved.');process.exitCode=1;}
finally{store?.close();}
