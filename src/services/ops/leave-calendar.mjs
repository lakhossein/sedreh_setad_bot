// Team leave calendar for the current Jalali month from Finto timesheets,
// sent to both managers on Bale. --dry prints counts only.
import {Finto} from '../../adapters/finto/client.mjs';
import {jalali,minutes} from '../../domain/attendance.mjs';
import {resolveTokens} from '../../runtime/credentials.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
import {escape,fa,faDate,heading,jalaliMonth,loadMapping,sections,sendManagers} from './ops-common.mjs';
export async function main(args=process.argv.slice(2)){
  const env=await resolveTokens(process.env);
  const map=loadMapping(env);
  const range=jalaliMonth(0);
  const members=map.members.filter(m=>m.finto_person_id);
  const records=await new Finto(env.FINTO_TOKEN).timesheet(range,members.map(m=>m.finto_person_id));
  const byId=new Map(records.map(r=>[r.person_id,r.timesheet]));
  const lines=[];
  for(const member of members){
    const dates=(byId.get(member.finto_person_id)??[])
      .filter(row=>(minutes(row.vacation_time)??0)+(minutes(row.sick_leave_time)??0)>0)
      .map(row=>jalali(new Date(row.date+'T12:00:00Z'))).sort();
    if(dates.length)lines.push(`• *${escape(member.name)}:* ${dates.map(faDate).join('، ')}`);
  }
  console.log(JSON.stringify({range,people:lines.length,dry:args.includes('--dry')}));
  if(args.includes('--dry'))return 0;
  const text=sections(heading(`تقویم مرخصی تیم — ${fa(range.year)}/${fa(String(range.month).padStart(2,'0'))}`),
    lines.length?lines.join('\n'):'مرخصی ثبت‌شده‌ای در این ماه نیست.');
  await sendManagers(env,text);
  return 0;
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
