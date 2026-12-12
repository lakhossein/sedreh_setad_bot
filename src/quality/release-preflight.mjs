import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {repoRoot} from '../runtime/locations.mjs';
import {isEntryPoint} from '../runtime/entrypoint.mjs';
import {VERSION} from '../domain/attendance.mjs';

export const startInstruction='برای استفاده از تمام قابلیت‌ها، /start رو کلیک کنید.';

// This intentionally checks local release artifacts only; no publishing or service credentials.
export function checkReleaseFiles({version=VERSION,read=file=>readFileSync(resolve(repoRoot,file),'utf8')}={}) {
  if(!/^\d+\.\d+\.\d+$/.test(version)||read('VERSION').trim()!==version||
     JSON.parse(read('package.json')).version!==version)throw new Error('Version files do not match.');
  const notePath='release-notes/v'+version+'.fa.txt';
  const note=read(notePath).trim();
  if(!note.includes(version)||!note.includes('راهنمای استفاده')||!note.endsWith('\n'+startInstruction))
    throw new Error('Release note lacks the version, guide, or exact /start instruction.');
  const readme=read('README.md'), operations='docs/OPERATIONS.fa.md', release='docs/RELEASE.fa.md';
  const lines=text=>text.split(/\r?\n/);
  if(!lines(readme).includes('**نسخهٔ کد: '+version+'**')||
     [notePath,operations,release].some(path=>!readme.includes(']('+path+')'))||
     !read(operations).trim()||!lines(read(release)).includes(startInstruction)||
     !lines(read('CHANGELOG.md')).includes('## '+version))
    throw new Error('Version documentation not synchronized.');
  return Object.freeze({version, note:notePath, localFilesValid:true, published:false});
}

if(isEntryPoint(import.meta.url)){
  try{console.log(JSON.stringify(checkReleaseFiles()));}
  catch(e){console.error(e.message);process.exitCode=1;}
}
