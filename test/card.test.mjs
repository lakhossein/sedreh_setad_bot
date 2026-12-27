import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const renderer = fileURLToPath(new URL('../render-card.py', import.meta.url));
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const attendance = {kind:'attendance', as_of:'1405/09/21 18:00', count:4};

function generate(raw) {
  return spawnSync('/usr/bin/python3', [renderer], {
    input: typeof raw === 'string' ? raw : JSON.stringify(raw),
    maxBuffer: 1024 * 1024,
    timeout: 8000,
  });
}

test('Private count summaries render as distinct, mobile-size PNG cards', () => {
  const a = generate(attendance);
  const b = generate({kind:'leave', as_of:'۱۴۰۵-۰۹-۲۱ ۱۸:۰۰ تهران', count:0});
  for (const result of [a,b]) {
    assert.equal(result.status, 0, result.error?.message ?? 'card could not be encoded');
    const out = result.stdout;
    assert.ok(out.length > 1000 && out.length < 100_000);
    assert.deepEqual(out.subarray(0,8), pngSignature);
    assert.equal(out.subarray(12,16).toString(), 'IHDR');
    assert.equal(out.readUInt32BE(16), 720);
    assert.equal(out.readUInt32BE(20), 444);
    assert.equal(out.subarray(-8,-4).toString(), 'IEND');
  }
  assert.notDeepEqual(a.stdout,b.stdout);
});

test('Card renderer rejects unknown, private, malformed and oversized input without a PNG', () => {
  for (const payload of [
    {...attendance, employee:'Employee should not appear'},
    {...attendance, kind:'new kind'},
    {...attendance, count:-1},
    {...attendance, count:true},
    {...attendance, as_of:'1405/09/21 23:60'},
    {...attendance, as_of:'1405-07/31 18:00'},
    '{"kind":"leave","kind":"attendance","as_of":"1405/09/21 19:00","count":1}',
    'x'.repeat(2049),
  ]) {
    const result = generate(payload);
    assert.equal(result.status,2);
    assert.equal(result.stdout.length,0);
    assert.doesNotMatch(String(result.stderr), /Employee should not appear/);
  }
});

test('Both PNG reports shape their Persian text with the exact bundled Vazirmatn faces', t => {
  const check = fileURLToPath(new URL('./assert-card-fonts.py', import.meta.url));
  const result = spawnSync('/usr/bin/python3', [check], {
    env: {...process.env, FONTCONFIG_FILE:'/nonexistent-fonts.conf'},
    timeout: 8000,
    encoding: 'utf8',
  });
  if (result.status === 77) {
    t.skip('Pango 1.50+ is needed to inspect shaped glyph runs.');
    return;
  }
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
});
