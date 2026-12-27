import test from 'node:test';
import assert from 'node:assert/strict';
import {jalaliMonth,summarize} from '../src/services/ops/ops-common.mjs';
import {lastWeek} from '../src/services/ops/weekly-report.mjs';

test('jalaliMonth current and previous ranges',()=>{
  const now=new Date('2026-12-27T12:00:00+03:30'); // 1405/10/06
  assert.deepEqual(jalaliMonth(0,now),{from:'1405/10/01',to:'1405/10/30',year:1405,month:10});
  assert.deepEqual(jalaliMonth(-1,now),{from:'1405/09/01',to:'1405/09/30',year:1405,month:9});
  assert.deepEqual(jalaliMonth(-2,now),{from:'1405/08/01',to:'1405/08/30',year:1405,month:8});
});

test('lastWeek is Saturday to Friday',()=>{
  // Sunday 2026-12-27 Tehran: previous week Sat 1405/09/28 - Fri 1405/10/04
  assert.deepEqual(lastWeek(new Date('2026-12-27T12:00:00+03:30')),
    {from:'1405/09/28',to:'1405/10/04'});
});

test('summarize counts duty, leave, incomplete',()=>{
  const t=(h,m)=>({hour:String(h),minute:String(m)});
  const s=summarize([
    {shift_duty_time:t(6,0),present_time:t(6,0),absent_time:t(0,0),
     total_add_work_time:t(1,30),vacation_time:t(0,0),sick_leave_time:t(0,0),
     entrances:[{enter:'08:00',exit:'14:00'}]},
    {shift_duty_time:t(6,0),present_time:t(0,0),absent_time:t(6,0),
     total_add_work_time:t(0,0),vacation_time:t(6,0),sick_leave_time:t(0,0),
     entrances:[]},
    {shift_duty_time:t(6,0),present_time:t(3,0),absent_time:t(3,0),
     total_add_work_time:t(0,0),vacation_time:t(0,0),sick_leave_time:t(0,0),
     entrances:[{enter:'08:00',exit:null}]}
  ]);
  assert.deepEqual(s,{duty:3,present:540,absent:540,overtime:90,leave:1,incomplete:1});
});
