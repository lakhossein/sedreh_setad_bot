// Health check: bot listener freshness, Finto API, Bale API. Every run is
// appended to a durable history log in state; failures are never announced
// instantly — neither in Bale nor in chat (owner decision 1405/10/10). The
// daily 09:00 cron prints the aggregated last-24h summary in chat instead
// (`node health-check.mjs summary`).
import {readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {Finto} from '../../adapters/finto/client.mjs';
import {Bale} from '../../adapters/bale/client.mjs';
import {resolveTokens} from '../../runtime/credentials.mjs';
import {isEntryPoint} from '../../runtime/entrypoint.mjs';
const NAMES={bot:'ربات بله',finto:'فینتو',bale:'API بله'};
export const HEALTH_HISTORY_FILE='health-history.jsonl';
export const HEALTH_RETENTION_MS=14*24*60*60000;
export function healthReport(checks){
  const failed=Object.entries(checks).filter(([,v])=>!v).map(([k])=>NAMES[k]??k);
  return {ok:failed.length===0,checks,failed};
}
export function readHealthHistory(stateDir){
  try{
    return readFileSync(resolve(stateDir,HEALTH_HISTORY_FILE),'utf8')
      .split('\n').filter(Boolean).map(line=>{try{return JSON.parse(line);}catch{return null;}})
      .filter(e=>e&&Number.isFinite(Date.parse(e.at)));
  }catch{return [];}
}
export function appendHealthHistory(stateDir,report,now=new Date()){
  const cutoff=now.getTime()-HEALTH_RETENTION_MS;
  const entries=readHealthHistory(stateDir).filter(e=>Date.parse(e.at)>=cutoff);
  entries.push({at:now.toISOString(),ok:report.ok,checks:report.checks,failed:report.failed});
  writeFileSync(resolve(stateDir,HEALTH_HISTORY_FILE),
    entries.map(e=>JSON.stringify(e)).join('\n')+'\n',{mode:0o600});
  return entries;
}
export function summarizeHealthHistory(entries,now=new Date(),windowMs=24*60*60000){
  const from=now.getTime()-windowMs;
  const rows=entries.filter(e=>Date.parse(e.at)>=from&&Date.parse(e.at)<=now.getTime())
    .sort((a,b)=>Date.parse(a.at)-Date.parse(b.at));
  const bad=rows.filter(e=>!e.ok);
  const parts={};
  for(const e of bad)for(const p of e.failed??[])parts[p]=(parts[p]??0)+1;
  const ranges=[];
  let open=null;
  for(const e of rows){
    if(!e.ok){
      if(!open)open={from:e.at,to:e.at,failed:new Set(e.failed??[])};
      else{open.to=e.at;for(const p of e.failed??[])open.failed.add(p);}
    }else if(open){open.to=e.at;ranges.push(open);open=null;}
  }
  if(open)ranges.push(open);
  return {checks:rows.length,failures:bad.length,parts,
    ranges:ranges.map(r=>({from:r.from,to:r.to,failed:[...r.failed]}))};
}
const tehranTime=iso=>new Intl.DateTimeFormat('fa-IR',
  {timeZone:'Asia/Tehran',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(iso));
export function formatHealthSummaryFa(summary){
  if(summary.checks===0)return 'سلامت ۲۴ ساعت گذشته: بررسی ثبت‌شده‌ای نیست.';
  if(summary.failures===0)return 'سلامت ۲۴ ساعت گذشته: همه بررسی‌ها سالم.';
  const parts=Object.entries(summary.parts).map(([p,n])=>`${p} (${n} بررسی)`).join('، ');
  const ranges=summary.ranges.map(r=>
    `${tehranTime(r.from)} تا ${tehranTime(r.to)}: ${r.failed.join('، ')}`).join('؛ ');
  return `سلامت ۲۴ ساعت گذشته: ${summary.checks} بررسی، ${summary.failures} خرابی — ${parts}. بازه‌های خرابی: ${ranges}.`;
}
export async function main(argv=process.argv.slice(2)){
  process.umask(0o077);
  const env=await resolveTokens(process.env);
  if(argv.includes('summary')){
    const summary=summarizeHealthHistory(readHealthHistory(env.STATE_DIR));
    console.log(JSON.stringify({...summary,text:formatHealthSummaryFa(summary)}));
    return 0;
  }
  const checks={};
  try{
    const h=JSON.parse(readFileSync(resolve(env.STATE_DIR,'listener-health.json'),'utf8'));
    checks.bot=h.state==='polling'&&Date.now()-h.observed<5*60000;
  }catch{checks.bot=false;}
  try{checks.finto=(await new Finto(env.FINTO_TOKEN).persons(true)).length>0;}catch{checks.finto=false;}
  try{checks.bale=Boolean((await new Bale(env.BALE_TOKEN).me())?.id);}catch{checks.bale=false;}
  const report=healthReport(checks);
  const now=new Date();
  console.log(JSON.stringify(report));
  writeFileSync(resolve(env.STATE_DIR,'health-state.json'),
    JSON.stringify({...report,at:now.toISOString()}),{mode:0o600});
  appendHealthHistory(env.STATE_DIR,report,now);
  return report.ok?0:1;
}
if(isEntryPoint(import.meta.url))process.exitCode=await main();
