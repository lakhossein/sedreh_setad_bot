import test from 'node:test';
import assert from 'node:assert/strict';
import {makeResponseCache} from '../response-cache.mjs';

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

test('the view cache does not retain or expose official ZIP content',()=>{
  const c=makeResponseCache();
  assert.deepEqual(Object.keys(c),['view','clearViews']);
});
