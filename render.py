#!/usr/bin/python3
import io
import json
import sys
from zipfile import ZipFile, ZIP_DEFLATED
from unicodedata import category
import ctypes as C

def bind(lib,name,restype,*args):
    f=getattr(lib,name)
    f.restype=restype
    f.argtypes=args
    return f

cairo=C.CDLL('libcairo.so.2')
pc=C.CDLL('libpangocairo-1.0.so.0')
pango=C.CDLL('libpango-1.0.so.0')
obj=C.CDLL('libgobject-2.0.so.0')
P,I,D,S=C.c_void_p,C.c_int,C.c_double,C.c_char_p
Write=C.CFUNCTYPE(I,P,P,C.c_uint)
pdf_surface=bind(cairo,'cairo_pdf_surface_create_for_stream',P,Write,P,D,D)
create=bind(cairo,'cairo_create',P,P)
destroy=bind(cairo,'cairo_destroy',None,P)
finish=bind(cairo,'cairo_surface_finish',None,P)
status=bind(cairo,'cairo_surface_status',I,P)
destroy_surface=bind(cairo,'cairo_surface_destroy',None,P)
rgb=bind(cairo,'cairo_set_source_rgb',None,P,D,D,D)
rect=bind(cairo,'cairo_rectangle',None,P,D,D,D,D)
fill=bind(cairo,'cairo_fill',None,P)
move=bind(cairo,'cairo_move_to',None,P,D,D)
show_page=bind(cairo,'cairo_show_page',None,P)
layout_new=bind(pc,'pango_cairo_create_layout',P,P)
layout_show=bind(pc,'pango_cairo_show_layout',None,P,P)
layout_set=bind(pango,'pango_layout_set_text',None,P,S,I)
font_new=bind(pango,'pango_font_description_from_string',P,S)
font_free=bind(pango,'pango_font_description_free',None,P)
font_size=bind(pango,'pango_font_description_set_absolute_size',None,P,D)
layout_font=bind(pango,'pango_layout_set_font_description',None,P,P)
layout_align=bind(pango,'pango_layout_set_alignment',None,P,I)
layout_width=bind(pango,'pango_layout_set_width',None,P,I)
layout_ellipsize=bind(pango,'pango_layout_set_ellipsize',None,P,I)
layout_single=bind(pango,'pango_layout_set_single_paragraph_mode',None,P,I)
unref=bind(obj,'g_object_unref',None,P)

def clean(s):
    return ''.join(c for c in str(s) if not category(c).startswith('C') or c == '\u200c')

def dur(v):
    return '—' if v is None else f'{v//60:02d}:{v%60:02d}'

def pdf(person, begin, end):
    out = io.BytesIO()
    @Write
    def write(_, payload, length):
        try:
            out.write(C.string_at(payload,length))
            return 0
        except Exception:
            return 11

    surf=pdf_surface(write,None,595,842)
    cr=create(surf)

    def paint(x, y, w, h, color):
        rgb(cr,*color)
        rect(cr,x,y,w,h)
        fill(cr)

    def txt(s, x, y, w, size=11, color=(.13,.22,.19)):
        layout=layout_new(cr)
        font=font_new(b'Noto Sans Arabic')
        font_size(font, size*1024)
        layout_font(layout,font)
        font_free(font)
        layout_align(layout,1)
        layout_width(layout,w*1024)
        layout_single(layout,1)
        layout_ellipsize(layout,3)
        layout_set(layout,clean(s).encode(),-1)
        rgb(cr,*color)
        move(cr,x,y)
        layout_show(cr,layout)
        unref(layout)

    rows = person['rows']
    totals = [sum(x[i] for x in rows) if all(x[i] is not None for x in rows) else None for i in range(1,6)]
    fields = ['کسری و غیبت','اضافه‌کار','موظفی','حضور در شیفت','کل حضور','تاریخ']
    chunks = [rows[i:i+19] for i in range(0,len(rows),19)]
    cols = [32,117,202,287,372,457]
    for n, rows in enumerate(chunks,1):
        paint(32,35,531,4,(.118,.369,.271))
        txt('گزارش ساعات کاری',32,54,531,20)
        txt(person['name'],32,104,531,15)
        txt('کد پرسنلی: '+person['code'],32,137,531,10)
        txt(f'{begin}   —   {end}',32,160,531)
        paint(32,205,531,32,(.118,.369,.271))
        for x, v in zip(cols,fields):
            txt(v,x,209,85,10,(1,1,1))
        for j,row in enumerate(rows):
            y=237+j*25
            if j%2==0: paint(32,y,531,25,(.94,.97,.95))
            for x,v in zip(cols,[dur(z) for z in reversed(row[1:])]+[row[0]]):
                txt(v,x,y+1,85,9)
        if n==len(chunks):
            y=243+len(rows)*25
            paint(32,y,531,30,(.84,.91,.87))
            for x,v in zip(cols,[dur(z) for z in reversed(totals)]+['جمع بازه']):
                txt(v,x,y+4,85,9)
        txt(f'برگ {n} از {len(chunks)} | برگرفته از تایم‌شیت فینتو، نه PDF اصلی پنل',32,782,531,9)
        show_page(cr)
    destroy(cr)
    finish(surf)
    error=status(surf)
    destroy_surface(surf)
    if error: raise RuntimeError("PDF")
    return out.getvalue()

if __name__=='__main__':
    doc = json.load(sys.stdin)
    out=io.BytesIO()
    with ZipFile(out,'w',ZIP_DEFLATED) as z:
        for i,person in enumerate(doc['persons'],1):
            z.writestr(f'attendance-{i:03d}.pdf',pdf(person,doc['from'],doc['to']))
    data=out.getvalue()
    if len(data)>45_000_000: sys.exit(2)
    sys.stdout.buffer.write(data)
