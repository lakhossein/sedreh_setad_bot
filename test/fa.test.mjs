import test from 'node:test';
import assert from 'node:assert/strict';
import {fa} from '../src/domain/fa.mjs';
import {fa as opsFa} from '../src/services/ops/ops-common.mjs';

test('fa renders Persian digits from the single domain source',()=>{
 assert.equal(fa('1405/10/06 15:00'),'۱۴۰۵/۱۰/۰۶ ۱۵:۰۰');
 assert.equal(fa(0),'۰');
 assert.equal(fa('بدون عدد'),'بدون عدد');
 assert.equal(opsFa,fa);
});
