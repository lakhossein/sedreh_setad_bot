import test from 'node:test';
import assert from 'node:assert/strict';
import {benchmark,stats} from '../performance.mjs';
test('Instant menu paths including bottom restart stay within 500ms without upstream reports',async()=>{
 const r=await benchmark({samples:8,delay:0});
 assert.equal(r.pass,true,JSON.stringify(r.instant));
 assert.equal(r.checks.fintoCalls,0);
 assert.equal(Object.keys(r.instant).length,8);
});
test('Release ceiling measures the maximum, not just a favorable average',()=>{
 assert.equal(stats([20,50,499,500]).pass,true);
 assert.equal(stats([12,12,12,501]).pass,false);
});
