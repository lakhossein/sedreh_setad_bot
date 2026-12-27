// Lists currently eligible manual-attendance (entrance) requests from the
// Finto API using the bot's own verified classification. Counts go to stdout;
// the candidate rows (id/title/personnel code) go to a private state file
// for the browser approval step. Never prints personnel names.
import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {Finto} from '../../adapters/finto/client.mjs';
import {shortWindow,workTypes,classify} from '../../domain/attendance.mjs';
import {resolveTokens} from '../../runtime/credentials.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';

export async function candidates(env=process.env,now=new Date()){
  const range=shortWindow(now,31);
  const finto=new Finto(env.FINTO_TOKEN);
  const [cat,people,groups]=await Promise.all([finto.config(),finto.persons(true),finto.groups()]);
  const enabled=workTypes(cat,['entrance']);
  const codes=new Set(people.filter(p=>p.is_active===true&&p.personnel_code).map(p=>String(p.personnel_code)));
  const gids=groups.map(g=>g.id);
  const out=[];let total=0,skipped=0;
  for(const type of enabled){
    const rs=codes.size?await finto.requests(range,type.code,gids,[...codes]):[];
    total+=rs.length;
    const {eligible,skipped:ignored}=classify(rs,type,codes);
    skipped+=ignored.length;
    for(const r of eligible)out.push({id:r.id,title:r.title,personnel_code:String(r.person.personnel_code)});
  }
  return {range,total,skipped,candidates:out};
}

export async function main(){
  process.umask(0o077);
  const env=await resolveTokens(process.env,{need:['FINTO_TOKEN']});
  const result=await candidates(env);
  if(env.STATE_DIR)writeFileSync(resolve(env.STATE_DIR,'approval-candidates.json'),
    JSON.stringify({captured:new Date().toISOString(),...result}),{mode:0o600});
  console.log(JSON.stringify({range:result.range,total:result.total,
    eligible:result.candidates.length,skipped:result.skipped}));
  return 0;
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
