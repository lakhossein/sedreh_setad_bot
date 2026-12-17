import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('attendance ZIP preserves both original formats in Windows-compatible Persian personnel folders', () => {
  const worker = fileURLToPath(new URL('../src/workers/reports/pack-original.py',import.meta.url));
  const run = spawnSync('python3',['-B','-c',String.raw`
import io, runpy, sys
from zipfile import ZipFile
package = runpy.run_path(sys.argv[1])['package']
package.__globals__['checked'] = lambda path, ext: path.encode()
period = {'from':'1405/10/01','to':'1405/10/15'}
files = [
    dict(label='001 - کارمند آزمایشی',personFolder='کارمند آزمایشی',pdf='exact pdf',xlsx='exact excel'),
    dict(label='002 - کارمند نمونه',personFolder='کارمند نمونه',pdf='other pdf',xlsx='other excel'),
]
with ZipFile(io.BytesIO(package(dict(range=period,files=files)))) as archive:
    assert len(archive.namelist()) == 4
    base = '1405/140510/کارمند آزمایشی/کارکرد 1405-10-01 تا 1405-10-15'
    assert archive.read(base+'.pdf') == b'exact pdf'
    assert archive.read(base+'.xlsx') == b'exact excel'
    assert sum(n.startswith('1405/140510/کارمند نمونه/') for n in archive.namelist()) == 2
unsafe = dict(files[0],personFolder='../outside')
try:
    package(dict(range=period,files=[unsafe]))
except ValueError:
    pass
else:
    raise AssertionError('unsafe archive folder accepted')
`,worker],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
});
