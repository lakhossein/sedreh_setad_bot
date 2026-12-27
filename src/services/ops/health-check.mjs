// Health check: bot listener freshness, Finto API, Bale API. Alerts both
// managers on failure and on recovery, once per transition.
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {Finto} from '../../adapters/finto/client.mjs';
import {Bale} from '../../adapters/bale/client.mjs';
import {resolveTokens} from '../../runtime/credentials.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
import {heading,sendManagers} from './ops-common.mjs';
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
  const ok=Object.values(checks).every(Boolean);
  const statePath=resolve(env.STATE_DIR,'health-state.json');
  let prev=null;try{prev=JSON.parse(readFileSync(statePath,'utf8'));}catch{}
  console.log(JSON.stringify({ok,checks}));
  if(prev&&prev.ok!==ok){
    const names={bot:'ربات بله',finto:'فینتو',bale:'API بله'};
    const bad=Object.entries(checks).filter(([,v])=>!v).map(([k])=>names[k]);
    await sendManagers(env,ok?'✅ '+heading('سامانهٔ ستاد سدره دوباره سالم است.'):
      '⚠️ '+heading('هشدار سلامت ستاد سدره:')+' '+bad.join('، ')+' در دسترس نیست.');
  }
  writeFileSync(statePath,JSON.stringify({ok,checks,at:new Date().toISOString()}),{mode:0o600});
  return ok?0:1;
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
