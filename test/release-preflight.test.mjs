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
