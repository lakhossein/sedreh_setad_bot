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
test('Reject future, reversed, invalid and longer than 93 days; presets and month navigation work',()=>{
 for(const data of ['v4:zip:1405-09-21:1405-09-22','v4:zip:1405-09-15:1405-09-13',
   'v4:zip:1405-01-01:1405-09-15','v4:zip:1405-08-31:1405-09-15','wrong','v4:zip:foo:bar'])
    assert.equal(selectMenu(data,now),null);
 assert.equal(selectMenu('v4:q:month',now).range.to,'1405/09/21');
 assert.equal(selectMenu('v4:q:yesterday',now).range.to,'1405/09/20');
 assert.ok(selectMenu('v4:c:S:1405-01',now).kb.inline_keyboard.flat().some(x=>x.callback_data==='v4:c:S:1404-12'));
});
test('Callbacks use authorized owner private chat only',()=>{
 assert.equal(allowedCallback(callback('v4:home'),'7'),true);
 assert.equal(allowedCallback(callback('v4:home',6),'7'),false);
 assert.equal(allowedCallback(callback('v4:home',7,'group'),'7'),false);
});
test('Interactive entry point goes through active staff and never generates ZIP before explicit ZIP click',async()=>{
 const sent=[], archives=[], reports=[], handled=[];
 const r={from:'1405/09/01',to:'1405/09/01'}, t={hour:'08',minute:'30'};
 const app=makeApp({owner:'7',now:()=>+now,bale:{answer:async i=>handled.push(i),send:async(...args)=>sent.push(args),
   archive:async(o,z,range)=>archives.push({o,z,range})},latest:key=>[key==='leave'?'مرخصی: ۰':'۳ مورد تأیید شد.'],
   relay:{enqueue(id,body){assert.equal(body,'وضعیت نسخه');return 'queued';}},
   finto:{persons:async()=>[{id:'p1',personnel_code:'1',first_name:'نام',last_name:'نمونه',is_active:true},{id:'p2',is_active:false}],
     timesheet:async()=>[{person_id:'p1',timesheet:[{date:r.from,total_time:t}]}]},
   archive:async req=>{reports.push(req);return Buffer.from('zip');}});
 await app.callback(callback('v4:d:S:1405-09-01'),11);
 await app.callback(callback('v4:d:E:1405-09-01:1405-09-01'),12);
 assert.equal(archives.length,0);
 await app.callback(callback('v4:zip:1405-09-01:1405-09-01',99),13);
 assert.equal(archives.length,0);
 await app.callback(callback('v4:zip:1405-09-01:1405-09-01'),14);
 assert.equal(archives[0].o,'7');
 assert.deepEqual(archives[0].range,r);
 assert.equal(reports[0].persons.length,1);
 await app.callback(callback('v4:leave'),15);
 assert.equal(sent.at(-1)[1],'مرخصی: ۰');
 await app.callback(callback('v4:probe'),16);
 assert.match(sent.at(-1)[1],/ثبت شد و در صف پردازش Dot/);
 assert.equal(handled.length,5);
});


test('Persistent bottom keyboard reset clears text-range state just like /start',async()=>{
 const sent=[];const reads=[];
 const app=makeApp({owner:'7',now:()=>+now,finto:{persons:async()=>{reads.push(1);return[];}},
  bale:{answer:async()=>{},send:async(id,text,kb)=>sent.push({text,kb})},archive:async()=>Buffer.from('zip')});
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

test('Main menu has four entries; report actions and Dot test remain one submenu away',()=>{
 const data=kb=>kb.inline_keyboard.flat().map(b=>b.callback_data);
 assert.deepEqual(data(keyboard),['v4:reports','v4:summaries','v4:dot','v4:ver']);
 assert.deepEqual(data(selectMenu('v4:summaries',now).kb),['v4:recent','v4:leave','v4:fresh','v4:home']);
 assert.deepEqual(data(selectMenu('v4:dot',now).kb),['v4:probe','v4:home']);
 assert.deepEqual(selectMenu('v4:start',now).kb,keyboard, 'old inline callbacks remain routable');
 for(const action of ['recent','leave','fresh','probe'])assert.deepEqual(selectMenu('v4:'+action,now),{action});
 for(const payload of ['v4:fresh:','v4:zip:1405-09-01:1405-09-02:','v4:c:S:1405-09:'])assert.equal(selectMenu(payload,now),null);
});

test('Persian calendar suppresses invalid and past-the-limit days before showing buttons',()=>{
 const get=payload=>selectMenu(payload,new Date('2026-12-20T13:50:00Z')).kb.inline_keyboard.flat();
 assert.ok(get('v4:c:S:1403-12').some(b=>b.callback_data==='v4:d:S:1403-12-30'));
 assert.ok(!get('v4:c:S:1404-12').some(b=>b.callback_data==='v4:d:S:1404-12-30'));
 const days=get('v4:c:E:1405-09:1405-06-20');
 assert.ok(days.some(b=>b.callback_data==='v4:d:E:1405-09-21:1405-06-20'));
 assert.ok(!days.some(b=>b.callback_data==='v4:d:E:1405-09-22:1405-06-20'));
 assert.equal(selectMenu('v4:c:E:1405-10:1405-06-20',new Date('2026-12-31T13:50:00Z')),null);
});
