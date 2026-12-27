"""Inspect text actually shaped for both PNGs, then let Cairo draw it."""

import ctypes as C
import json
from pathlib import Path
import runpy
import sys

ROOT = Path(__file__).resolve().parents[1]
WORKERS = ROOT / 'src' / 'workers' / 'reports'
sys.path.insert(0, str(WORKERS))
from render import I, P, bind, layout_show, pango

# Public Pango serialization has been available since 1.50. Pixel/PNG tests
# still run on older supported libraries.
if not hasattr(pango, 'pango_layout_serialize'):
    sys.exit(77)
serialize = bind(pango, 'pango_layout_serialize', P, P, I)
glib = C.CDLL('libglib-2.0.so.0')
bytes_data = bind(glib, 'g_bytes_get_data', P, P, C.POINTER(C.c_size_t))
bytes_release = bind(glib, 'g_bytes_unref', None, P)
checksums = {
    'regular': 'b69fd4c680b8f3f225feabcc655a2c585d97627b8f5f5c0f9985e894069f3a56',
    'bold': 'f635fdbea28f265de395ba83b4b1570dcf2f58d13c65469e61903b1c2d2ae723',
}
observed = []


def inspect_and_draw(cr, layout):
    raw = serialize(layout, 2)  # PANGO_LAYOUT_SERIALIZE_OUTPUT
    size = C.c_size_t()
    try:
        doc = json.loads(C.string_at(bytes_data(raw, C.byref(size)), size.value))
    finally:
        bytes_release(raw)
    output = doc['output']
    assert not output['is-ellipsized'] and not output['is-wrapped'], doc['text']
    assert output['unknown-glyphs'] == 0, doc['text']
    line, = output['lines']
    assert line['direction'] == 'rtl', doc['text']
    assert line['runs'], doc['text']
    weight = 'bold' if doc['font'].startswith('Vazirmatn Bold ') else 'regular'
    levels = set()
    for run in line['runs']:
        assert run['font']['description'].startswith('Vazirmatn '), doc['text']
        assert run['font']['checksum'] == checksums[weight], doc['text']
        levels.add(run['bidi-level'])
    observed.append((doc['text'], weight, levels))
    layout_show(cr, layout)


render = runpy.run_path(str(WORKERS / 'render-card.py'))['render']
render.__globals__['layout_show'] = inspect_and_draw
for kind, title in [('attendance', 'تأیید تردد'), ('leave', 'مرخصی‌های معلق')]:
    observed.clear()
    png = render({'kind': kind, 'as_of': '1405/09/21 18:00', 'count': 999999})
    assert png[:8] == b'\x89PNG\r\n\x1a\n'
    assert (title, 'bold', {1}) in observed
    assert ('۹۹۹۹۹۹', 'bold', {2}) in observed
    assert ('زمان ثبت داده‌ها · تهران', 'regular', {1}) in observed
    assert ('\u2066۱۴۰۵/۰۹/۲۱ · ۱۸:۰۰\u2069', 'bold', {1, 2}) in observed
