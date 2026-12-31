import test from 'node:test';
import assert from 'node:assert/strict';
import {leaveTab,programTab,nextMonth,jalaliWeekday,splitName,leaveRow,
  leaveDecisionUpdate,programRow,leaveTabSkeleton,programTabSkeleton}
  from '../src/services/ops/sheet-rows.mjs';

test('tab names match the live sheet spelling',()=>{
  assert.equal(leaveTab(1405,10),'مرخصی دی ماه 1405');
  assert.equal(leaveTab(1405,11),'مرخصی بهمن‌ماه 1405');
  assert.equal(programTab(1405,10),'برنامه دی‌ماه 1405');
  assert.equal(programTab(1405,7),'برنامه مهرماه 1405');
  assert.equal(programTab(1405,9),'برنامه آذرماه 1405');
  assert.deepEqual(nextMonth(1405,12),{year:1406,month:1});
});

test('weekday labels match existing sheet rows',()=>{
  assert.equal(jalaliWeekday('1405/09/02'),'دوشنبه');
  assert.equal(jalaliWeekday('1405/08/03'),'یکشنبه');
  assert.equal(jalaliWeekday('1405/10/09'),'چهارشنبه');
  assert.equal(jalaliWeekday('bad'),null);
});

test('splitName keeps compound first names',()=>{
  assert.deepEqual(splitName('علیرضا فلاح حسینی'),{first:'علیرضا',last:'فلاح حسینی'});
  assert.deepEqual(splitName('سید علیرضا فلاح حسینی'),
    {first:'سید علیرضا',last:'فلاح حسینی'});
});

test('leaveRow builds A..J with open ticks and pending status',()=>{
  const r=leaveRow({name:'زینب نجفی',date:'1405/10/12',subject:'مرخصی استحقاقی'});
  assert.equal(r.tab,'مرخصی دی ماه 1405');
  assert.deepEqual(r.values,['زینب','نجفی','1405/10/12','شنبه','تمام وقت','-',
    'مرخصی استحقاقی','🅧','🅧','در انتظار']);
  assert.throws(()=>leaveRow({name:'x',date:'1405/10/12',subject:'سایر'}));
});

test('leaveDecisionUpdate: Finto error keeps tick open',()=>{
  assert.deepEqual(leaveDecisionUpdate({row:6,approved:true,fintoOk:true}),
    [{range:'J6',values:[['تایید']]},{range:'I6',values:[['✔']]}]);
  assert.deepEqual(leaveDecisionUpdate({row:6,approved:true,fintoOk:false}),
    [{range:'J6',values:[['تایید']]},{range:'I6',values:[['🅧']]}]);
  assert.deepEqual(leaveDecisionUpdate({row:7,approved:false}),
    [{range:'J7',values:[['عدم تایید']]}]);
});

test('programRow mirrors day cells, separator and total formulas',()=>{
  const cells=programRow({unit:'دیتا',name:'x',title:'y',row:6,
    days:[{start:'9:00',end:'17:00'},null,null,null,null,null]});
  assert.equal(cells.length,27);
  assert.equal(cells[3],'9:00');
  assert.equal(cells[4],'=IF(ISNUMBER(D6),"ــ","")');
  assert.match(cells[21],/^=IF\(ISBLANK\(B6\)/);
  assert.deepEqual(cells.slice(22),['-','در انتظار','در انتظار','مشابه ماه قبل','']);
  assert.throws(()=>programRow({unit:'',name:'',title:'',row:6,days:[]}));
});

test('month skeletons carry the verified headers',()=>{
  assert.equal(leaveTabSkeleton(1405,11)[4][0],'نام');
  const p=programTabSkeleton(1405,11);
  assert.equal(p[4][3],'شنبه');
  assert.equal(p[4][21],'مجموع');
});
