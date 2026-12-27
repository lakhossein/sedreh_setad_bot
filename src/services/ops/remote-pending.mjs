// Pending remote-work (دورکاری) requests: Finto has no dedicated category,
// so any pending request whose title mentions دورکار is routed like leave.
// Counts to stdout; rows to the private state file.
import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {Finto} from '../../adapters/finto/client.mjs';
import {jalali} from '../../domain/attendance.mjs';
import {resolveTokens} from '../../runtime/credentials.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
import {DAY,loadMapping} from './ops-common.mjs';
const fold=s=>String(s??'').normalize('NFKC').replace(/[يى]/g,'ی').replace(/ك/g,'ک').replace(/[\u200c\s]+/g,' ').trim();
export async function main(){
  process.umask(0o077);
  const env=await resolveTokens(process.env,{need:['FINTO_TOKEN']});
  const map=loadMapping(env);
  const excluded=new Set((map.excluded_finto??[]).map(x=>fold(x.name)));
  const finto=new Finto(env.FINTO_TOKEN);
  const now=Date.now();
  const range={from:jalali(new Date(now-30*DAY)),to:jalali(new Date(now+30*DAY))};
  const [configs,people,groups]=await Promise.all([finto.config(),finto.persons(false),finto.groups()]);
  const types=[...new Set(configs.flatMap(c=>(c.category_items??[]).map(i=>i.enName)))];
  const codes=[...new Set(people.map(p=>String(p.personnel_code??'')).filter(Boolean))];
  const rs=await finto.requests(range,types,groups.map(g=>g.id),codes);
  const rows=rs.filter(r=>[0,'0'].includes(r.status)&&fold(r.title).includes('دورکار')).map(r=>{
    const name=fold([r.person?.first_name,r.person?.last_name].filter(Boolean).join(' '));
    const member=map.members.find(m=>m.finto_person_id===r.person?.id);
    return {id:r.id,title:r.title,from:r.from_date,to:r.to_date,person:name,
      personnel_code:String(r.person?.personnel_code??''),
      mizito_name:member?.name??null,manager:member?.manager??null,excluded:excluded.has(name)};
  }).filter(r=>!r.excluded);
  writeFileSync(resolve(env.STATE_DIR,'remote-pending.json'),
    JSON.stringify({captured:new Date().toISOString(),range,rows},null,1),{mode:0o600});
  console.log(JSON.stringify({range,pending:rows.length,
    routable:rows.filter(r=>r.mizito_name&&r.manager).length}));
  return 0;
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
