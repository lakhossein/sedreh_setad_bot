import test from 'node:test';
import assert from 'node:assert/strict';
import {benchmark,stats} from '../performance.mjs';
test('Every offline instantaneous menu/receipt sample stays within 500 ms; no upstream or fallback rendering',async()=>{
 const r=await benchmark({samples:8,delay:0});
 assert.equal(r.pass,true,JSON.stringify(r));
 assert.equal(r.checks.fintoCalls,0);
 assert.equal(r.checks.fallbackRenderCalls,0);
 assert.equal(r.checks.archiveUploads,0);
 assert.equal(r.checks.queuedOriginals,32);
 assert.equal(r.checks.queuedCatalog,48);
 assert.equal(r.checks.queuedSaved,32);
 assert.equal(r.checks.backgroundTickets,56);
 assert.equal(Object.keys(r.instant).length,41);
 assert.equal(Object.keys(r.receipt).length,19);
 assert.ok(r.checks.edits>0);
});
test('Release ceiling measures the maximum, not just a favorable average',()=>{
 assert.equal(stats([20,50,499,499.999]).pass,true);
 assert.equal(stats([20,50,499,500]).pass,false);
 assert.equal(stats([12,12,12,500.001]).pass,false);
});
