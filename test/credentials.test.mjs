import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveTokens} from '../src/runtime/credentials.mjs';
import {Bale} from '../src/adapters/bale/client.mjs';

test('environment tokens win and no surrogate is fetched',async()=>{
  const env={BALE_TOKEN:'123:abc',FINTO_TOKEN:'finto-key'};
  const resolved=await resolveTokens(env,{fetch:async()=>{throw new Error('must not fetch');}});
  assert.deepEqual(resolved,env);
});

test('missing tokens resolve from their Secure Vault surrogates',async()=>{
  const asked=[];
  const resolved=await resolveTokens({},{fetch:async name=>{asked.push(name);return 'hsurr:abc123';}});
  assert.deepEqual(asked,['custom.bale-sedreh-setad','custom.finto']);
  assert.equal(resolved.BALE_TOKEN,'hsurr:abc123');
  assert.equal(resolved.FINTO_TOKEN,'hsurr:abc123');
});

test('pairing resolves only the Bale token',async()=>{
  const asked=[];
  const resolved=await resolveTokens({},{need:['BALE_TOKEN'],
    fetch:async name=>{asked.push(name);return 'hsurr:abc123';}});
  assert.deepEqual(asked,['custom.bale-sedreh-setad']);
  assert.equal(resolved.FINTO_TOKEN,undefined);
});

test('Bale client accepts a surrogate token and rejects junk',()=>{
  assert.ok(new Bale('hsurr:abc123'));
  assert.throws(()=>new Bale('not-a-token'),/BALE_TOKEN/);
});
