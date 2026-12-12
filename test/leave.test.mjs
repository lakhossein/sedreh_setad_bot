import test from 'node:test';
import assert from 'node:assert/strict';
import {duration,leaveReport} from '../leave.mjs';
const sample=(rows)=>({status:'در دست بررسی',company:'دفتر مرکزی ویراپردازان سدره',complete:true,rows});
test('Only pending leave rows enter the separate report',()=>{
 const r=leaveReport(sample([
  {id:'t1',name:'نفر دیگری',title:'تردد دستی (ورود)'},
  {id:'t2',name:'کاربر نمونه',title:'مرخصی استحقاقی ساعتی',from:'1405-09-21 10:15',to:'1405/09/21 12:00'}
 ]),new Date('2026-12-12T08:31:00Z'));
 assert.equal(r.count,1);
 assert.equal(r.items[0].duration,'۱ ساعت و ۴۵ دقیقه');
 assert.match(r.messages[0],/۱۴۰۵/);
 assert.match(r.messages[0],/1405-09-21 12:01/);
 assert.doesNotMatch(r.messages[0],/نفر دیگری|استحقاقی/);
});
test('Daily request is a calendar duration, not a guessed payroll duration',()=>{
 assert.equal(duration('مرخصی روزانه','۱۴۰۵/۰۸/۳۰','۱۴۰۵/۰۹/۰۲'),'۳ روز تقویمی');
 assert.equal(duration('مرخصی ساعتی','1405/09/21 23:00','1405/09/22 01:30'),'۲ ساعت و ۳۰ دقیقه');
 assert.equal(duration('مرخصی','1405/09/21','1405/09/22'),'مدت در پنل مشخص نیست');
 assert.equal(duration('مرخصی روزانه','1405/09/22','1405/09/21'),'مدت در پنل مشخص نیست');
});
test('No reported zero unless the pending-list snapshot is complete',()=>{
 assert.throws(()=>leaveReport({...sample([]),complete:false}));
 assert.throws(()=>leaveReport({...sample([]),status:'تایید شده'}));
 assert.throws(()=>leaveReport(sample([{id:'a',title:'تردد'},{id:'a',title:'مرخصی'}])));
 assert.match(leaveReport(sample([])).messages[0],/پنل: ۰/);
});
