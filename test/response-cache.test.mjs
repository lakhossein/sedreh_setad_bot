import test from 'node:test';
import assert from 'node:assert/strict';
import {makeResponseCache} from '../response-cache.mjs';

function deferred(){
  let resolve,reject;
  const result=new Promise((res,rej)=>{resolve=res;reject=rej;});
  return {result,resolve,reject};
}

test('menu and summary views are independent deeply frozen snapshots, with absolute expiration',()=>{
  let tick=100, calls=0;
  const c=makeResponseCache({viewTtlMs:10,now:()=>tick});
  const provider={text:'گزارش',buttons:[[{text:'دریافت'}]]};
  const build=()=>{calls++;return provider;};
  const original=c.view('menu:today',build);
  assert.notEqual(original,provider);
  assert.ok(Object.isFrozen(original)&&Object.isFrozen(original.buttons[0][0]));
  assert.throws(()=>{original.buttons[0][0].text='Changed';},TypeError);
  provider.buttons[0][0].text='دریافت تازه';
  tick=109;
  assert.equal(c.view('menu:today',build),original);
  assert.equal(original.buttons[0][0].text,'دریافت');
  tick=110;
  assert.equal(c.view('menu:today',build).buttons[0][0].text,'دریافت تازه');
  assert.equal(calls,2);
  c.clearViews();
  c.view('menu:today',build);
  assert.equal(calls,3);
});

test('views are evicted by LRU count and by UTF-8 byte size, without caching failures',()=>{
  const c=makeResponseCache({maxViewEntries:2,maxViewBytes:30,now:()=>1});
  c.view('a',()=>1);
  c.view('b',()=>2);
  assert.equal(c.view('a',()=>10),1);
  c.view('c',()=>3);
  assert.equal(c.view('b',()=>20),20);
  assert.throws(()=>c.view('err',()=>{throw new Error('failed');}),/failed/);
  assert.equal(c.view('err',()=>null),null);
  assert.throws(()=>c.view('async',()=>Promise.reject(new Error('not a view'))),TypeError);
  const large='ب'.repeat(15); // 32 UTF-8 bytes including JSON's quotes.
  assert.equal(c.view('larger-than-budget',()=>large),large);
  assert.equal(c.view('larger-than-budget',()=>false),false);
  const d=makeResponseCache({maxViewEntries:9,maxViewBytes:10,now:()=>1});
  d.view('a',()=> 'ببب'); // 8 bytes.
  d.view('b',()=> 'ببب');
  assert.equal(d.view('a',()=> 'recomputed'),'recomputed');
});

test('same exact snapshot render is shared, but each ZIP recipient gets its own backing buffer',async ()=>{
  const c=makeResponseCache(), render=deferred();
  const callerBytes=Buffer.from([1,2,3,4]);
  let calls=0;
  function renderOnce(){calls++;return render.result;}
  const range='hours:1405/09/01–1405/09/15:snapshot-a';
  const requests=[c.zip(range,renderOnce),c.zip(range,renderOnce)];
  render.resolve(callerBytes);
  const [one,two]=await Promise.all(requests);
  callerBytes.fill(99);
  new Uint8Array(one.buffer).fill(55);
  assert.equal(calls,1);
  assert.notEqual(one.buffer,two.buffer);
  assert.deepEqual(two,Buffer.from([1,2,3,4]));
  assert.deepEqual(await c.zip(range,()=>{assert.fail('unexpected render');}),two);
  const other=await c.zip(range.replace('snapshot-a','snapshot-b'),()=>Buffer.from([99]));
  assert.deepEqual(other,Buffer.from([99]));
});

test('ZIP uses completion time TTL and evicts by count and aggregate bytes',async ()=>{
  let tick=1;
  const c=makeResponseCache({zipTtlMs:5,maxZipEntries:2,maxZipBytes:6,now:()=>tick});
  const a=deferred(), get=c.zip('a',()=>a.result);
  tick=6;
  a.resolve(Uint8Array.of(1,1,1));
  await get;
  tick=10;
  assert.deepEqual(await c.zip('a',()=>{assert.fail('cached from completion');}),Buffer.from([1,1,1]));
  tick=11;
  assert.deepEqual(await c.zip('a',()=>Uint8Array.of(2,2,2)),Buffer.from([2,2,2]));
  await c.zip('b',()=>Uint8Array.of(1,1));
  await c.zip('a',()=>{assert.fail('should update LRU position');});
  await c.zip('c',()=>Uint8Array.of(4));
  assert.deepEqual(await c.zip('b',()=>Uint8Array.of(3,3,3,3)),Buffer.from([3,3,3,3]));
  assert.deepEqual(await c.zip('a',()=>Uint8Array.of(5)),Buffer.from([5]));
  const d=makeResponseCache({maxZipEntries:9,maxZipBytes:4,now:()=>1});
  await d.zip('a',()=>Uint8Array.of(1,1,1));
  await d.zip('b',()=>Uint8Array.of(2,2));
  assert.deepEqual(await d.zip('a',()=>Uint8Array.of(3)),Buffer.from([3])); // Eviction due to bytes only.
});

test('ZIP render failures coalesce only while pending, and oversized results are not retained',async ()=>{
  const c=makeResponseCache({maxZipBytes:3}), failure=deferred();
  let calls=0;
  const failed=()=>{calls++;return failure.result;};
  const first=assert.rejects(c.zip('same',failed),/upstream/);
  const second=assert.rejects(c.zip('same',failed),/upstream/);
  failure.reject(new Error('upstream'));
  await Promise.all([first,second]);
  assert.equal(calls,1);
  await assert.rejects(c.zip('same',()=>new Uint8Array()),/nonempty/);
  assert.equal((await c.zip('same',()=>Buffer.from('large'))).toString(),'large');
  assert.equal((await c.zip('same',()=>Buffer.from('ok'))).toString(),'ok');
  assert.equal((await c.zip('same',()=>{assert.fail('small result was retained');})).toString(),'ok');
});

test('pending work is capped by unique keys, and storage can be disabled without losing dedupe',async ()=>{
  const c=makeResponseCache({maxZipPending:1,maxZipEntries:0,viewTtlMs:0});
  const render=deferred();
  const a=c.zip('first',()=>render.result), b=c.zip('first',()=>{assert.fail('should share pending');});
  await assert.rejects(c.zip('second',()=>{assert.fail('must not exceed pending limit');}),/Too many/);
  render.resolve(Uint8Array.of(1,2,3));
  assert.deepEqual(await a,await b);
  assert.deepEqual(await c.zip('first',()=>Uint8Array.of(9)),Buffer.from([9]));
  assert.equal(c.view('a',()=>1),1);
  assert.equal(c.view('a',()=>2),2);
  assert.throws(()=>c.view('ب'.repeat(513),()=>1),/cache key/);
  await assert.rejects(c.zip({},()=>Uint8Array.of(1)),/cache key/);
  assert.throws(()=>makeResponseCache({maxZipPending:0}),/bounds/);
});
