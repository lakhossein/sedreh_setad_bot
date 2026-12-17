import test from 'node:test';
import assert from 'node:assert/strict';
import {benchmarkLeaveDecision} from '../src/quality/leave-decision-performance.mjs';
test('New leave-review callbacks and durable confirmation receipt stay strictly below 500 ms in local mocked paths',async()=>{
 const report=await benchmarkLeaveDecision({samples:10});
 assert.equal(report.pass,true,JSON.stringify(report));
 assert.equal(report.offline_only,true);
 assert.equal(report.measurements.length,9);
 assert.equal(report.checks.queries,0);
 assert.equal(report.checks.queued,10);
});
