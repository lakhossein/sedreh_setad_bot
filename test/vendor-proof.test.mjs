import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OriginalExports,ORIGINAL_Finto_URL,gregorian} from '../original-exports.mjs';
const id='5',range={from:'1405/09/21',to:'1405/09/21'};
const paths='/opt/codex/downloads/abcdef01-1111-2222-3333-abcdef012345/';
const entry={personId:'employee-1',visiblePerson:'فرد آزمایشی',reportUrl:ORIGINAL_Finto_URL+'?from=2026-12-12&to=2026-12-12&person=employee-1',
 dataDays:['1405/09/21'],tableEmpty:false,pdf:paths+'01234567-1111-2222-3333-0123456789ab',xlsx:paths+'11234567-1111-2222-3333-0123456789ab'};
test('Accept actual rendered date and canonical vendor query, not the off-by-one input label',t=>{
 const folder=mkdtempSync(join(tmpdir(),'vendor-proof-'));const q=new OriginalExports(folder);
 t.after(()=>{q.close();rmSync(folder,{recursive:true,force:true});});
 assert.equal(gregorian(range.from),'2026-12-12');
 assert.equal(q.request(id,range),'queued');
 assert.equal(q.claim().gregorian.from,'2026-12-12');
 q.roster(id,[{id:entry.personId,first_name:'فرد',last_name:'آزمایشی',is_active:true}]);
 const doc={source:ORIGINAL_Finto_URL,range,checkedAt:Date.now(),entries:[entry]};
 assert.equal(q.verifyManifest(id,doc).files.length,1);
 assert.throws(()=>q.verifyManifest(id,{...doc,entries:[{...entry,reportUrl:entry.reportUrl.replace('from=2026-12-12','from=2026-12-11')}]}));
 assert.throws(()=>q.verifyManifest(id,{...doc,entries:[{...entry,dataDays:['1405/09/20']}]}));
 assert.throws(()=>q.verifyManifest(id,{...doc,entries:[{...entry,reportUrl:entry.reportUrl.replace('person=employee-1','person=employee-2')}]}));
});
