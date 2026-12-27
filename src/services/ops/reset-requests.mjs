import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {constants,openSync,closeSync,lstatSync,fstatSync,readSync,writeFileSync,
  mkdirSync,readdirSync,renameSync,unlinkSync,fsyncSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
import {privateState,lockState,maintenanceMarker,hasMaintenanceMarker} from '../../runtime/state-guard.mjs';

const idPattern=/^[1-9]\d{0,15}$/;
const backupPattern=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const hashPattern=/^[a-f0-9]{64}$/;
const maxItems=50_000,maxBackup=32*1024*1024;
const files={receipts:'snapshots.sqlite',exports:'original-exports/exports.sqlite'};
const rules={
  work_receipts:{
    cols:['id','kind','range_key','status','registered','touched'],
    blocked:['processing'],queued:['registered'],history:['finished','unconfirmed','interrupted'],
    values:row=>({id:row.id,kind:'reset',range_key:'',status:'reset',registered:0,touched:0}),
  },
  jobs:{
    cols:['id','from_date','to_date','created','status','roster','touched'],
    blocked:['claimed','prepared','sending'],queued:['queued'],history:['sent','uncertain','failed','interrupted'],
    values:row=>({id:row.id,from_date:'',to_date:'',created:0,status:'reset',roster:null,touched:0}),
  },
  catalog_jobs:{
    cols:['id','selection','created','status','person','touched'],
    blocked:['claimed','prepared','sending'],queued:['queued'],history:['sent','uncertain','failed','interrupted'],
    values:row=>({id:row.id,selection:'',created:0,status:'reset',person:null,touched:0}),
  },
};
const relayDone=['sent','uncertain','expired','withheld'];
const keys=['pending','claimed','closed'];
const encode=value=>JSON.stringify(value);
const digest=value=>createHash('sha256').update(typeof value==='string'?value:encode(value)).digest('hex');

function privateFile(path){
  const st=lstatSync(path);
  if(!st.isFile()||st.nlink!==1||(st.mode&0o077)!==0)throw new Error('unsafe-state-file');
  return st;
}
function readFile(path,max=64*1024){
  privateFile(path);
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const st=fstatSync(fd);
    if(!st.isFile()||st.nlink!==1||(st.mode&0o077)!==0||st.size>max)throw new Error('unsafe-state-file');
    const bytes=Buffer.alloc(st.size+1);
    let offset=0;
    while(offset<bytes.length){
      const n=readSync(fd,bytes,offset,bytes.length-offset,offset);
      if(!n)break;
      offset+=n;
    }
    if(offset!==st.size)throw new Error('state-file-changed');
    return bytes.toString('utf8',0,offset);
  }finally{closeSync(fd);}
}
function dirSync(folder){
  const fd=openSync(folder,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
  try{fsyncSync(fd);}finally{closeSync(fd);}
}
function writeExclusive(path,text){
  writeFileSync(path,text,{flag:'wx',mode:0o600,flush:true});
}
function replace(folder,file,text,staging){
  // Stage outside the spool so interrupted temp writes can never look like relay work.
  const temp=join(staging,'.reset-'+randomUUID());
  writeExclusive(temp,text);
  renameSync(temp,join(folder,file));
  dirSync(folder);
}
function optionalDir(path){
  try{return privateState(path);}catch(e){if(e.code==='ENOENT')return null;throw e;}
}
function checkpoint(folder){
  try{lstatSync(join(folder,'state.json.tmp'));throw new Error('listener-checkpoint-unsettled');}
  catch(e){if(e.code!=='ENOENT')throw e;}
  const raw=readFile(join(folder,'state.json'),512*1024), state=JSON.parse(raw);
  if(!Number.isSafeInteger(state?.offset)||state.offset<0||!Array.isArray(state?.attempts)||typeof state?.last!=='string')
    throw new Error('invalid-listener-checkpoint');
  return digest(raw); // Only compare; never replace or reveal the checkpoint/approval-attempt ledger.
}
function records(db,table){
  const rule=rules[table];
  const bytes=rule.cols.map(c=>'COALESCE(length(CAST('+c+' AS BLOB)),0)').join('+');
  const size=db.prepare('SELECT COALESCE(SUM('+bytes+'),0) AS n FROM '+table).get().n;
  if(size>maxBackup)throw new Error('backup-size-limit');
  const result=db.prepare('SELECT '+rule.cols.join(',')+' FROM '+table+' ORDER BY id LIMIT ?').all(maxItems+1);
  if(result.length>maxItems)throw new Error('too-many-records');
  return result.map(row=>{
    if(!idPattern.test(row.id)||![...rule.blocked,...rule.queued,...rule.history,'reset'].includes(row.status))
      throw new Error('unknown-request-status');
    return row;
  });
}
function relayRecords(folder,relayRequired,allowResetOverlap){
  const root=optionalDir(join(folder,'relay'));
  if(!root){if(relayRequired)throw new Error('missing-enabled-relay');return {present:false,pending:[],claimed:[],closed:[]};}
  const out={present:true}, seen=new Map();
  for(const kind of keys){
    const dir=privateState(join(root,kind));
    const names=readdirSync(dir).sort();
    if(names.length>maxItems)throw new Error('too-many-records');
    out[kind]=names.map(file=>{
      const id=file.slice(0,-5);
      if(!file.endsWith('.json')||!idPattern.test(id))throw new Error('invalid-or-incomplete-relay-state');
      const raw=readFile(join(dir,file),28_000), value=JSON.parse(raw);
      if(seen.has(id)&&!(allowResetOverlap&&seen.get(id)==='pending'&&kind==='closed'&&raw===relayTombstone(id)))
        throw new Error('invalid-or-incomplete-relay-state');
      seen.set(id,kind);
      if(value?.id!==id||(kind==='closed'&&![...relayDone,'sending','reset'].includes(value.status)))
        throw new Error('unknown-relay-status');
      return {id,raw,status:kind==='closed'?value.status:kind};
    });
  }
  return out;
}
function inspectSqliteReadPlan(folder){
  const optional=path=>{
    try{privateFile(path);return lstatSync(path,{bigint:true});}
    catch(e){if(e.code==='ENOENT')return null;throw e;}
  };
  // ctime is excluded: opening a WAL database read-only updates the -wal
  // file's ctime without changing content, which would fail every dry-run.
  const stamp=st=>st?[st.dev,st.ino,st.mtimeNs,st.size].join(':'):'';
  return Object.fromEntries(Object.entries(files).map(([key,name])=>{
    const file=join(folder,name);
    privateFile(file);
    const journal=optional(file+'-journal'), wal=optional(file+'-wal');
    if(journal?.size>0n)throw new Error('sqlite-journal-needs-checkpoint');
    const immutable=!(wal?.size>0n);
    if(!immutable&&!optional(file+'-shm'))throw new Error('sqlite-journal-needs-checkpoint');
    return [key,{immutable,stamp:stamp(lstatSync(file,{bigint:true}))+'|'+stamp(wal)+'|'+stamp(journal)}];
  }));
}
function openStores(folder,readOnly,plan){
  privateState(join(folder,'original-exports'));
  const entries=Object.entries(files), db={};
  try{
    for(const [key,file] of entries){
      const path=join(folder,file);privateFile(path);
      const filename=plan?.[key].immutable?pathToFileURL(path).href+'?immutable=1':path;
      const connection=new DatabaseSync(filename,{readOnly});
      db[key]=connection;
      connection.exec('PRAGMA busy_timeout=100;');
    }
    return db;
  }catch(e){for(const d of Object.values(db))d.close();throw e;}
}
function collect(folder,{now,relayRequired,allowResetOverlap=false,dry=false}){
  // SQLite's ordinary read-only WAL mode can create -shm/-wal. Immutable mode avoids
  // both writes and copies when no frames exist. Otherwise use the already present
  // shared-memory index and read-only connections, never ignore committed frames.
  const plan=dry?inspectSqliteReadPlan(folder):null;
  const before=checkpoint(folder), stores=openStores(folder,true,plan);
  let cut;
  try{
    cut={
      schema:1,checkpoint:before,
      work_receipts:records(stores.receipts,'work_receipts'),
      jobs:records(stores.exports,'jobs'),catalog_jobs:records(stores.exports,'catalog_jobs'),
      relay:relayRecords(folder,relayRequired,allowResetOverlap),
      activeLeases:stores.receipts.prepare('SELECT COUNT(*) AS count FROM leases WHERE until>=?').get(now()).count,
    };
  }finally{for(const db of Object.values(stores))db.close();}
  if(checkpoint(folder)!==before)throw new Error('listener-checkpoint-changed');
  if(dry&&encode(inspectSqliteReadPlan(folder))!==encode(plan))throw new Error('request-plan-changed');
  if(Buffer.byteLength(encode(cut))>maxBackup)throw new Error('backup-size-limit');
  return cut;
}
function summary(cut){
  const groups={};
  for(const [table,rule] of Object.entries(rules)){
    const rows=cut[table];
    groups[table]={history:rows.filter(r=>rule.history.includes(r.status)).length,
      queued:rows.filter(r=>rule.queued.includes(r.status)).length,
      executing:rows.filter(r=>rule.blocked.includes(r.status)).length,
      tombstones:rows.filter(r=>r.status==='reset').length};
  }
  groups.dot={history:cut.relay.closed.filter(r=>relayDone.includes(r.status)).length,
    queued:cut.relay.pending.length,executing:cut.relay.claimed.length+cut.relay.closed.filter(r=>r.status==='sending').length,
    tombstones:cut.relay.closed.filter(r=>r.status==='reset').length,configuredDirectory:cut.relay.present};
  const total=field=>Object.values(groups).reduce((sum,group)=>sum+group[field],0);
  return {groups,history:total('history'),queued:total('queued'),executing:total('executing'),activeLeases:cut.activeLeases};
}
function restorePayload(table,row,restore){
  const rule=rules[table];
  return restore&&rule.history.includes(row.status)?row:rule.values(row);
}
function verifyCompatible(old,current,{restore}){
  if(old.schema!==1||old.checkpoint!==current.checkpoint)throw new Error('listener-checkpoint-changed');
  if(old.relay.present!==current.relay.present)throw new Error('relay-changed');
  const info=summary(current);
  if(info.executing||info.activeLeases)throw new Error('active-workers-cannot-reset');
  for(const [table,rule] of Object.entries(rules)){
    const rows=new Map(current[table].map(r=>[r.id,r]));
    if(rows.size!==old[table].length)throw new Error('request-set-changed');
    for(const original of old[table]){
      const found=rows.get(original.id), body=encode(found);
      if(body!==encode(original)&&body!==encode(rule.values(original))&&body!==encode(restorePayload(table,original,restore)))
        throw new Error('request-set-changed');
    }
  }
  const currentRelay=new Map(keys.flatMap(kind=>current.relay[kind].map(row=>[row.id,row])));
  const expected=keys.flatMap(kind=>old.relay[kind]);
  // Active requests are not restored. Files can be original or already converted to a replay tombstone.
  if(currentRelay.size!==expected.length)throw new Error('relay-changed');
  for(const entry of expected){
    const actual=currentRelay.get(entry.id);
    if(actual?.raw!==entry.raw&&actual?.raw!==relayTombstone(entry.id))
      throw new Error('relay-changed');
  }
}
function replaceRows(folder,old,{restore}){
  const stores=openStores(folder,false);
  try {
    for(const db of Object.values(stores))db.exec('BEGIN IMMEDIATE;');
    for(const [table,rule] of Object.entries(rules)){
      const db=table==='work_receipts'?stores.receipts:stores.exports;
      const update=db.prepare('UPDATE '+table+' SET '+rule.cols.slice(1).map(c=>c+'=?').join(',')+' WHERE id=?');
      for(const row of old[table]){
        if(row.status==='reset')continue;
        const values=restorePayload(table,row,restore);
        if(update.run(...rule.cols.slice(1).map(c=>values[c]),row.id).changes!==1)throw new Error('request-set-changed');
      }
    }
    for(const db of Object.values(stores))db.exec('COMMIT;');
  }catch(e){
    for(const db of Object.values(stores))try{db.exec('ROLLBACK;');}catch{}
    throw e;
  }finally{for(const db of Object.values(stores))db.close();}
}
const relayTombstone=id=>encode({id,status:'reset',when:0});
function replaceRelay(folder,original,{restore}){
  if(!original.present)return;
  const root=join(folder,'relay'), closed=join(root,'closed'), pending=join(root,'pending');
  for(const row of [...original.pending,...original.closed]){
    if(row.status==='reset')continue;
    const file=row.id+'.json';
    replace(closed,file,restore&&relayDone.includes(row.status)?row.raw:relayTombstone(row.id),folder);
    if(row.status==='pending')try{unlinkSync(join(pending,file));dirSync(pending);}
    catch(e){if(e.code!=='ENOENT')throw e;}
  }
}
function backupDir(folder,{create=false}={}){
  const root=join(folder,'request-reset-backups');
  if(create)mkdirSync(root,{mode:0o700,recursive:true});
  return privateState(root);
}
function readBackup(folder,id){
  if(!backupPattern.test(id??''))throw new Error('backup-id-required');
  const d=privateState(join(backupDir(folder),id));
  const content=readFile(join(d,'requests.json'),maxBackup);
  const backup=JSON.parse(content), old=backup.cut;
  if(backup.id!==id||!hashPattern.test(backup.plan??'')||digest(old)!==backup.plan)
    throw new Error('invalid-private-backup');
  return backup;
}

export function resetRequests({state,mode='plan',plan,id,writersStopped=false,relayRequired=false,now=Date.now}={}){
  const folder=privateState(state);
  if(mode==='plan'){
    if(hasMaintenanceMarker(folder))throw new Error('previous-reset-needs-recovery');
    const cut=collect(folder,{now,relayRequired,dry:true}), totals=summary(cut);
    return {mode,dryRun:true,plan:digest(cut),ready:!(totals.executing||totals.activeLeases),...totals};
  }
  if(!['apply','restore-history'].includes(mode)||!writersStopped)throw new Error('stopped-writers-must-be-confirmed');
  const lock=lockState(folder,{exclusive:true});
  try{
    const marker=join(folder,maintenanceMarker);
    const marked=hasMaintenanceMarker(folder)?JSON.parse(readFile(marker,1024)):null;
    if(mode==='apply'&&marked)throw new Error('previous-reset-needs-recovery');
    let backup;
    const current=collect(folder,{now,relayRequired,allowResetOverlap:mode==='restore-history'&&!!marked});
    if(mode==='apply'){
      const info=summary(current);
      if(info.executing||info.activeLeases)throw new Error('active-workers-cannot-reset');
      if(!hashPattern.test(plan??'')||digest(current)!==plan)throw new Error('request-plan-changed');
      if(!info.history&&!info.queued)return {mode,history:0,queued:0,executing:0,activeLeases:0,changed:false};
      id=randomUUID();
      const dir=join(backupDir(folder,{create:true}),id);
      mkdirSync(dir,{mode:0o700});
      backup={id,plan,cut:current};
      const payload=encode(backup);
      if(Buffer.byteLength(payload)>maxBackup)throw new Error('backup-size-limit');
      writeExclusive(join(dir,'requests.json'),payload);dirSync(dir);dirSync(backupDir(folder));
    }else{
      if(marked&&marked.id!==id)throw new Error('backup-does-not-match-cutover');
      backup=readBackup(folder,id);
      verifyCompatible(backup.cut,current,{restore:true});
    }
    if(!marked){writeExclusive(marker,encode({id}));dirSync(folder);}
    replaceRows(folder,backup.cut,{restore:mode==='restore-history'});
    replaceRelay(folder,backup.cut.relay,{restore:mode==='restore-history'});
    const end=collect(folder,{now,relayRequired}), after=summary(end);
    if(after.executing||after.queued||after.activeLeases||(mode==='apply'&&after.history)||
       end.checkpoint!==backup.cut.checkpoint)throw new Error('reset-not-verified');
    unlinkSync(marker);dirSync(folder);
    return {mode,id,history:after.history,queued:after.queued,executing:after.executing,activeLeases:after.activeLeases,
      tombstones:Object.values(after.groups).reduce((count,r)=>count+r.tombstones,0),changed:true};
  }finally{lock.release();}
}

const publicErrors=new Set(['state-directory-required','state-directory-not-private','state-lock-busy',
  'state-lock-unavailable','previous-reset-needs-recovery','stopped-writers-must-be-confirmed','request-plan-changed',
  'active-workers-cannot-reset','backup-id-required','backup-does-not-match-cutover','reset-not-verified',
  'sqlite-journal-needs-checkpoint']);
export function runReset({env=process.env,args=process.argv.slice(2),io=console}={}){
  try{
    let mode='plan',plan,id,writersStopped=false;
    if(args.length===0||args.join(' ')==='--dry-run'){}
    else if(args.length===3&&args[2]==='--writers-stopped'){
      writersStopped=true;
      if(args[0]==='--apply'){mode='apply';plan=args[1];}
      else if(args[0]==='--restore-history'){mode='restore-history';id=args[1];}
      else throw new Error('invalid-options');
    }else throw new Error('invalid-options');
    const outcome=resetRequests({state:env.STATE_DIR,mode,plan,id,writersStopped,relayRequired:env.MUSE_BRIDGE==='queue'||env.DOT_BRIDGE==='queue'});
    io.log(JSON.stringify(outcome));
    return outcome.ready===false?2:0;
  }catch(e){
    io.error(publicErrors.has(e.message)?e.message:'request-reset-blocked; check private state and pending cutover');
    return 1;
  }
}
if(isEntryPoint(import.meta.url))process.exitCode=runReset();
