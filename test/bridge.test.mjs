import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeApp } from '../app.mjs';
import { Relay } from '../bridge.mjs';

function harness(t, clock=()=>1700000000000) {
 const dir=mkdtempSync(join(tmpdir(),'finto-relay-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const queue=new Relay(dir,'99',clock);
 const messages=[], bale={send:async(owner,text)=>{messages.push({owner,text});return {message_id:7};}};
 const app=makeApp({relay:queue,bale,owner:'99',now:clock});
 return {queue,bale,app,messages};
}
const fixture={text:'درخواست نمونه',chat:{type:'private',id:99},from:{id:99},date:1700000000};
test('Only fresh, directly authored private owner messages relay; reports still local',async t=>{
 const {queue,app,messages}=harness(t);
 await app.message({...fixture,from:{id:50}},5);
 await app.message({...fixture,chat:{type:'group',id:99}},6);
 await app.message({...fixture,forward_origin:{type:'user'}},7);
 await app.message({...fixture,date:1600000000},8);
 await app.message({...fixture,date:undefined},9);
 await app.message({...fixture,via_bot:{id:50}},10);
 assert.equal(queue.claim(),null);
 await app.message({...fixture,text:'گزارش ساعات کاری'},11);
 assert.equal(queue.claim(),null);
 await app.message({...fixture,text:'/cancel'},12);
 await app.message({...fixture,text:'/muse درخواست نمونه'},13);
 assert.match(messages.at(-1).text,/در صف پردازش Muse است/);
 const msg=queue.claim();
 assert.equal(msg.id,'13');
 assert.equal(msg.owner,'99');
 assert.equal(msg.text,'درخواست نمونه');
 assert.equal(queue.claim(),null);
});
test('Requests are deduplicated and one reply is sent only to owner',async t=>{
 const {queue,bale,app,messages}=harness(t);
 await app.message(fixture,5);
 await app.message(fixture,5);
 assert.equal(messages.length,1);
 queue.claim();
 assert.equal(await queue.reply('5','پاسخ آزمایشی',bale),'sent');
 assert.equal(messages.length,2);
 assert.equal(messages[1].owner,'99');
 assert.match(messages[1].text,/پاسخ آزمایشی/);
 await assert.rejects(()=>queue.reply('5','دوباره',bale));
 assert.equal(queue.enqueue('5','تکرار'),'duplicate');
});
test('Ambiguous reply is not automatically repeated, invalid job IDs rejected',async t=>{
 const {queue}=harness(t);
 assert.throws(()=>queue.enqueue('../oops','متن'));
 queue.enqueue('5','متن');
 queue.claim();
 let attempts=0;
 const client={send:async()=>{attempts++;throw new Error('network');}};
 assert.equal(await queue.reply('5','یک‌بار',client),'uncertain');
 await assert.rejects(()=>queue.reply('5','بار دوم',client));
 assert.equal(attempts,1);
});
test('Expired jobs are skipped, not executed',t=>{
 let now=1700000000000;
 const {queue}=harness(t,()=>now);
 queue.enqueue('5','قدیمی');
 now+=25*60*60_000;
 assert.equal(queue.claim(),null);
});
test('Second manager request is claimed and answered to that manager',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'finto-relay-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const clock=()=>1700000000000;
 const second=new Relay(dir,'100',clock,['99','100']);
 assert.equal(second.enqueue('21','درخواست مدیر دوم'),'queued');
 const processor=new Relay(dir,'99',clock,['99','100']);
 const job=processor.claim();
 assert.equal(job.owner,'100');
 const sent=[];
 assert.equal(await processor.reply('21','پاسخ',{send:async(owner,text)=>{sent.push(owner);return {message_id:3};}}),'sent');
 assert.deepEqual(sent,['100']);
});
