import test from 'node:test';
import assert from 'node:assert/strict';
import {setImmediate} from 'node:timers/promises';
import {makeMizitoJobs} from '../src/services/bot/mizito-jobs.mjs';

test('default scheduler has no write effects; opt-in requires the complete adapter bundle', () => {
  assert.doesNotThrow(() => makeMizitoJobs()(new Date()));
  assert.throws(() => makeMizitoJobs({writesEnabled:true}), /adapters-required/);
});

test('private jobs run away from the listener and incomplete lists do not change leave', async () => {
  const calls = [];
  let complete = false;
  const tick = makeMizitoJobs({writesEnabled:true,
    hours: async (date,opt) => calls.push(['hours',new Date(date).toISOString(),opt.reminderAt]),
    leaveIds: async () => ({verified:true,complete,ids:['fixture']}),
    leave: {
      open: async id => { calls.push(['open',id]); return 'awaiting-manager'; },
      review: async id => calls.push(['review',id]),
    },
  });
  const now = new Date('2026-12-17T05:30:00.000Z');
  tick(now);tick(now);
  assert.deepEqual(calls,[]);
  await setImmediate();
  assert.deepEqual(calls,[['hours',now.toISOString(),'09:00']]);
  complete = true;
  tick(new Date(+now+5*60_000));
  await setImmediate();
  assert.deepEqual(calls.slice(1),[['open','fixture'],['review','fixture']]);
});


test('foreground scheduling never waits for slow Mizito adapters', async () => {
  const pending = new Promise(() => {});
  const tick = makeMizitoJobs({writesEnabled:true,
    hours: () => pending, leaveIds: () => pending,
    leave: {open: () => pending, review: () => pending},
  });
  for (let i=0; i<25; i++) {
    const started = performance.now();
    assert.equal(tick(new Date('2026-12-17T05:30:00.000Z')),undefined);
    assert.ok(performance.now() - started < 500);
  }
});
