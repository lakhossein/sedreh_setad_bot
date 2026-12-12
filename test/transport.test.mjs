import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {Bale} from '../clients.mjs';
import {WarmBaleTransport} from '../warm-transport.mjs';

const token='123:fixture-only';
const endpoint='https://tapi.bale.ai/bot'+token+'/';

function fixture(t,options={}) {
  const dir=mkdtempSync(join(tmpdir(),'bale-lane-test-'));
  const workerFile=join(dir,'fixture.py'), calls=join(dir,'calls');
  writeFileSync(calls,'');
  writeFileSync(workerFile,
`import json,os,sys,time
cold=True
for line in sys.stdin:
    q=json.loads(line)
    method=q['method']
    p=q['payload']
    with open(${JSON.stringify(calls)},'a') as f:
        f.write(method+' '+str(p.get('test',''))+'\\n')
    if p.get('crash'):
        sys.exit(4)
    if p.get('delay'):
        time.sleep(p['delay'])
    body=json.dumps(dict(ok=True,result=dict(is_bot=True,pid=os.getpid(),method=method,test=p.get('test'))))
    print(json.dumps(dict(id=q['id'],status=200,body=body,newConnections=int(cold),elapsedMs=3)),flush=True)
    cold=False
`);
  const transport=new WarmBaleTransport(token,{workerFile,keepAliveMs:0,...options});
  t.after(()=>{transport.close();rmSync(dir,{recursive:true,force:true});});
  return {transport,calls};
}

async function observed(calls,pattern) {
  for(let i=0;i<100;i++) {
    const callLog=readFileSync(calls,'utf8');
    if(pattern.test(callLog))return callLog;
    await sleep(10);
  }
  assert.fail('Expected synthetic invocation');
}

test('warms once per lane and shares the interactive process with Bale',async t=>{
  const {transport}=fixture(t);
  const warm=await transport.prewarm();
  assert.deepEqual(warm.map(x=>x.lane).sort(),['control','interactive','poll']);
  assert.ok(warm.every(x=>x.newConnections===1));
  const first=await transport.request('getMe');
  assert.equal(first.newConnections,0);
  const bale=new Bale(token,transport.fetch);
  const direct=await first.response.json(), adapter=await bale.me();
  const edited=await bale.edit('9',15,'ویرایش آزمایشی',{inline_keyboard:[]});
  assert.equal(direct.result.pid,adapter.pid);
  assert.equal(edited.method,'editMessageText');
  assert.equal(edited.pid,adapter.pid);
});

test('an active long poll cannot hold up an interactive send or callback answer',async t=>{
  const {transport,calls}=fixture(t);
  await transport.prewarm();
  let pollDone=false;
  const poll=transport.request('getUpdates',{test:'long-poll',delay:1});
  void poll.then(()=>{pollDone=true;});
  await observed(calls,/getUpdates long-poll/);
  const [sent,ack]=await Promise.all([
    transport.request('sendMessage',{test:'send'}),
    transport.request('answerCallbackQuery',{test:'ack'}),
  ]);
  assert.equal(pollDone,false);
  const results=await Promise.all([sent,ack,await poll].map(async x=>(await x.response.json()).result));
  assert.equal(new Set(results.map(x=>x.pid)).size,3);
});

test('keeps idle connections warm with read-only pings',async t=>{
  const {transport,calls}=fixture(t,{keepAliveMs:40});
  await transport.prewarm();
  await observed(calls,/^(?:getMe \n){4}/);
  const receipt=await transport.request('getMe');
  assert.equal(receipt.newConnections,0);
});

test('fails closed on foreign destinations and preserves guarded multipart fallback',async t=>{
  const requests=[];
  const {transport}=fixture(t,{fetcher:(...args)=>{
    requests.push(args);return new Response('{"ok":true,"result":1}',{status:200});
  }});
  const json={method:'POST',body:'{}'};
  for(const url of ['http://tapi.bale.ai/bot'+token+'/getMe',endpoint+'getMe?redirect=evil',
    endpoint+'../other',endpoint.replace(token,'9:other')+'getMe',
    endpoint.replace('tapi.bale.ai','tapi.bale.ai.evil.example')+'getMe']){
    await assert.rejects(transport.fetch(url,json),/no resend/);
  }
  await assert.rejects(transport.fetch(endpoint+'sendDocument',json),/no resend/);
  await assert.rejects(transport.request('constructor'),/no resend/);
  await assert.rejects(transport.request('sendMessage',{data:'x'.repeat(33*1024)}),/no resend/);
  assert.equal(requests.length,0);
  const body=new FormData();
  const response=await transport.fetch(endpoint+'sendDocument',{method:'POST',body,redirect:'follow'});
  assert.equal(response.status,200);
  assert.equal(requests[0][0],endpoint+'sendDocument');
  assert.equal(requests[0][1].redirect,'error');
  assert.equal(requests[0][1].body,body);
});

test('an aborted or crashed send is not replayed; the next fresh request can proceed',async t=>{
  const {transport,calls}=fixture(t);
  const controller=new AbortController(), queuedController=new AbortController();
  const original=transport.request('sendMessage',{test:'original',delay:5},{signal:controller.signal});
  const originalFailure=assert.rejects(original,/timed out; no resend/);
  const queued=transport.request('sendMessage',{test:'should-not-dispatch'},{signal:queuedController.signal});
  const queuedFailure=assert.rejects(queued,/timed out; no resend/);
  await observed(calls,/sendMessage original/);
  queuedController.abort();
  controller.abort();
  await Promise.all([originalFailure,queuedFailure]);
  await assert.rejects(transport.request('sendMessage',{test:'crash',crash:true}),/no resend/);
  const next=await transport.request('sendMessage',{test:'fresh'});
  assert.equal((await next.response.json()).result.test,'fresh');
  assert.equal(readFileSync(calls,'utf8'),'sendMessage original\nsendMessage crash\nsendMessage fresh\n');
});

test('stock worker rejects malformed IPC without any upstream calls',()=>{
  const worker=fileURLToPath(new URL('../bale-transport.py',import.meta.url));
  const lines=[
    '{"id":1,"method":"./getMe","payload":{},"timeoutMs":1}',
    '{"id":2,"method":"getMe","payload":[],"timeoutMs":20}',
    '{"id":3,"method":"getMe","payload":{},"timeoutMs":120001}',
    '{"id":4,"method":"getMe","payload":{"n":NaN},"timeoutMs":1}',
    'bad input',
  ];
  const result=spawnSync('/usr/bin/python3',[worker],{
    env:{PATH:process.env.PATH,BALE_TOKEN:token},input:lines.join('\n')+'\n',encoding:'utf8',timeout:3000,
  });
  assert.equal(result.status,0);
  assert.equal(result.stderr,'');
  assert.ok(!result.stdout.includes(token));
  assert.deepEqual(result.stdout.trim().split('\n').map(s=>JSON.parse(s)),[
    ...[1,2,3].map(id=>({id,error:'invalid-request'})),
    {id:4,error:'transfer-failed'},
    {id:null,error:'invalid-request'},
  ]);
});

test('worker requests the official HTTPS endpoint and cannot rewind a mutation body',()=>{
  const worker=fileURLToPath(new URL('../bale-transport.py',import.meta.url));
  const fakeCurl=`
import ctypes as c, importlib.util, json, sys
spec=importlib.util.spec_from_file_location('bale_transport',sys.argv[1])
m=importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
class FakeCurl:
    def curl_easy_reset(self,handle): self.options={}
    def curl_slist_append(self,headers,header): return 1
    def curl_slist_free_all(self,headers): pass
    def curl_easy_setopt(self,handle,option,value): self.options[option]=value;return 0
    def curl_easy_getinfo(self,handle,info,result):
        c.cast(result,c.POINTER(c.c_long))[0] = 200 if info==0x200002 else 0
        return 0
    def curl_easy_perform(self,handle):
        o=self.options
        assert o[10002].value==b'https://tapi.bale.ai/bot123:fixture-only/'+expected.encode('ascii')
        assert o[52].value==0 and o[64].value==1 and o[81].value==2
        assert o[47].value==1 and 10015 not in o
        read,seek,write=o[20012],o[20167],o[20011]
        assert seek(None,0,0)==0
        buffer=c.create_string_buffer(o[60].value)
        amount=read(buffer,1,len(buffer),None)
        assert json.loads(buffer.raw[:amount])=={'text':'آزمایش'}
        assert amount==len(buffer) and seek(None,0,0)==1
        assert read(buffer,1,len(buffer),None)==0
        reply=b'{"ok":true}'
        assert write(reply,1,m.MAX_RESPONSE+1,None)==0
        assert write(reply,1,len(reply),None)==len(reply)
        return 0
lane=m.CurlLane.__new__(m.CurlLane)
lane.token='123:fixture-only'
lane.h=1
lane.c=FakeCurl()
for expected in ('sendMessage','editMessageText','answerCallbackQuery'):
    print(json.dumps(lane.post(expected,{'text':'آزمایش'},600)))
`;
  const result=spawnSync('/usr/bin/python3',['-B','-c',fakeCurl,worker],{encoding:'utf8',timeout:3000});
  assert.equal(result.status,0,result.stderr);
  const rows=result.stdout.trim().split('\n').map(s=>JSON.parse(s));
  assert.equal(rows.length,3);
  for(const {status,body,newConnections} of rows)
    assert.deepEqual({status,body,newConnections},{status:200,body:'{"ok":true}',newConnections:0});
});
