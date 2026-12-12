import { createHash } from 'node:crypto';
import { constants, lstatSync, mkdtempSync, openSync, readFileSync, closeSync, writeFileSync, fsyncSync, linkSync, unlinkSync, rmSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { reports, selectReport } from '../../domain/report-catalog.mjs';
import { OriginalExports } from '../../adapters/finto/original-exports.mjs';
import { Finto } from '../../adapters/finto/client.mjs';
import { reportWorker } from '../../runtime/locations.mjs';
import { runJsonWorker } from '../../runtime/json-worker.mjs';
import { isEntryPoint } from '../../runtime/entrypoint.mjs';

export const KINDS = Object.freeze(['attendance', ...Object.keys(reports)]);
const MAX_INPUT = 500_000;
const MAX_PACKAGE = 44_000_000;
const HEAD = '504b0304';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const packOfficial = doc => runJsonWorker('/usr/bin/python3', reportWorker('pack-original.py'), doc,
  { maxBytes: MAX_PACKAGE + 1, timeoutMs: 65_000 });

export function requirePrivateDirectory(directory) {
  const info = lstatSync(directory);
  if (!info.isDirectory() || (info.mode & 0o077)) throw new Error('private-bootstrap-directory-required');
}
function verifySet(batch) {
  if (!Array.isArray(batch) || batch.length !== KINDS.length) throw new Error('complete-mandatory-report-set-required');
  const kinds = batch.map(item => item?.kind);
  if (new Set(kinds).size !== KINDS.length || KINDS.some(kind => !kinds.includes(kind))) throw new Error('unexpected-report-set');
  return batch;
}
export function safeBytes(root, row) {
  if (!/^[a-f0-9]{64}\.(xlsx|zip)$/.test(row.name) || basename(row.name) !== row.name ||
      row.name.split('.')[0] !== row.sha256 || !Number.isSafeInteger(row.size) || row.size < 64 || row.size > MAX_PACKAGE)
    throw new Error('invalid-seed-file');
  const fd = openSync(resolve(root, row.name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = lstatSync(resolve(root, row.name));
    if (!info.isFile() || info.size !== row.size) throw new Error('wrong-seed-size');
    const bytes = readFileSync(fd);
    if (bytes.length !== row.size || hash(bytes) !== row.sha256) throw new Error('wrong-seed-digest');
    return bytes;
  } finally { closeSync(fd); }
}
function placeFile(root, row, bytes, temporary) {
  const dest = resolve(root, row.name);
  const temp = resolve(temporary, row.name + '.publish');
  const fd = openSync(temp, 'wx', 0o600);
  try { writeFileSync(fd, bytes); fsyncSync(fd); } finally { closeSync(fd); }
  try { linkSync(temp,dest); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    safeBytes(root,row);
  } finally { unlinkSync(temp); }
}

export const UPSERT = {
  files: `INSERT INTO files VALUES(?,?,?,?,?,?) ON CONFLICT(range_key) DO UPDATE SET
    captured=excluded.captured,name=excluded.name,sha256=excluded.sha256,size=excluded.size,people=excluded.people
    WHERE excluded.captured>=files.captured`,
  catalog_files: `INSERT INTO catalog_files VALUES(?,?,?,?,?,?) ON CONFLICT(selection) DO UPDATE SET
    captured=excluded.captured,name=excluded.name,sha256=excluded.sha256,size=excluded.size,format=excluded.format
    WHERE excluded.captured>=catalog_files.captured`,
};

// Bootstrap never uses live request tables, never sends to Bale, and refuses partial visibility.
export async function bootstrapOfficialReports({ stateDir, batch, people, now=Date.now, pack=packOfficial }) {
  requirePrivateDirectory(stateDir);
  verifySet(batch);
  if (!Array.isArray(people) || !people.length) throw new Error('official-roster-required');
  const stagePath = mkdtempSync(resolve(stateDir, '.bootstrap-'));
  let stage;
  try {
    stage=new OriginalExports(stagePath,{now});
    // The same production proof/packing gates run against a disposable queue only.
    for (const [i, item] of batch.entries()) {
      const id=String(i+1);
      const spec=item.kind==='attendance'?null:selectReport(item.selection);
      if (spec && spec.kind!==item.kind) throw new Error('seed-kind-mismatch');
      const registered=spec ? stage.requestReport(id,spec) : stage.request(id,item.proof?.range);
      if (registered!=='queued' || stage.claim()?.id!==id) throw new Error('stage-queue-failed');
      let verified;
      if (spec) {
        if (reports[spec.kind].scopes.includes('person')) stage.resolvePerson(id,people);
        verified=stage.verifyReportManifest(id,item.proof);
      } else {
        stage.roster(id,people);
        verified=stage.verifyManifest(id,item.proof);
      }
      const bytes=await pack(verified);
      if (!Buffer.isBuffer(bytes) || bytes.length<64 || bytes.length>MAX_PACKAGE || bytes.subarray(0,4).toString('hex')!==HEAD)
        throw new Error('verified-pack-required');
      if (spec) stage.rememberReport(verified,bytes); else stage.remember(verified,bytes);
      stage.mark(id,'prepared','sending');
      stage.mark(id,'sending','sent'); // Stage-only marker; no Telegram/Bale operation exists here.
    }
    const seed=['files','catalog_files'].flatMap(table=>stage.db.prepare('SELECT * FROM '+table).all().map(row=>({table,row})));
    if (seed.length!==KINDS.length) throw new Error('wrong-number-of-verified-files');
    installOfficialRows(stateDir,stage.location,seed,{now});
    return Object.freeze({ready:KINDS.slice(), requestRowsCreated:0});
  } finally {
    stage?.close();
    rmSync(stagePath,{recursive:true,force:true});
  }
}


export function installOfficialRows(stateDir,source,seed,{now=Date.now}={}) {
  requirePrivateDirectory(stateDir);
  requirePrivateDirectory(source);
  if (!Array.isArray(seed) || seed.length!==KINDS.length) throw new Error('complete-index-required');
  const kinds=new Set();
  for (const {table,row} of seed) {
    if (!Object.hasOwn(UPSERT,table)||!Number.isSafeInteger(row?.captured)||row.captured<=0||row.captured>now()+60_000)
      throw new Error('invalid-index-row');
    if (table==='files') {
      const [from,to,extra]=String(row.range_key).split(':');
      if (!from||!to||extra||!/^1[34]\d\d\/\d\d\/\d\d$/.test(from)||!/^1[34]\d\d\/\d\d\/\d\d$/.test(to)||
          !row.name?.endsWith('.zip')||!Number.isSafeInteger(row.people)||row.people<1||row.people>150) throw new Error('invalid-attendance-index');
      kinds.add('attendance');
    } else {
      const spec=selectReport(JSON.parse(row.selection));
      if (row.format!==reports[spec.kind].format||!row.name?.endsWith('.'+row.format)) throw new Error('invalid-catalog-index');
      kinds.add(spec.kind);
    }
    safeBytes(source,row);
  }
  if (kinds.size!==KINDS.length) throw new Error('incomplete-index');
  const stage=mkdtempSync(resolve(stateDir,'.seed-import-'));
  let target;
  try {
    target=new OriginalExports(stateDir,{now});
    for(const {row} of seed) placeFile(target.location,row,safeBytes(source,row),stage);
    target.transaction(()=>{
      for(const {table,row} of seed) {
        const key=table==='files'?row.range_key:row.selection;
        const last=table==='files'?row.people:row.format;
        target.db.prepare(UPSERT[table]).run(key,row.captured,row.name,row.sha256,row.size,last);
      }
    });
  } finally {target?.close();rmSync(stage,{recursive:true,force:true});}
}

export async function cli({env=process.env,io=console,input=()=>readFileSync(0,'utf8'), fintoFor=t=>new Finto(t)}={}) {
  process.umask(0o077);
  try {
    const raw=input();
    if (Buffer.byteLength(raw)>MAX_INPUT) throw new Error('seed-manifest-too-large');
    const batch=verifySet(JSON.parse(raw));
    const people=await fintoFor(env.FINTO_TOKEN).persons(false);
    const out=await bootstrapOfficialReports({stateDir:env.STATE_DIR,batch,people});
    io.log(JSON.stringify(out));
    return 0;
  } catch {
    io.error('Bootstrap stopped without publishing partial report data.');
    return 1;
  }
}

if (isEntryPoint(import.meta.url)) process.exitCode=await cli();
