// Weekly Sedreh HQ summary (last Saturday-Friday, Tehran) per unit,
// sent to both managers on Bale. --dry prints counts only.
import {Finto} from '../../adapters/finto/client.mjs';
import {jalali} from '../../domain/attendance.mjs';
import {resolveTokens} from '../../runtime/credentials.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
import {DAY,escape,fa,faDate,heading,hm,label,loadMapping,sections,sendManagers,unitSummaries} from './ops-common.mjs';
export function lastWeek(now=new Date()){
  const tehran=new Date(now.toLocaleString('en-US',{timeZone:'Asia/Tehran'}));
  const sinceSaturday=(tehran.getDay()+1)%7; // Sat=0 ... Fri=6
  const friday=new Date(now-(sinceSaturday+1)*DAY);
  const saturday=new Date(friday-6*DAY);
  return {from:jalali(saturday),to:jalali(friday)};
}
export async function main(args=process.argv.slice(2)){
  const env=await resolveTokens(process.env);
  const map=loadMapping(env);
  const range=lastWeek();
  const units=await unitSummaries(new Finto(env.FINTO_TOKEN),map,range);
  console.log(JSON.stringify({range,units:units.size,dry:args.includes('--dry')}));
  if(args.includes('--dry'))return 0;
  const lines=[heading(`گزارش هفتگی ستاد — ${faDate(range.from)} تا ${faDate(range.to)}`)];
  for(const [unit,u] of units)
    lines.push(`*زیرمجموعهٔ ${escape(unit)}* (${fa(u.people)} نفر)\n${label('روز کاری',fa(u.duty))} | ${label('حضور',hm(u.present))} | ${label('کسری',hm(u.absent))} | ${label('اضافه‌کاری',hm(u.overtime))}\n${label('روز مرخصی',fa(u.leave))} | ${label('تردد ناقص',fa(u.incomplete))}`);
  await sendManagers(env,sections(...lines));
  return 0;
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
