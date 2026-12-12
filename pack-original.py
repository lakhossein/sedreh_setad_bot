"""Bundle untouched browser downloads. Never renders or modifies vendor reports."""
import io
import json
import os
import re
import stat
import sys
from hashlib import sha256
from zipfile import ZipFile, ZIP_DEFLATED

MAX_FILE=12_000_000
MAX_ARCHIVE=44_000_000
download=re.compile(r'/opt/codex/downloads/[0-9a-f-]{36}/[0-9a-f-]{36}\Z')
day=re.compile(r'1[34][0-9]{2}/[0-9]{2}/[0-9]{2}\Z')

def checked(path, ext):
    if not isinstance(path,str) or not download.fullmatch(path):
        raise ValueError('path')
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
    with os.fdopen(fd,'rb') as f:
        st=os.fstat(f.fileno())
        if not stat.S_ISREG(st.st_mode) or not 16 <= st.st_size <= MAX_FILE:
            raise ValueError('file')
        buf=f.read(MAX_FILE+1)
    if len(buf)>MAX_FILE:
        raise ValueError('length')
    if ext=='pdf':
        if not buf.startswith(b'%PDF-') or b'%%EOF' not in buf[-8192:]:
            raise ValueError('pdf')
    else:
        if not buf.startswith(b'PK\x03\x04'):
            raise ValueError('xlsx')
        with ZipFile(io.BytesIO(buf)) as z:
            names=set(z.namelist())
            if not {'[Content_Types].xml','xl/workbook.xml'} <= names:
                raise ValueError('xlsx')
            if sum(i.file_size for i in z.infolist())>80_000_000 or z.testzip() is not None:
                raise ValueError('xlsx-crc')
    return buf

def package(data):
    files=data['files']
    if not 1<=len(files)<=150 or not all(day.fullmatch(data['range'][k]) for k in ('from','to')):
        raise ValueError('scope')
    buffer=io.BytesIO()
    known=[]
    size=0
    with ZipFile(buffer,'w',compression=ZIP_DEFLATED,compresslevel=4) as dst:
        for item in files:
            label=item['label']
            if not isinstance(label,str) or not 5<=len(label)<=95 or '/' in label or '\\' in label or any(ord(c)<32 for c in label):
                raise ValueError('label')
            for ext in ('pdf','xlsx'):
                name=label+'.'+ext
                buf=checked(item[ext],ext)
                size+=len(buf)
                if size>MAX_ARCHIVE:
                    raise ValueError('zip-limit')
                dst.writestr(name,buf)
                known.append((name,sha256(buf).hexdigest()))
    if buffer.getbuffer().nbytes>MAX_ARCHIVE:
        raise ValueError('zip-size')
    with ZipFile(buffer) as z:
        if len(set(z.namelist()))!=len(known) or not all(sha256(z.read(name)).hexdigest()==digest for name,digest in known):
            raise ValueError('contents-modified')
    return buffer.getvalue()

if __name__=='__main__':
    try:
        payload=json.load(sys.stdin)
        sys.stdout.buffer.write(package(payload))
    except Exception:
        print('Vendor package rejected. No archive created.',file=sys.stderr)
        sys.exit(2)
