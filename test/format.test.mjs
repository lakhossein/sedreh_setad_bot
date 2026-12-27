import test from 'node:test';
import assert from 'node:assert/strict';
import {escape,bold,italic,heading,label,bullet,sections} from '../src/domain/format.mjs';

test('escape neutralizes Bale markdown markers in dynamic text',()=>{
 assert.equal(escape('a*b_c`d[e]f\\g'),'a\\*b\\_c\\`d\\[e\\]f\\\\g');
 assert.equal(escape('نام *پروژه*'),'نام \\*پروژه\\*');
 assert.equal(escape(null),'');
 assert.equal(escape(42),'42');
});
test('bold and italic wrap escaped text',()=>{
 assert.equal(bold('وضعیت امروز'),'*وضعیت امروز*');
 assert.equal(bold('a*b'),'*a\\*b*');
 assert.equal(italic('توضیح'),' _توضیح_'.trim());
 assert.equal(heading('گزارش‌ها'),'*گزارش‌ها*');
});
test('label bolds the name and escapes the value',()=>{
 assert.equal(label('مرخصی معلق','۳'),'*مرخصی معلق:* ۳');
 assert.equal(label('پرسنل','علی *رضا*'),'*پرسنل:* علی \\*رضا\\*');
 assert.equal(bullet('مورد _یک_'),'• مورد \\_یک\\_');
});
test('sections joins with one blank line and drops empties',()=>{
 assert.equal(sections('*عنوان*','متن',null,'','پایان'),'*عنوان*\n\nمتن\n\nپایان');
});
