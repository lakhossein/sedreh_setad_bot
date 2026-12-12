import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {repoRoot} from '../src/runtime/locations.mjs';
import {checkReleaseFiles,startInstruction} from '../src/quality/release-preflight.mjs';

test('Local release validation never publishes and requires the exact note line',()=>{
  assert.equal(checkReleaseFiles().published,false);
  const read=file=>{
    const text=readFileSync(resolve(repoRoot,file),'utf8');
    return file.startsWith('release-notes/')?text.replace(startInstruction,'/start'):text;
  };
  assert.throws(()=>checkReleaseFiles({read}),/exact \/start instruction/);
});


test('Unified README declares the exact code version and links the current docs',()=>{
  const {version,note}=checkReleaseFiles();
  const actual=file=>readFileSync(resolve(repoRoot,file),'utf8');
  const current=actual('README.md');
  for(const bad of [
    current.replace('**نسخهٔ کد: '+version+'**','**نسخهٔ کد: '+version+'0**'),
    current.replace(note,'release-notes/previous.fa.txt'),
    current.replaceAll('](docs/OPERATIONS.fa.md)','](ARCHITECTURE.fa.md)'),
    current.replace('](docs/RELEASE.fa.md)','](RELEASE-PROCESS.fa.md)'),
  ]){
    assert.throws(()=>checkReleaseFiles({read:file=>file==='README.md'?bad:actual(file)}),
      /Version documentation not synchronized/);
  }
  assert.throws(()=>checkReleaseFiles({read:file=>file==='docs/OPERATIONS.fa.md'?'':actual(file)}),
    /Version documentation not synchronized/);
  assert.throws(()=>checkReleaseFiles({read:file=>file==='docs/RELEASE.fa.md'?
    actual(file).replace(startInstruction,'/start'):actual(file)}),
    /Version documentation not synchronized/);
});
