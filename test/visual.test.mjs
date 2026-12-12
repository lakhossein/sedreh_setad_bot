import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stamp } from '../cache.mjs';
import { visualProvider } from '../visual.mjs';

test('A card cached before the typeface change is replaced once for the same report data', async t => {
  const tmp = mkdtempSync(join(tmpdir(), 'finto-visual-'));
  t.after(() => rmSync(tmp, {recursive:true, force:true}));
  const captured = Date.UTC(2026, 11, 12, 14, 30);
  const data = {kind:'attendance', as_of:stamp(captured), count:3};
  const oldId = createHash('sha256').update(JSON.stringify(data)).digest('hex').slice(0,24);
  const png = Buffer.alloc(40);
  Buffer.from('89504e470d0a1a0a','hex').copy(png);
  const previous = Buffer.from(png);
  previous[8] = 42;
  let generated = 0;
  const provider = visualProvider(tmp, {
    approval: () => ({captured, data:{confirmed_count:3}}),
  }, async payload => {
    assert.deepEqual(payload, data);
    generated++;
    return png;
  });
  writeFileSync(join(tmp,'report-cards',oldId+'.png'), previous);
  const fresh = await provider.get('recent');
  const cached = await provider.get('recent');
  assert.equal(generated,1);
  assert.notEqual(fresh.id,oldId);
  assert.deepEqual(fresh,cached);
  assert.deepEqual(fresh.bytes,png);
});
