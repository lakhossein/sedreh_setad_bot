import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync,readdirSync,readFileSync,writeFileSync,statSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {SnapshotStore} from '../src/adapters/storage/snapshots.mjs';
import {OriginalExports} from '../src/adapters/finto/original-exports.mjs';
import {Relay} from '../src/adapters/relay/relay.mjs';
import {resetRequests} from '../src/services/ops/reset-requests.mjs';
import {inspectHealth,runWatchdog} from '../src/services/ops/watchdog.mjs';
import {createHeartbeat,HEARTBEAT_FILE,processIdentity} from '../src/runtime/health-heartbeat.mjs';
import {lockState,maintenanceMarker} from '../src/runtime/state-guard.mjs';
import {repoRoot} from '../src/runtime/locations.mjs';

const range={from:'1405/09/01',to:'1405/09/15'};
const selection={kind:'vacation-report',month:{year:1405,month:9}};
const clock=()=>2_000;
const fixedBoot='12345678-1234-1234-1234-123456789abc';
const files='request-reset-backups';
function tmp(t){
  const dir=mkdtempSync(join(tmpdir(),'finto-private-ops-fixture-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  return dir;
}
function fixture(t){
  const dir=tmp(t);
  const store=new SnapshotStore(dir,{now:clock}), exports=new OriginalExports(dir,{now:clock}), relay=new Relay(dir,'99',clock);
  t.after(()=>{store.close();exports.close();});
  const stateText=JSON.stringify({offset:10000,last:'1405/09/21:12',attempts:['approval-fixture-keep']});
  writeFileSync(join(dir,'state.json'),stateText,{mode:0o600});
  store.markBottom('99');
  store.put('approval','recent',null,{text:'محفوظ'});
  store.put('leave','browser',null,{count:0,items:[]});
  store.touch(range);
  store.register(11,'visual');store.transition(11,'finished');
  store.register(12,'zip',range);
  exports.request(21,range);exports.db.prepare("UPDATE jobs SET status='sent',roster=? WHERE id='21'").run('private fixture roster');
  exports.request(22,range);
  exports.requestReport(23,selection);
  exports.requestReport(24,selection);exports.db.prepare("UPDATE catalog_jobs SET status='uncertain' WHERE id='24'").run();
  const load='private-original-file-fixture';
  const hash='b'.repeat(64), file=join(dir,'original-exports',hash+'.zip');
  writeFileSync(file,load,{mode:0o600});
  exports.db.prepare('INSERT INTO files VALUES (?,?,?,?,?,?)').run(range.from+':'+range.to,clock(),hash+'.zip',hash,load.length,1);
  relay.enqueue(31,'private old Dot prompt');relay.claim();relay.close(31,'withheld');
  relay.enqueue(32,'private pending Dot prompt');
  writeFileSync(join(dir,'approval-latest.json'),'fixture old private report',{mode:0o600});
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  const run=(parameters={})=>resetRequests({state:dir,now:clock,relayRequired:true,...parameters});
  return {dir,store,exports,relay,stateText,load,file,run};
}

test('dry-run is counts-only, requires an unchanged plan and refuses an unstopped writer',t=>{
  const {run,dir,exports}=fixture(t);
  const original=run();
  assert.equal(original.dryRun,true);
  assert.equal(original.ready,true);
  assert.deepEqual([original.history,original.queued,original.executing],[4,4,0]);
  assert.equal(existsSync(join(dir,files)),false);
  assert.doesNotMatch(JSON.stringify(original),/fixture|prompt|"99"|roster/);
  assert.throws(()=>run({mode:'apply',plan:original.plan}),/stopped-writers/);
  const held=lockState(dir);
  try{assert.throws(()=>run({mode:'apply',plan:original.plan,writersStopped:true}),/state-lock-busy/);}
  finally{held.release();}
  exports.request(25,range);
  assert.throws(()=>run({mode:'apply',plan:original.plan,writersStopped:true}),/request-plan-changed/);
  assert.equal(existsSync(join(dir,files)),false);
});

test('quiesced reset removes payloads and queues, keeps all original reports, and cannot replay IDs',t=>{
  const {run,dir,store,exports,relay,stateText,load,file}=fixture(t);
  const original=run();
  const done=run({mode:'apply',plan:original.plan,writersStopped:true});
  assert.deepEqual([done.history,done.queued,done.executing,done.activeLeases,done.tombstones],[0,0,0,0,8]);
  assert.equal((exports.db.prepare("SELECT roster FROM jobs WHERE id='21'").get()).roster,null);
  assert.equal(exports.request(21,range),'duplicate');
  assert.equal(exports.requestReport(24,selection),'duplicate');
  assert.equal(store.register(12,'zip',range),false);
  assert.equal(relay.enqueue(32,'new wording same id'),'duplicate');
  assert.equal(exports.claim(),null);assert.equal(relay.claim(),null);
  assert.equal(store.bottomReady('99'),true);
  assert.equal(store.read('approval','recent').data.text,'محفوظ');
  assert.equal(store.read('leave','browser').data.count,0);
  assert.deepEqual(store.watched().map(x=>({...x})),[range]);
  assert.equal(readFileSync(join(dir,'state.json'),'utf8'),stateText);
  assert.equal(readFileSync(join(dir,'approval-latest.json'),'utf8'),'fixture old private report');
  assert.equal(readFileSync(file,'utf8'),load);
  assert.equal(exports.db.prepare('SELECT COUNT(*) AS n FROM files').get().n,1);
  assert.equal(existsSync(join(dir,maintenanceMarker)),false);
  const folder=join(dir,files,done.id), backup=join(folder,'requests.json');
  assert.equal(statSync(folder).mode&0o777,0o700);
  assert.equal(statSync(backup).mode&0o777,0o600);
  assert.match(readFileSync(backup,'utf8'),/private pending Dot prompt/);
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  assert.equal(run({mode:'apply',plan:run().plan,writersStopped:true}).changed,false);
  const reversed=run({mode:'restore-history',id:done.id,writersStopped:true});
  assert.deepEqual([reversed.history,reversed.queued,reversed.executing],[4,0,0]);
  assert.equal(exports.db.prepare("SELECT roster FROM jobs WHERE id='21'").get().roster,'private fixture roster');
  assert.equal(exports.claim(),null);assert.equal(relay.claim(),null);
  assert.equal(relay.enqueue(32,'same id'),'duplicate');
});

test('all three traffic classes and fresh snapshot leases block a reset before backup',t=>{
  const {run,dir,store,exports,relay}=fixture(t);
  store.transition(12,'processing');
  exports.db.prepare("UPDATE catalog_jobs SET status='sending' WHERE id='23'").run();
  assert.equal(relay.claim().id,'32');
  store.db.prepare('INSERT INTO leases VALUES (?,?,?)').run('refresh','fixture',clock()+4000);
  store.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  const state=run();
  assert.equal(state.groups.work_receipts.executing,1);
  assert.equal(state.groups.catalog_jobs.executing,1);
  assert.equal(state.groups.dot.executing,1);
  assert.equal(state.activeLeases,1);
  assert.equal(state.ready,false);
  assert.throws(()=>run({mode:'apply',plan:state.plan,writersStopped:true}),/active-workers/);
  assert.equal(existsSync(join(dir,files)),false);
});

test('an interrupted move has a persistent fence; historic recovery never requeues its pending source',t=>{
  const {dir,run,relay}=fixture(t);
  const original=run();
  const id='72d50b32-1234-4234-837e-c32c62ae55ba', root=join(dir,files,id);
  const originalDb=run({mode:'apply',plan:original.plan,writersStopped:true});
  const prior=JSON.parse(readFileSync(join(dir,files,originalDb.id,'requests.json'),'utf8'));
  // Simulate a crash just after writing relay/closed/32.json with pending not pruned.
  mkdirSync(root,{mode:0o700});
  writeFileSync(join(root,'requests.json'),JSON.stringify({...prior,id}),{mode:0o600});
  writeFileSync(join(dir,'relay','pending','32.json'),prior.cut.relay.pending[0].raw,{mode:0o600});
  writeFileSync(join(dir,maintenanceMarker),JSON.stringify({id}),{mode:0o600});
  assert.throws(()=>lockState(dir),/state-maintenance-pending/);
  assert.throws(()=>run(),/previous-reset-needs-recovery/);
  const restored=run({mode:'restore-history',id,writersStopped:true});
  assert.equal(restored.queued,0);assert.equal(relay.claim(),null);
  assert.equal(existsSync(join(dir,maintenanceMarker)),false);
});

test('watchdog distinguishes healthy live polling, suspension/staleness, PID reuse and intentional maintenance',async t=>{
  const dir=tmp(t), pid=123, identity=()=>({boot:fixedBoot,startTicks:'42'});
  let now=200_000;
  const opts={now:()=>now,identity};
  const writer=createHeartbeat(dir,{pid,clock:()=>now,identity});
  assert.equal(inspectHealth(dir,opts).state,'missing');
  writer.mark('starting');await writer.settled();
  assert.equal(inspectHealth(dir,opts).state,'starting');
  writer.mark('polling');await writer.settled();
  assert.deepEqual(inspectHealth(dir,opts),{state:'healthy',observed:true,sincePollMs:0,deliveryVerified:false});
  assert.equal(statSync(join(dir,HEARTBEAT_FILE)).mode&0o777,0o600);
  now+=121_000;
  assert.equal(inspectHealth(dir,opts).state,'stale');
  assert.equal(inspectHealth(dir,{...opts,identity:()=>({boot:fixedBoot,startTicks:'43'})}).state,'inactive');
  writeFileSync(join(dir,maintenanceMarker),'{}',{mode:0o600});
  assert.equal(inspectHealth(dir,opts).state,'maintenance');
  assert.ok(processIdentity(process.pid)?.boot);
});

test('actual CLI defaults never create a reset backup or restart a listener',t=>{
  const {dir}=fixture(t), env={PATH:process.env.PATH,STATE_DIR:dir,DOT_BRIDGE:'queue'};
  const run=(args)=>spawnSync(process.execPath,args,{cwd:repoRoot,env,encoding:'utf8',timeout:3000});
  const a=run(['reset-requests.mjs']);
  assert.equal(a.status,0,a.stderr);
  assert.equal(JSON.parse(a.stdout).dryRun,true);
  assert.equal(existsSync(join(dir,files)),false);
  const b=run(['watchdog.mjs']);
  assert.equal(b.status,1,b.stderr);
  assert.equal(JSON.parse(b.stdout).state,'missing');
});

test('dry-run does not create SQLite sidecars or ignore unapplied WAL frames',t=>{
  const dir=tmp(t);
  const store=new SnapshotStore(dir,{now:clock});new OriginalExports(dir,{now:clock}).close();
  writeFileSync(join(dir,'state.json'),'\u007b"offset":0,"last":"","attempts":[]}',{mode:0o600});
  try{
    store.register(55,'visual');
    const before=readdirSync(dir).sort();
    const wal=join(dir,'snapshots.sqlite-wal'), bytes=readFileSync(wal);
    assert.ok(bytes.length>0);
    assert.equal(resetRequests({state:dir,now:clock}).queued,1);
    assert.deepEqual(readdirSync(dir).sort(),before);
    assert.deepEqual(readFileSync(wal),bytes);
  }finally{store.close();}
  const before=readdirSync(dir).sort();
  assert.equal(resetRequests({state:dir,now:clock}).queued,1);
  assert.deepEqual(readdirSync(dir).sort(),before);
});

test('same-host loop checks every five minutes, suppresses repeated status and does not occupy writer fence',async t=>{
  const dir=tmp(t), controller=new AbortController(), sampled=['healthy','healthy','stale'], statuses=[], waits=[];
  const status=await runWatchdog({env:{STATE_DIR:dir},args:['--loop'],signal:controller.signal,
    io:{log:line=>statuses.push(JSON.parse(line).state),error:assert.fail},check:()=>{
      const state=lockState(dir,{exclusive:true});state.release();
      return {state:sampled.shift(),deliveryVerified:false};
    },wait:async ms=>{
      waits.push(ms);
      if(!sampled.length)controller.abort();
    },
  });
  assert.equal(status,0);
  assert.deepEqual(waits,[300_000,300_000,300_000]);
  assert.deepEqual(statuses,['healthy','stale']);
});
