// Pending leave requests from the Finto API joined with the confirmed
// Mizito mapping (state/mizito-mapping.json). Counts to stdout; rows go to
// the private state file for the Mizito letter step.
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {Finto} from '../../adapters/finto/client.mjs';
import {jalali,minutes} from '../../domain/attendance.mjs';
import {resolveTokens} from '../../runtime/credentials.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
const DAY=86400000, fold=s=>String(s??'').normalize('NFKC').replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/[\u200c\s]+/g,' ').trim();
export async function main(){
  process.umask(0o077);
  const env=await resolveTokens(process.env,{need:['FINTO_TOKEN']});
  const map=JSON.parse(readFileSync(resolve(env.STATE_DIR,'mizito-mapping.json'),'utf8'));
  const excluded=new Set((map.excluded_finto??[]).map(x=>fold(x.name)));
  const finto=new Finto(env.FINTO_TOKEN);
  const now=Date.now();
  const range={from:jalali(new Date(now-30*DAY)),to:jalali(new Date(now+30*DAY))};
  const [configs,people,groups]=await Promise.all([finto.config(),finto.persons(false),finto.groups()]);
  const leaves=configs.filter(x=>x.category_enName==='vacation'&&fold(x.category_name)==='مرخصی');
  if(leaves.length!==1)throw new Error('unverified-leave-types');
  const types=[...new Set(leaves[0].category_items.flatMap(i=>[i.enName,...(i.configs??[]).filter(x=>x.is_active===true).map(x=>x.enName)]))];
  const codes=[...new Set(people.map(p=>String(p.personnel_code??'')).filter(Boolean))];
  const rs=await finto.requests(range,types,groups.map(g=>g.id),codes);
  const rows=rs.filter(r=>[0,'0'].includes(r.status)).map(r=>{
    const name=fold([r.person?.first_name,r.person?.last_name].filter(Boolean).join(' '));
    const member=map.members.find(m=>m.finto_person_id===r.person?.id);
    return {id:r.id,title:r.title,from:r.from_date,to:r.to_date,person:name,
      personnel_code:String(r.person?.personnel_code??''),
      mizito_name:member?.name??null,manager:member?.manager??null,
      excluded:excluded.has(name)};
  }).filter(r=>!r.excluded);
  // Conflict warning: same-unit members with approved vacation (timesheet)
  // or another pending leave overlapping this request's range.
  const day=s=>String(s??'').slice(0,10).replaceAll('-','/');
  const overlaps=(a,b,c,d)=>day(a)<=day(d)&&day(c)<=day(b);
  const members=map.members.filter(m=>m.finto_person_id);
  const records=rows.length?await finto.timesheet(range,members.map(m=>m.finto_person_id)):[];
  const byId=new Map(records.map(r=>[r.person_id,r.timesheet]));
  for(const row of rows){
    row.conflicts=[];
    if(!row.manager)continue;
    for(const member of members){
      if(member.name===row.mizito_name||(member.manager??member.name)!==(row.manager))continue;
      const approved=(byId.get(member.finto_person_id)??[]).some(t=>
        (minutes(t.vacation_time)??0)>0&&overlaps(row.from,row.to,
          jalali(new Date(t.date+'T12:00:00Z')),jalali(new Date(t.date+'T12:00:00Z'))));
      const pending=rows.some(o=>o!==row&&o.mizito_name===member.name&&overlaps(row.from,row.to,o.from,o.to));
      if(approved||pending)row.conflicts.push(member.name);
    }
  }
  writeFileSync(resolve(env.STATE_DIR,'leave-pending.json'),
    JSON.stringify({captured:new Date().toISOString(),range,rows},null,1),{mode:0o600});
  console.log(JSON.stringify({range,pending:rows.length,
    routable:rows.filter(r=>r.mizito_name&&r.manager).length}));
  return 0;
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
