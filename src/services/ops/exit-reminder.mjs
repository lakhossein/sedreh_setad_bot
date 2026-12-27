// People who entered today but have no exit yet, joined with the Mizito
// mapping. Counts to stdout; rows to the private state file.
import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {Finto} from '../../adapters/finto/client.mjs';
import {jalali} from '../../domain/attendance.mjs';
import {resolveTokens} from '../../runtime/credentials.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
import {loadMapping} from './ops-common.mjs';
export async function main(){
  process.umask(0o077);
  const env=await resolveTokens(process.env,{need:['FINTO_TOKEN']});
  const map=loadMapping(env);
  const today=jalali(new Date());
  const members=map.members.filter(m=>m.finto_person_id);
  const records=await new Finto(env.FINTO_TOKEN).timesheet({from:today,to:today},members.map(m=>m.finto_person_id));
  const byId=new Map(records.map(r=>[r.person_id,r.timesheet]));
  const rows=[];
  for(const member of members){
    const open=(byId.get(member.finto_person_id)??[]).some(row=>
      (row.entrances??[]).some(e=>e.enter&&!e.exit));
    if(open)rows.push({mizito_name:member.name,date:today});
  }
  writeFileSync(resolve(env.STATE_DIR,'exit-reminder.json'),
    JSON.stringify({captured:new Date().toISOString(),date:today,rows},null,1),{mode:0o600});
  console.log(JSON.stringify({date:today,open:rows.length}));
  return 0;
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
