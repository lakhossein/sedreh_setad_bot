// Days with a shift duty but no entrance record and no vacation/mission,
// last 31 days through yesterday, joined with the confirmed Mizito mapping.
// Counts to stdout; rows to the private state file for the reminder step.
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {Finto} from '../../adapters/finto/client.mjs';
import {jalali,minutes} from '../../domain/attendance.mjs';
import {resolveTokens} from '../../runtime/credentials.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
const DAY=86400000;
export async function main(){
  process.umask(0o077);
  const env=await resolveTokens(process.env,{need:['FINTO_TOKEN']});
  const map=JSON.parse(readFileSync(resolve(env.STATE_DIR,'mizito-mapping.json'),'utf8'));
  const finto=new Finto(env.FINTO_TOKEN);
  const now=Date.now();
  const range={from:jalali(new Date(now-31*DAY)),to:jalali(new Date(now-DAY))};
  const people=(await finto.persons(true)).filter(p=>p.is_active===true);
  const records=await finto.timesheet(range,people.map(p=>p.id));
  const byId=new Map(records.map(r=>[r.person_id,r.timesheet]));
  const rows=[];
  for(const member of map.members){
    if(!member.finto_person_id)continue;
    const dates=[];
    for(const row of byId.get(member.finto_person_id)??[]){
      const duty=minutes(row.shift_duty_time)??0;
      const vac=(minutes(row.vacation_time)??0)+(minutes(row.sick_leave_time)??0)+(minutes(row.mission_time)??0);
      if(duty>0&&vac===0&&!(row.entrances??[]).length)
        dates.push(jalali(new Date(row.date+'T12:00:00Z')));
    }
    if(dates.length)rows.push({mizito_name:member.name,dates:dates.sort()});
  }
  writeFileSync(resolve(env.STATE_DIR,'missing-hours.json'),
    JSON.stringify({captured:new Date().toISOString(),range,rows},null,1),{mode:0o600});
  console.log(JSON.stringify({range,people:rows.length,days:rows.reduce((n,r)=>n+r.dates.length,0)}));
  return 0;
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
