import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {performance} from 'node:perf_hooks';
import {DatabaseSync} from 'node:sqlite';
import {runBot,FOREGROUND_SQLITE_WAIT_MS} from '../src/services/bot/main.mjs';
import {dispatchBatch} from '../src/services/bot/poll.mjs';
import {run as runLeave} from '../src/services/leave/main.mjs';
import {run as runNetworkProbe} from '../src/quality/bale-probe.mjs';
import {workerEnv} from '../src/runtime/json-worker.mjs';
import {repoRoot} from '../src/runtime/locations.mjs';

function folder(t){
  const p=mkdtempSync(join(tmpdir(),'sedreh-services-test-'));
  t.after(()=>rmSync(p,{recursive:true,force:true}));
  return p;
}

const quiet={log(){},error(){}};
const envFor=folder=>({STATE_DIR:folder,BALE_OWNER_ID:'99',DOT_BRIDGE:'queue'});

test('existing CLI shims and canonical services run independently against private temporary state',t=>{
  const state=folder(t), env={PATH:process.env.PATH,...envFor(state)};
  const shell=(argv,input)=>spawnSync(process.execPath,argv,{cwd:repoRoot,env,input,encoding:'utf8',timeout:3000});
  for(const [shim,service,args,out,status,input] of [
    ['bridge-cli.mjs','src/services/bridge/main.mjs',['claim'],'null',0],
    ['cache-cli.mjs','src/services/cache/main.mjs',['status'],{status:'ok',stamps:{hours:null,leave:null,approval:null,roster:null}},0],
    ['original-export-cli.mjs','src/services/exports/main.mjs',['claim'],'null',0],
    ['leave-cli.mjs','src/services/leave/main.mjs',['1405-09-21-12'],'',1,'{"complete":false}'],
    ['bot.mjs','src/services/bot/main.mjs',[],'',1],
  ]){
    for(const command of [shim,service]){
      const result=shell([command,...args],input);
      assert.equal(result.status,status,command+' '+result.stderr);
      const actual=result.stdout.trim();
      if(typeof out==='object')assert.deepEqual(JSON.parse(actual),out);
      else assert.equal(actual,out);
    }
  }
});

test('bot composition dispatches and checkpoints before a reply, and external schedulers do not start duplicate work',async t=>{
  const state=folder(t), sent=[], calls=[];
  const service=new Proxy({}, {get(){assert.fail('External workers suppressed; no Finto call on a menu path');}});
  const link={fetch(){assert.fail('Mocked Bale has no transport');},prewarm(){calls.push('prewarm');},close(){calls.push('close');}};
  const env={...envFor(state),FINTO_CACHE_MODE:'external',FINTO_SCAN_MODE:'external'};
  await runBot({env,linkFor:()=>link,log:quiet,clients:()=>({finto:service,bale:{
    me:async()=>({is_bot:true}),webhook:async()=>({}),
    send:async (...args)=>{
      assert.equal(JSON.parse(readFileSync(join(state,'state.json'),'utf8')).offset,101);
      sent.push(args);return {message_id:1};
    },
  }}),poll:async runtime=>{
    runtime.tick(new Date('2026-12-12T08:30:00Z')); // 12:00 Tehran
    const m={text:'/start',from:{id:99},chat:{id:99,type:'private'}};
    await dispatchBatch([{update_id:100,message:m},{update_id:100,message:m}],runtime);
  }});
  assert.deepEqual(calls,['prewarm','close']);
  assert.equal(sent.length,2);
  assert.match(sent[1][1],/بازوی ستاد سدره/);
  assert.equal(JSON.parse(readFileSync(join(state,'state.json'),'utf8')).last,'');
});

test('locked SQLite queue fails closed on the bot’s short foreground budget; no export or repeat',async t=>{
  const state=folder(t), sent=[];
  const env={...envFor(state),FINTO_CACHE_MODE:'external',FINTO_SCAN_MODE:'external'};
  const link={prewarm(){},close(){}};
  const noDownload=()=>assert.fail('A locked queue may not start export work');
  await runBot({env,linkFor:()=>link,log:quiet,runWorker:noDownload,clients:()=>({finto:null,bale:{
    me:async()=>({is_bot:true}),webhook:async()=>({}),answer:async()=>{},
    archive:noDownload,send:async (_owner,text)=>sent.push(text),
  }}),poll:async runtime=>{
    const lock=new DatabaseSync(join(state,'original-exports','exports.sqlite'));
    lock.exec('BEGIN EXCLUSIVE;');
    try{
      const start=performance.now();
      await dispatchBatch([{update_id:102,callback_query:{id:'lock-test',data:'v4:zip:1405-09-01:1405-09-05',
        from:{id:99},message:{chat:{id:99,type:'private'}}}}],runtime);
      const elapsed=performance.now()-start;
      assert.equal(FOREGROUND_SQLITE_WAIT_MS,50);
      assert.ok(elapsed<500,'SQLite contention response took '+elapsed+' ms');
      assert.equal(sent.length,1);
      assert.match(sent[0],/کمی بعد دوباره امتحان کنید/);
      assert.equal(runtime.state.offset,103);
    }finally{lock.exec('ROLLBACK');lock.close();}
  }});
});

test('leave receipt is independent, idempotent and does not invoke a Finto worker',async t=>{
  const state=folder(t), sent=[];
  const opts={env:envFor(state),args:['1405-09-21-12'],io:quiet,
    read:()=>JSON.stringify({company:'دفتر مرکزی ویراپردازان سدره',status:'در دست بررسی',complete:true,
      rows:[{id:'a',name:'نمونه',title:'مرخصی ساعتی',from:'1405/09/21 12:00',to:'1405/09/21 13:00'}]}),
    now:()=>new Date('2026-12-12T08:30:00Z'),
    baleFor:()=>({send:async (_recipient,text)=>{sent.push(text);return {message_id:7};}}),
  };
  assert.equal(await runLeave(opts),0);
  assert.equal(await runLeave(opts),2);
  assert.equal(sent.length,1);
  assert.match(sent[0],/نمونه/);
  const receipt=JSON.parse(readFileSync(join(state,'leave-reports','1405-09-21-12.json'),'utf8'));
  assert.equal(receipt.status,'confirmed');
  assert.equal(receipt.acknowledged,1);
});

test('subprocesses get only appropriate environment, and network probe never certifies release',async ()=>{
  const fakeEnv={PATH:'/tmp',BALE_TOKEN:'test-token',FINTO_TOKEN:'test-token',FINTO_UI_SESSION:'/tmp/fixture'};
  assert.deepEqual(workerEnv(fakeEnv),{PATH:'/tmp'});
  assert.deepEqual(workerEnv(fakeEnv,{browser:true}),{PATH:'/tmp',FINTO_UI_SESSION:'/tmp/fixture'});
  let closed=0;
  const names=[],lines=[];
  const outcome=await runNetworkProbe({env:fakeEnv,io:{log:line=>lines.push(JSON.parse(line)),error:assert.fail},
    transportFor:()=>({request:async name=>{
      names.push(name);
      return {response:new Response('{"ok":true,"result":{"is_bot":true}}',{status:200}),newConnections:Number(names.length===1)};
    },close:()=>{closed++;}}),
  });
  assert.equal(outcome,3);
  assert.equal(closed,1);
  assert.deepEqual(names,Array(9).fill('getMe'));
  assert.equal(lines[0].release_allowed,false);
  assert.equal(lines[0].live_instant_callback_certified,false);
});
