import test from 'node:test';
import assert from 'node:assert/strict';
import { makeApp } from '../app.mjs';
import { selectMenu,allowedCallback,keyboard,bottomKeyboard,RESTART } from '../menu.mjs';
const now=new Date('2026-12-12T13:50:00Z');
const callback=(data,owner=7,type='private')=>({id:'cbid',data,from:{id:owner},message:{chat:{id:7,type}}});
test('Date picker: choose start in Jalali, choose end, confirm exact span, then only ZIP action',()=>{
 const start=selectMenu('v4:c:S:1405-09',now);
 assert.match(start.text,/شروع/);
 assert.ok(start.kb.inline_keyboard.flat().some(x=>x.callback_data==='v4:d:S:1405-09-01'));
 const end=selectMenu('v4:d:S:1405-09-01',now);
 assert.match(end.text,/پایان/);
 const confirm=selectMenu('v4:d:E:1405-09-15:1405-09-01',now);
 assert.match(confirm.text,/۱۴۰۵\/۰۹\/۰۱ تا ۱۴۰۵\/۰۹\/۱۵/);
 assert.deepEqual(selectMenu(confirm.kb.inline_keyboard[0][0].callback_data,now),{
  action:'zip',range:{from:'1405/09/01',to:'1405/09/15'}});
});
test('Reject future, reversed and invalid days; long valid ranges, presets and month navigation work',()=>{
 for(const data of ['v4:zip:1405-09-21:1405-09-22','v4:zip:1405-09-15:1405-09-13',
   'v4:zip:1405-08-31:1405-09-15','wrong','v4:zip:foo:bar'])
    assert.equal(selectMenu(data,now),null);
 assert.deepEqual(selectMenu('v4:zip:1405-01-01:1405-09-15',now).range,{from:'1405/01/01',to:'1405/09/15'});
 assert.equal(selectMenu('v4:q:month',now).range.to,'1405/09/21');
 assert.equal(selectMenu('v4:q:yesterday',now).range.to,'1405/09/20');
 assert.ok(selectMenu('v4:c:S:1405-01',now).kb.inline_keyboard.flat().some(x=>x.callback_data==='v4:c:S:1404-12'));
});
test('Callbacks use authorized owner private chat only',()=>{
 assert.equal(allowedCallback(callback('v4:home'),'7'),true);
 assert.equal(allowedCallback(callback('v4:home',6),'7'),false);
 assert.equal(allowedCallback(callback('v4:home',7,'group'),'7'),false);
});
test('Range navigation only edits the same message; every authorized tap gets a toast',async()=>{
 const edits=[],sent=[],archives=[],reports=[],handled=[];
 const r={from:'1405/09/01',to:'1405/09/01'};
 const app=makeApp({owner:'7',now:()=>+now,bale:{answer:async(...args)=>handled.push(args),send:async(...args)=>sent.push(args),
   edit:async(...args)=>edits.push(args),archive:async(...args)=>archives.push(args)},
   latest:key=>[key==='leave'?'مرخصی: ۰':'۳ مورد تأیید شد.'],
   relay:{enqueue(id,body){assert.equal(body,'وضعیت نسخه');return 'queued';}},
   originals:{peek:()=>null,request:(id,range)=>{reports.push({id,range});return 'queued';}}});
 const tap=(data,updateId,owner)=>{
  const query=callback(data,owner);
  query.message.message_id=32;
  return app.callback(query,updateId);
 };
 await tap('v4:d:S:1405-09-01',11);
 await tap('v4:d:E:1405-09-01:1405-09-01',12);
 assert.deepEqual(edits.map(x=>x.slice(0,2)),[['7',32],['7',32]]);
 assert.equal(sent.length,0);
 assert.equal(reports.length,0);
 await tap('v4:zip:1405-09-01:1405-09-01',13,99);
 assert.equal(reports.length,0);
 await tap('v4:zip:1405-09-01:1405-09-01',14);
 assert.deepEqual(reports,[{id:14,range:r}]);
 assert.equal(archives.length,0);
 assert.equal(sent.length,1);
 await tap('v4:leave',15);
 assert.equal(sent.at(-1)[1],'مرخصی: ۰');
 await tap('v4:probe',16);
 assert.match(sent.at(-1)[1],/ثبت شد و در صف پردازش Muse/);
 await tap('v4:bogus',17);
 assert.equal(handled.length,6);
 assert.equal(handled[0][1],'در حال پردازش…');
 assert.equal(handled.at(-1)[1],'این دکمه دیگر معتبر نیست.');
});

test('Persistent bottom keyboard reset clears text-range state just like /start',async()=>{
 const sent=[];const reads=[];
 const app=makeApp({owner:'7',now:()=>+now,originals:{peek:()=>{reads.push(1);return null;}},
  bale:{answer:async()=>{},send:async(id,text,kb)=>sent.push({text,kb})}});
 const m=text=>({text,date:Math.floor(+now/1000),chat:{type:'private',id:7},from:{id:7}});
 await app.message(m('/report'),10);
 await app.message(m(RESTART),11);
 assert.deepEqual(sent.at(-1).kb,keyboard);
 assert.ok(keyboard.inline_keyboard.flat().every(b=>b.callback_data!=='v4:start'));
 await app.message(m('/start'),21);
 assert.deepEqual(sent.at(-2).kb,bottomKeyboard);
 assert.equal(bottomKeyboard.keyboard[0][0].text,RESTART);
 assert.deepEqual(sent.at(-1).kb,keyboard);
 await app.message(m('1405/09/01 تا 1405/09/02'),12);
 assert.equal(reads.length,0);
});

test('Main menu leads with today status; report actions and Muse test remain one submenu away',()=>{
 const data=kb=>kb.inline_keyboard.flat().map(b=>b.callback_data);
 assert.deepEqual(data(keyboard),['v4:today','v4:catalog','v4:summaries','v4:muse','v4:ver','v4:version']);
 assert.deepEqual(data(selectMenu('v4:summaries',now).kb),['v4:recent','v4:leave','v4:pending-leave','v4:fresh','v4:home','v4:home']);
 assert.deepEqual(data(selectMenu('v4:muse',now).kb),['v4:probe','v4:home','v4:home']);
 assert.deepEqual(selectMenu('v4:start',now).kb,keyboard, 'old inline callbacks remain routable');
 for(const action of ['today','recent','leave','fresh','probe'])assert.deepEqual(selectMenu('v4:'+action,now),{action});
 for(const kind of ['leave','recent'])assert.deepEqual(selectMenu('v4:visual:'+kind,now),{action:'visual',kind});
 assert.equal(selectMenu('v4:visual:fresh',now),null);
 for(const payload of ['v4:fresh:','v4:zip:1405-09-01:1405-09-02:','v4:c:S:1405-09:'])assert.equal(selectMenu(payload,now),null);
});

test('Persian calendar suppresses invalid and future days without limiting a valid range to one segment',()=>{
 const get=payload=>selectMenu(payload,new Date('2026-12-20T13:50:00Z')).kb.inline_keyboard.flat();
 assert.ok(get('v4:c:S:1403-12').some(b=>b.callback_data==='v4:d:S:1403-12-30'));
 assert.ok(!get('v4:c:S:1404-12').some(b=>b.callback_data==='v4:d:S:1404-12-30'));
 const days=get('v4:c:E:1405-09:1405-06-20');
 assert.ok(days.some(b=>b.callback_data==='v4:d:E:1405-09-21:1405-06-20'));
 assert.ok(days.some(b=>b.callback_data==='v4:d:E:1405-09-22:1405-06-20'));
 assert.ok(!days.some(b=>b.callback_data==='v4:d:E:1405-09-31:1405-06-20'));
 const now=new Date('2026-12-31T13:50:00Z');
 assert.ok(selectMenu('v4:c:E:1405-10:1405-06-20',now).kb.inline_keyboard.flat().some(b=>b.callback_data==='v4:d:E:1405-10-01:1405-06-20'));
 assert.equal(selectMenu('v4:c:E:1405-11:1405-06-20',now),null);
});
