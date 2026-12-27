import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {botConfig} from '../src/services/bot/config.mjs';
import {LeaveDecisionStore} from '../src/adapters/storage/leave-decision-store.mjs';

test('manager ids parse, dedupe and keep the owner first',()=>{
  const config=botConfig({BALE_OWNER_ID:'111',BALE_MANAGER_IDS:'222, 333,222,111'});
  assert.deepEqual(config.managers,['111','222','333']);
  assert.equal(config.owner,'111');
});

test('no extra managers means owner only',()=>{
  assert.deepEqual(botConfig({BALE_OWNER_ID:'111'}).managers,['111']);
  assert.deepEqual(botConfig({BALE_OWNER_ID:'111',BALE_MANAGER_IDS:''}).managers,['111']);
});

test('invalid manager id is rejected',()=>{
  assert.throws(()=>botConfig({BALE_OWNER_ID:'111',BALE_MANAGER_IDS:'abc'}),/BALE_MANAGER_IDS/);
  assert.throws(()=>botConfig({BALE_OWNER_ID:'111',BALE_MANAGER_IDS:'0'}),/BALE_MANAGER_IDS/);
});

test('leave store accepts every manager and rejects strangers',t=>{
  const dir=mkdtempSync(join(tmpdir(),'sedreh-managers-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const store=new LeaveDecisionStore(dir,{owner:'111',owners:['111','222']});
  try{
    assert.equal(store.sameOwner('111'),true);
    assert.equal(store.sameOwner('222'),true);
    assert.equal(store.sameOwner('333'),false);
    assert.equal(store.snapshot('333'),null);
    assert.equal(store.snapshot('222'),null); // no snapshot captured yet, but allowed
  }finally{store.close();}
});

import {incompletePeople} from '../src/services/ops/incomplete-report.mjs';
test('incomplete attendance counts one-sided punches only',()=>{
 const people=[{id:'1',first_name:'الف',last_name:'ب'},{id:'2',first_name:'ج',last_name:'د'}];
 const records=[
  {person_id:'1',timesheet:[{date:'2026-12-22',entrances:[{enter:'08:00',exit:''}]},{date:'2026-12-23',entrances:[{enter:'08:00',exit:'17:00'}]}]},
  {person_id:'2',timesheet:[{date:'2026-12-22',entrances:[]}]}];
 const found=incompletePeople(people,records,{from:'1405/10/01',to:'1405/10/05'});
 assert.equal(found.length,1);
 assert.deepEqual(found[0].dates,['1405/10/01']);
});
