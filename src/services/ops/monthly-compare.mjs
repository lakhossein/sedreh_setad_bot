// Previous Jalali month vs the month before, per unit: absence and
// overtime. Acts only on day 1 of the Jalali month unless --force.
// --dry prints counts only.
import {Finto} from '../../adapters/finto/client.mjs';
import {jalali} from '../../domain/attendance.mjs';
import {resolveTokens} from '../../runtime/credentials.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
import {escape,fa,heading,hm,jalaliMonth,label,loadMapping,sections,sendManagers,unitSummaries} from './ops-common.mjs';
const delta=(now,before)=>`${now>=before?'▲':'▼'} ${hm(Math.abs(now-before))}`;
export async function main(args=process.argv.slice(2)){
  const env=await resolveTokens(process.env);
  const day=Number(jalali(new Date()).split('/')[2]);
  if(day!==1&&!args.includes('--force')){console.log(JSON.stringify({skipped:true,day}));return 0;}
  const map=loadMapping(env);
  const prev=jalaliMonth(-1), before=jalaliMonth(-2);
  const finto=new Finto(env.FINTO_TOKEN);
  const [a,b]=await Promise.all([unitSummaries(finto,map,prev),unitSummaries(finto,map,before)]);
  console.log(JSON.stringify({prev,before,units:a.size,dry:args.includes('--dry')}));
  if(args.includes('--dry'))return 0;
  const monthLabel=r=>`${fa(r.year)}/${fa(String(r.month).padStart(2,'0'))}`;
  const lines=[heading(`مقایسهٔ ماهانهٔ ستاد — ${monthLabel(prev)} نسبت به ${monthLabel(before)}`)];
  for(const [unit,u] of a){
    const v=b.get(unit)??{absent:0,overtime:0,leave:0,incomplete:0};
    lines.push(`*زیرمجموعهٔ ${escape(unit)}*\n${label('کسری',hm(u.absent)+' ('+delta(u.absent,v.absent)+')')} | ${label('اضافه‌کاری',hm(u.overtime)+' ('+delta(u.overtime,v.overtime)+')')}\n${label('روز مرخصی',fa(u.leave)+' (قبل: '+fa(v.leave)+')')} | ${label('تردد ناقص',fa(u.incomplete)+' (قبل: '+fa(v.incomplete)+')')}`);
  }
  await sendManagers(env,sections(...lines));
  return 0;
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
