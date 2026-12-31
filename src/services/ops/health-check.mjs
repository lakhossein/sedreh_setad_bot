// Health check: bot listener freshness, Finto API, Bale API. Records the
// result in state and prints it for the cron; never messages the managers
// in Bale (owner decision 1405/10/10) — the cron reports in chat instead.
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {Finto} from '../../adapters/finto/client.mjs';
import {Bale} from '../../adapters/bale/client.mjs';
import {resolveTokens} from '../../runtime/credentials.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
const NAMES={bot:'ربات بله',finto:'فینتو',bale:'API بله'};
export function healthReport(checks){
  const failed=Object.entries(checks).filter(([,v])=>!v).map(([k])=>NAMES[k]??k);
  return {ok:failed.length===0,checks,failed};
}
export async function main(){
  process.umask(0o077);
  const env=await resolveTokens(process.env);
  const checks={};
  try{
    const h=JSON.parse(readFileSync(resolve(env.STATE_DIR,'listener-health.json'),'utf8'));
    checks.bot=h.state==='polling'&&Date.now()-h.observed<5*60000;
  }catch{checks.bot=false;}
  try{checks.finto=(await new Finto(env.FINTO_TOKEN).persons(true)).length>0;}catch{checks.finto=false;}
  try{checks.bale=Boolean((await new Bale(env.BALE_TOKEN).me())?.id);}catch{checks.bale=false;}
  const report=healthReport(checks);
  console.log(JSON.stringify(report));
  writeFileSync(resolve(env.STATE_DIR,'health-state.json'),
    JSON.stringify({...report,at:new Date().toISOString()}),{mode:0o600});
  return report.ok?0:1;
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
