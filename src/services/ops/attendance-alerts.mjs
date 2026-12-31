// Attendance alerts (staff-assistant prompt, section 8), joined with the
// confirmed Mizito mapping. Range: 1st of yesterday's Jalali month through
// yesterday (Tehran). Counts to stdout; rows to the private state file.
// - shortage: net shortfall (absent_time - total_add_work_time) over 2h on a
//   duty day, alerted to the person.
// - incomplete: a day whose entrance record has exactly one of enter/exit,
//   alerted to the person (missing-hours and exit-reminder cover the
//   no-entrance and still-open-today cases; dedupe lives in the cron state).
// - holidayWork: worked on a Friday or an official holiday
//   (row.holiday.is_holiday from Finto), alerted to the direct manager.
import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {Finto} from '../../adapters/finto/client.mjs';
import {jalali,minutes} from '../../domain/attendance.mjs';
import {resolveTokens} from '../../runtime/credentials.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
import {DAY,jalaliMonth,loadMapping} from './ops-common.mjs';

export function alertRows(members,records,range){
  const byId=new Map(records.map(r=>[r.person_id,r.timesheet]));
  const shortage=[],incomplete=[],holidayWork=[];
  for(const member of members){
    if(!member.finto_person_id)continue;
    for(const row of byId.get(member.finto_person_id)??[]){
      const date=jalali(new Date(row.date+'T12:00:00Z'));
      if(date<range.from||date>range.to)continue;
      const duty=minutes(row.shift_duty_time)??0;
      const absent=minutes(row.absent_time)??0;
      const overtime=minutes(row.total_add_work_time)??0;
      const leave=(minutes(row.vacation_time)??0)+(minutes(row.sick_leave_time)??0);
      if(duty>0&&leave<duty&&absent-overtime>120)
        shortage.push({mizito_name:member.name,date,net_minutes:absent-overtime});
      const entrances=row.entrances??[];
      if(entrances.some(e=>Boolean(e.enter)!==Boolean(e.exit)))
        incomplete.push({mizito_name:member.name,date,
          missing:entrances.some(e=>e.enter&&!e.exit)?'exit':'enter'});
      const friday=new Date(row.date+'T12:00:00Z').getUTCDay()===5;
      const holiday=row.holiday?.is_holiday===true;
      const enters=entrances.map(e=>e.enter).filter(Boolean).sort();
      if((friday||holiday)&&enters.length){
        const exits=entrances.map(e=>e.exit).filter(Boolean).sort();
        holidayWork.push({mizito_name:member.name,manager:member.manager??null,
          date,kind:friday?'friday':'holiday',
          holiday_text:holiday?(row.holiday.text??null):null,
          start:enters[0],end:exits.length?exits[exits.length-1]:null,
          total_minutes:minutes(row.present_time)??0});
      }
    }
  }
  const byDate=(a,b)=>a.date.localeCompare(b.date);
  return {shortage:shortage.sort(byDate),incomplete:incomplete.sort(byDate),
    holidayWork:holidayWork.sort(byDate)};
}

export async function main(){
  process.umask(0o077);
  const env=await resolveTokens(process.env,{need:['FINTO_TOKEN']});
  const map=loadMapping(env);
  const yesterday=jalali(new Date(Date.now()-DAY));
  const month=jalaliMonth(0,new Date(Date.now()-DAY));
  const range={from:month.from,to:yesterday};
  const members=map.members.filter(m=>m.finto_person_id);
  const records=await new Finto(env.FINTO_TOKEN)
    .timesheet(range,members.map(m=>m.finto_person_id));
  const rows=alertRows(members,records,range);
  writeFileSync(resolve(env.STATE_DIR,'attendance-alerts.json'),
    JSON.stringify({captured:new Date().toISOString(),range,...rows},null,1),{mode:0o600});
  console.log(JSON.stringify({range,shortage:rows.shortage.length,
    incomplete:rows.incomplete.length,holidayWork:rows.holidayWork.length}));
  return 0;
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
