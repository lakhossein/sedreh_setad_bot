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

import {alertRows} from '../src/services/ops/attendance-alerts.mjs';

test('alertRows: net shortage over 2h, incomplete punch, Friday/holiday work',()=>{
  const t=(h,m)=>({hour:String(h),minute:String(m)});
  const base={shift_duty_time:t(8,0),absent_time:t(0,0),total_add_work_time:t(0,0),
    vacation_time:t(0,0),sick_leave_time:t(0,0),present_time:t(8,0),
    holiday:{is_holiday:false,text:null},entrances:[{enter:'08:00',exit:'16:00'}]};
  // 2026-12-25 is a Friday; 2026-12-28 Monday; 2026-12-29 Tuesday.
  const rows=[
    {...base,date:'2026-12-28',absent_time:t(3,30),total_add_work_time:t(1,0)}, // net 150 -> shortage
    {...base,date:'2026-12-29',absent_time:t(3,0),total_add_work_time:t(1,0)},  // net 120 -> no
    {...base,date:'2026-12-30',absent_time:t(8,0),vacation_time:t(8,0)},        // full leave -> no
    {...base,date:'2026-12-31',entrances:[{enter:'08:00',exit:null}]},          // incomplete exit
    {...base,date:'2026-12-25',present_time:t(4,0),
      entrances:[{enter:'09:00',exit:'13:00'}]},                                // Friday work
    {...base,date:'2027-01-01',holiday:{is_holiday:true,text:'تعطیل رسمی'},
      present_time:t(2,0),entrances:[{enter:'10:00',exit:'12:00'}]}            // holiday work (also Friday)
  ];
  const members=[{name:'الف',manager:'مدیر',finto_person_id:'p1'},
    {name:'بدون فینتو',manager:'مدیر',finto_person_id:null}];
  const out=alertRows(members,[{person_id:'p1',timesheet:rows}],
    {from:'1405/10/01',to:'1405/10/31'});
  assert.equal(out.shortage.length,1);
  assert.equal(out.shortage[0].net_minutes,150);
  assert.deepEqual(out.incomplete.map(r=>r.missing),['exit']);
  assert.equal(out.holidayWork.length,2);
  assert.deepEqual(out.holidayWork.map(r=>[r.kind,r.start,r.end,r.total_minutes,r.manager]),
    [['friday','09:00','13:00',240,'مدیر'],['friday','10:00','12:00',120,'مدیر']]);
  assert.equal(out.holidayWork[1].holiday_text,'تعطیل رسمی');
});

import {healthReport,appendHealthHistory,readHealthHistory,
  summarizeHealthHistory,formatHealthSummaryFa} from '../src/services/ops/health-check.mjs';
import {readFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('healthReport names failed parts and health check sends no Bale alert',()=>{
  assert.deepEqual(healthReport({bot:true,finto:true,bale:true}),
    {ok:true,checks:{bot:true,finto:true,bale:true},failed:[]});
  assert.deepEqual(healthReport({bot:false,finto:true,bale:false}).failed,
    ['ربات بله','API بله']);
  assert.equal(healthReport({bot:true,finto:false,bale:true}).ok,false);
  const src=readFileSync(new URL('../src/services/ops/health-check.mjs',import.meta.url),'utf8');
  assert.ok(!src.includes('sendManagers'),'health check must not message managers in Bale');
});

test('health history appends, prunes past 14 days and summarizes 24h',()=>{
  const dir=mkdtempSync(join(tmpdir(),'health-'));
  const now=new Date('2026-12-31T09:00:00+03:30');
  const ok=healthReport({bot:true,finto:true,bale:true});
  const bad=healthReport({bot:false,finto:true,bale:false});
  appendHealthHistory(dir,ok,new Date(now.getTime()-15*24*3600000)); // pruned later
  appendHealthHistory(dir,ok,new Date('2026-12-30T10:00:00+03:30'));
  appendHealthHistory(dir,bad,new Date('2026-12-31T02:00:00+03:30'));
  appendHealthHistory(dir,bad,new Date('2026-12-31T03:00:00+03:30'));
  appendHealthHistory(dir,ok,new Date('2026-12-31T04:00:00+03:30'));
  const entries=readHealthHistory(dir);
  assert.equal(entries.length,4);
  const s=summarizeHealthHistory(entries,now);
  assert.equal(s.checks,4);
  assert.equal(s.failures,2);
  assert.deepEqual(s.parts,{'ربات بله':2,'API بله':2});
  assert.equal(s.ranges.length,1);
  assert.deepEqual(s.ranges[0].failed,['ربات بله','API بله']);
  assert.ok(formatHealthSummaryFa(s).includes('2 خرابی'));
  assert.equal(formatHealthSummaryFa(summarizeHealthHistory(
    [{at:now.toISOString(),ok:true,checks:{},failed:[]}],now)),
    'سلامت ۲۴ ساعت گذشته: همه بررسی‌ها سالم.');
});
