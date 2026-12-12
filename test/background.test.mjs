import test from 'node:test';
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {BackgroundJobs} from '../jobs.mjs';
import {makeApp} from '../app.mjs';
const m=data=>({id:'request',data,from:{id:9},message:{chat:{type:'private',id:9}}});
test('Slow archive upload does not block a quick menu response; receipt precedes work',async()=>{
 const clock=Date.parse('2026-12-12T14:30:00Z');
 let start,done,free;
 const started=new Promise(r=>{start=r;});
 const complete=new Promise(r=>{done=r;});
 const blocked=new Promise(r=>{free=r;});
 const events=[];
 const app=makeApp({
  owner:'9',now:()=>clock,background:new BackgroundJobs(),
  bale:{answer:async()=>{},send:async(id,txt)=>events.push(txt),archive:async()=>{
   events.push('started');start();await blocked;events.push('ZIP');done();return {message_id:3};
  }},
  cache:{register:()=>true,transition:()=>{}},
  originals:{peek:()=>({}),cached:()=>({bytes:Buffer.from('zip'),captured:clock,count:1})}
 });
 await app.callback(m('v4:zip:1405-09-20:1405-09-21'),50);
 await started;
 assert.match(events[0],/درخواست شما ثبت شد و در حال پردازش است/);
 assert.equal(events[1],'started');
 const x=performance.now();
 await app.callback(m('v4:home'),51);
 assert.ok(performance.now()-x<=500);
 assert.match(events[2],/بازوی ستاد سدره/);
 assert.ok(!events.includes('ZIP'));
 free();
 await complete;
});
test('Only the configured number of background jobs may be enqueued',async()=>{
 const q=new BackgroundJobs({parallel:1,capacity:2});
 const a=q.offer(async()=>{}),b=q.offer(async()=>{});
 assert.equal(a.queued,false);assert.equal(b.queued,true);assert.equal(q.offer(async()=>{}),null);
 a.begin(); b.begin();
 assert.equal(await a.done,true);assert.equal(await b.done,true);
});
