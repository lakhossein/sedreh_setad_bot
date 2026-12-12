import { createHash } from 'node:crypto';
import { constants, fstatSync, openSync,closeSync,readFileSync,writeFileSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SnapshotStore } from '../adapters/storage/snapshots.mjs';
import { PersonnelRoster, officialPersonnel } from '../adapters/storage/personnel-roster.mjs';
import { OriginalExports, gregorian } from '../adapters/finto/original-exports.mjs';
import { installOfficialRows, requirePrivateDirectory, bootstrapOfficialReports } from '../services/exports/bootstrap.mjs';
import { isEntryPoint } from '../runtime/entrypoint.mjs';
import { validRange } from '../domain/report-range.mjs';
import { lockState } from '../runtime/state-guard.mjs';

const MIGRATION='001-finto-baseline';
const URL='https://attendance.finto.ir/incomplete-entrance-report';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

function readPrivate(path,max=13_000_000) {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const st=fstatSync(fd);
    if(!st.isFile()||(st.mode&0o077)||st.size<2||st.size>max)throw new Error('invalid-private-input');
    const bytes=readFileSync(fd);
    if(bytes.length!==st.size)throw new Error('private-input-changed');
    return bytes;
  } finally {closeSync(fd);}
}
function captured(stamp,now) {
  if(!Number.isSafeInteger(stamp)||stamp<=0||stamp>now+60_000)throw new Error('invalid-capture-time');
  return stamp;
}
function validatedRoster(roster,now) {
  const people=officialPersonnel(roster?.people);
  return {captured:captured(roster.captured,now),people};
}
function validateIncomplete(doc,roster,now) {
  const period=validRange(doc?.period), url=new globalThis.URL(doc.source), expected=new Map(roster.people.map(p=>[p.id,p.name]));
  if(doc.complete!==true||url.origin+url.pathname!==URL||url.username||url.password||
     url.searchParams.get('from')!==gregorian(period.from)||url.searchParams.get('to')!==gregorian(period.to)||
     url.searchParams.get('persons')!=='[]'||url.searchParams.get('groups')!=='[]'||
     !Array.isArray(doc.people)||doc.people.length>150)throw new Error('incomplete-attendance-scope');
  const used=new Set();
  const people=doc.people.map(p=>{
    if(!expected.has(p.id)||expected.get(p.id)!==p.name||used.has(p.id)||!Array.isArray(p.dates)||!p.dates.length||p.dates.length>31)
      throw new Error('unknown-person-or-duplicate-date-list');
    used.add(p.id);
    const dates=[...new Set(p.dates.map(day=>validRange({from:day,to:day}).from))].sort();
    if(dates.some(d=>d<period.from||d>period.to))throw new Error('incomplete-date-outside-period');
    return {id:p.id,name:p.name,dates};
  });
  return {kind:'incomplete',key:'latest',range:period,captured:captured(doc.captured,now),data:{people}};
}
function currentBundles(stateDir) {
  const db=new DatabaseSync(resolve(stateDir,'snapshots.sqlite'),{readOnly:true});
  try {
    const hours=db.prepare("SELECT * FROM snapshots WHERE kind='hours' AND k='rolling'").get();
    const leave=db.prepare("SELECT * FROM snapshots WHERE kind='leave' AND k IN ('browser','auto') ORDER BY captured DESC LIMIT 1").get();
    const approved=db.prepare("SELECT * FROM snapshots WHERE kind='approval' AND k='recent'").get();
    return [hours,leave,approved].map(row=>{
      if(!row)throw new Error('operational-snapshot-missing');
      return {kind:row.kind,key:row.k,range:row.from_date?{from:row.from_date,to:row.to_date}:null,captured:row.captured,data:JSON.parse(row.data)};
    });
  } finally {db.close();}
}
function validateSummaries(records,now) {
  if(!Array.isArray(records)||records.length!==4||new Set(records.map(r=>r.kind)).size!==4)throw new Error('complete-summary-set-required');
  for(const s of records) {
    captured(s.captured,now);
    if(s.range)validRange(s.range);
    if(s.kind==='hours'&&s.key==='rolling'&&s.range&&Array.isArray(s.data)&&s.data.length>0)continue;
    if(s.kind==='leave'&&['browser','auto'].includes(s.key)&&Array.isArray(s.data?.items)&&s.data.count===s.data.items.length)continue;
    if(s.kind==='approval'&&s.key==='recent'&&typeof s.data?.text==='string'&&s.data.text.length>0&&s.data.text.length<=3000)continue;
    if(s.kind==='incomplete'&&s.key==='latest'&&s.range&&Array.isArray(s.data?.people))continue;
    throw new Error('invalid-summary-entry');
  }
}
const readJson=(dir,file,max)=>JSON.parse(readPrivate(resolve(dir,file),max));

export async function prepareBaseline({stateDir,bundle,inputs,now=Date.now}) {
  for(const dir of [stateDir,bundle,inputs])requirePrivateDirectory(dir);
  const privateRoster=readJson(inputs,'roster.json',700_000);
  const people=validatedRoster(privateRoster,now());
  const proof=readJson(inputs,'native-proofs.json',500_000);
  const summaries=[...currentBundles(stateDir),validateIncomplete(readJson(inputs,'incomplete-proof.json',500_000),people,now())];
  validateSummaries(summaries,now());
  await bootstrapOfficialReports({stateDir:bundle,batch:proof,people:privateRoster.people,now});
  let stage;
  try {
    stage=new OriginalExports(bundle,{now});
    const verified=['files','catalog_files'].flatMap(table=>stage.db.prepare('SELECT * FROM '+table).all().map(row=>({table,row})));
    const document={schema:1,migration:MIGRATION,roster:privateRoster,summaries,verified};
    const bytes=Buffer.from(JSON.stringify(document));
    const out=resolve(bundle,'manifest.json'), temp=out+'.next';
    writeFileSync(temp,bytes,{flag:'wx',mode:0o600,flush:true});
    renameSync(temp,out);
    return {ready:verified.length,summaries:summaries.length,people:people.people.length,digest:sha(bytes)};
  } finally {stage?.close();}
}
export async function migrateBaseline({stateDir,bundle,expectedDigest,now=Date.now}) {
  requirePrivateDirectory(stateDir);
  requirePrivateDirectory(bundle);
  const bytes=readPrivate(resolve(bundle,'manifest.json'));
  const digest=sha(bytes);
  if(!/^[a-f0-9]{64}$/.test(expectedDigest??'')||expectedDigest!==digest)throw new Error('private-baseline-digest-mismatch');
  const manifest=JSON.parse(bytes);
  if(manifest?.schema!==1||manifest.migration!==MIGRATION)throw new Error('wrong-migration');
  const {captured:at}=validatedRoster(manifest.roster,now());
  validateSummaries(manifest.summaries,now());
  let db, roster, fence;
  try {
    fence=lockState(stateDir,{create:true,exclusive:true});
    db=new SnapshotStore(stateDir,{now});
    db.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, digest TEXT NOT NULL, applied INTEGER NOT NULL)');
    const previous=db.db.prepare('SELECT digest FROM schema_migrations WHERE name=?').get(MIGRATION);
    if(previous) {
      if(previous.digest!==digest)throw new Error('different-baseline-already-applied');
      return {migration:MIGRATION,alreadyApplied:true,requestRowsCreated:0};
    }
    installOfficialRows(stateDir,resolve(bundle,'original-exports'),manifest.verified,{now});
    roster=new PersonnelRoster(stateDir,{now:()=>at,busyMs:4000});
    await roster.refresh({persons:async()=>manifest.roster.people});
    db.db.exec('BEGIN IMMEDIATE');
    try {
      for(const summary of manifest.summaries)db.put(summary.kind,summary.key,summary.range,summary.data,summary.captured);
      db.db.prepare('INSERT INTO schema_migrations VALUES(?,?,?)').run(MIGRATION,digest,now());
      db.db.exec('COMMIT');
    } catch (e) {db.db.exec('ROLLBACK');throw e;}
    return {migration:MIGRATION,alreadyApplied:false,requestRowsCreated:0};
  } finally {try{roster?.close();db?.close();}finally{fence?.release();}}
}
export async function cli({env=process.env,args=process.argv.slice(2),io=console}={}) {
  process.umask(0o077);
  const [action,bundle,third]=args;
  try {
    if (args.length!==3||!env.STATE_DIR)throw new Error('migration-args');
    const result=action==='prepare'?await prepareBaseline({stateDir:env.STATE_DIR,bundle,inputs:third}):
      action==='apply'?await migrateBaseline({stateDir:env.STATE_DIR,bundle,expectedDigest:third}):null;
    if(!result)throw new Error('migration-command');
    io.log(JSON.stringify(result));return 0;
  } catch {io.error('Private Finto baseline migration did not complete; do not start the new release.');return 1;}
}
if(isEntryPoint(import.meta.url))process.exitCode=await cli();
