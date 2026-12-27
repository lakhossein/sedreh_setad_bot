// Daily incomplete-attendance report: a day counts when an entrance record
// has exactly one of enter/exit. Range is the 1st of the current Jalali
// month through yesterday (Tehran). Writes the bot's incomplete snapshot
// and sends the report to every manager on Bale. --dry prints counts only.
import {Finto} from '../../adapters/finto/client.mjs';
import {Bale} from '../../adapters/bale/client.mjs';
import {SnapshotStore} from '../../adapters/storage/snapshots.mjs';
import {jalali,dateValue} from '../../domain/attendance.mjs';
import {incompleteView} from '../../app/ready-reports.mjs';
import {resolveTokens} from '../../runtime/credentials.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';

const DAY=86400000;
export function incompletePeople(people,records,range){
  const byId=new Map(records.map(r=>[r.person_id,r.timesheet]));
  const out=[];
  for(const p of people){
    const rows=byId.get(p.id);if(!rows)throw new Error('report-missing');
    const dates=[];
    for(const row of rows){
      const date=jalali(new Date(row.date+'T12:00:00Z'));
      if(date<range.from||date>range.to)continue;
      const bad=(row.entrances??[]).some(e=>Boolean(e.enter)!==Boolean(e.exit));
      if(bad)dates.push(date);
    }
    if(dates.length)out.push({name:(p.first_name+' '+p.last_name).slice(0,115),dates:dates.sort()});
  }
  return out;
}

export async function main(args=process.argv.slice(2)){
  process.umask(0o077);
  const env=await resolveTokens(process.env);
  const today=jalali(new Date());
  const to=jalali(new Date(dateValue(today)[1]-DAY));
  const range={from:to.slice(0,8)+'01',to};
  const finto=new Finto(env.FINTO_TOKEN);
  const people=(await finto.persons(true)).filter(p=>p.is_active===true);
  const records=await finto.timesheet(range,people.map(p=>p.id));
  const found=incompletePeople(people,records,range);
  const captured=Date.now();
  console.log(JSON.stringify({range,people:found.length,
    days:found.reduce((n,p)=>n+p.dates.length,0),dry:args.includes('--dry')}));
  if(args.includes('--dry'))return 0;
  const store=new SnapshotStore(env.STATE_DIR);
  try{store.put('incomplete','latest',range,{people:found},captured);}finally{store.close();}
  const view=incompleteView({range,captured,data:{people:found}});
  const bale=new Bale(env.BALE_TOKEN);
  const managers=[...new Set([env.BALE_OWNER_ID,...(env.BALE_MANAGER_IDS??'').split(',').map(x=>x.trim()).filter(Boolean)])];
  for(const manager of managers)for(const part of view.parts)await bale.send(manager,part);
  return 0;
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
