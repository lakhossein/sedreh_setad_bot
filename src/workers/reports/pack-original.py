"""Bundle untouched browser downloads. Never renders or modifies vendor reports."""
import io
import json
import os
import re
import stat
import sys
import unicodedata
from xml.etree import ElementTree as ET
from hashlib import sha256
from zipfile import ZipFile, ZIP_DEFLATED

MAX_FILE=12_000_000
MAX_ARCHIVE=44_000_000
download=re.compile(r'/opt/codex/downloads/[0-9a-f-]{36}/[0-9a-f-]{36}\Z')
day=re.compile(r'1[34][0-9]{2}/[0-9]{2}/[0-9]{2}\Z')

def checked(path, ext):
    if not isinstance(path,str) or not download.fullmatch(path):
        raise ValueError('path')
    base, download_id, file_id=path.rsplit('/',2)
    dir_flags=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW
    base_fd=os.open(base,dir_flags)
    try:
        child_fd=os.open(download_id,dir_flags,dir_fd=base_fd)
        try:
            fd=os.open(file_id,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=child_fd)
        finally:
            os.close(child_fd)
    finally:
        os.close(base_fd)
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
            if len(names)!=len(z.infolist()) or not {'[Content_Types].xml','xl/workbook.xml'} <= names:
                raise ValueError('xlsx')
            if sum(i.file_size for i in z.infolist())>80_000_000 or z.testzip() is not None:
                raise ValueError('xlsx-crc')
    return buf

PERSIAN_MONTHS = ('فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد',
                  'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند')
NORMALIZE = str.maketrans('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩يك', '01234567890123456789یک')

def header_text(value):
    text=unicodedata.normalize('NFKC', str(value)).translate(NORMALIZE)
    text=re.sub(r'[\u200c\u200e\u200f\u202a-\u202e\u2066-\u2069]', '', text)
    return ' '.join(text.split()).rstrip(':：').strip()

def normalized_date(value):
    s=header_text(value)
    m=re.fullmatch(r'(1[34]\d\d)[-/](\d{1,2})[-/](\d{1,2})', s)
    if not m:
        return None
    return f'{int(m[1])}/{int(m[2]):02d}/{int(m[3]):02d}'

def xlsx_header(payload,max_row=1,person_rows=False):
    main='{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'
    def load(archive, name, maximum):
        entry=archive.getinfo(name)
        if entry.file_size>maximum:
            raise ValueError('header-size')
        return ET.fromstring(archive.read(entry))
    def words(node):
        return ''.join(t.text or '' for t in node.iter(main+'t'))
    with ZipFile(io.BytesIO(payload)) as archive:
        worksheet=load(archive,'xl/worksheets/sheet1.xml',40_000_000)
        strings=[]
        if 'xl/sharedStrings.xml' in archive.namelist():
            strings=[words(e) for e in load(archive,'xl/sharedStrings.xml',20_000_000).findall(main+'si')]
        def value_of(cell):
            if cell.find(main+'f') is not None:
                raise ValueError('formula-in-scope-cell')
            value=cell.findtext(main+'v') or ''
            if cell.get('t')=='s':
                i=int(value)
                if not 0<=i<len(strings):raise ValueError('invalid-shared-string')
                value=strings[i]
            elif cell.get('t')=='inlineStr':
                value=words(cell)
            return header_text(value)
        out={}
        people=[]
        seen_rows=set()
        for row in worksheet.iter(main+'row'):
            idx=row.get('r','')
            if not idx.isascii() or not idx.isdecimal() or int(idx)<1 or idx in seen_rows:
                raise ValueError('invalid-report-row')
            seen_rows.add(idx)
            cells=row.findall(main+'c')
            if int(idx)<=max_row:
                for cell in cells:
                    ref=cell.get('r','')
                    r=re.fullmatch(r'[A-Z]{1,3}([1-9][0-9]*)',ref)
                    if not r or r[1]!=idx or ref in out:
                        raise ValueError('bad-header-cell')
                    if cell.find(main+'f') is None:
                        out[ref]=value_of(cell)
            elif person_rows and int(idx)>=5:
                present=any(any((cell.findtext(main+k) or '').strip() for k in ('v','f')) or words(cell).strip() for cell in cells)
                if not present:
                    continue
                identity={}
                for cell in cells:
                    ref=cell.get('r','')
                    if ref in ('A'+idx,'B'+idx):
                        if ref[0] in identity:raise ValueError('duplicate-person-cell')
                        identity[ref[0]]=value_of(cell)
                people.append((identity.get('A'),identity.get('B')))
        return out,people

def verify_xlsx_scope(kind,payload,metadata):
    header,people=xlsx_header(payload,3 if kind=='project-report' else 4 if kind=='vacation-details' else 1,kind=='vacation-details')
    if kind in ('performance','vacation-details'):
        coords=('A1','B1','D1','E1') if kind=='performance' else ('A1','B1','C1','D1')
        a,b,c,d=(header.get(k,'') for k in coords)
        if a!='از تاریخ' or c!='تا تاریخ' or normalized_date(b)!=metadata['range']['from'] or normalized_date(d)!=metadata['range']['to']:
            raise ValueError('workbook-period-mismatch')
        if kind=='vacation-details':
            if header.get('A4')!='کد پرسنلی' or header.get('B4')!='نام پرسنل':
                raise ValueError('workbook-annual-person-header')
            expected=(header_text(metadata['personnelCode']),header_text(metadata['person']))
            if bool(people)==(metadata['emptyConfirmed'] is True) or any(row!=expected for row in people):
                raise ValueError('workbook-annual-person-mismatch')
    elif kind=='vacation-report':
        if header.get('A1')!='سال' or header.get('D1')!='ماه':
            raise ValueError('workbook-month-header')
        year=header.get('B1','')
        month=header.get('E1','')
        if month in PERSIAN_MONTHS:
            month=str(1+PERSIAN_MONTHS.index(month))
        if not year.isdecimal() or int(year)!=metadata['month']['year'] or not month.isdecimal() or int(month)!=metadata['month']['month']:
            raise ValueError('workbook-month-mismatch')
    elif kind=='project-report':
        if (header.get('A1')!='نام و نام خانوادگی' or header.get('C1')!='کد پرسنلی' or
                header.get('A2')!='از تاریخ' or header.get('C2')!='تا تاریخ' or header.get('A3')!='نام پروژه'):
            raise ValueError('workbook-project-header')
        if (header.get('B1')!=header_text(metadata['person']) or header.get('D1')!=header_text(metadata['personnelCode']) or
                normalized_date(header.get('B2',''))!=metadata['range']['from'] or
                normalized_date(header.get('D2',''))!=metadata['range']['to'] or
                header.get('B3')!=header_text(metadata['project'])):
            raise ValueError('workbook-project-mismatch')
    else:
        raise ValueError('unknown-workbook-scope')

def attendance_entry_paths(files, period):
    start, end = (period[k].replace('/', '-') for k in ('from', 'to'))
    year, month, _ = start.split('-')
    folders = {}
    for item in files:
        folder = item['personFolder']
        label = item['label']
        if not isinstance(label, str) or not re.fullmatch(r'[0-9]{3} - [^/\\\x00-\x1f]{1,85}', label):
            raise ValueError('invalid-staff-label')
        if (not isinstance(folder, str) or not 1 <= len(folder) <= 85 or
                folder.endswith((' ', '.')) or
                not all(c in ' _-' or unicodedata.category(c)[0] in 'LMN' for c in folder)):
            raise ValueError('invalid-staff-folder')
        if re.fullmatch(r'(?i:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])', folder):
            folder = '_' + folder
        folders.setdefault(folder.casefold(), []).append(item['label'])
    result = {}
    for item in files:
        folder = item['personFolder']
        if re.fullmatch(r'(?i:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])', folder):
            folder = '_' + folder
        # The label is already scoped to a verified, uniquely numbered employee.
        # Keep a distinct literal name for collisions, including on Windows.
        if len(folders[folder.casefold()]) > 1:
            folder += ' (' + item['label'].split(' ', 1)[0] + ')'
        result[item['label']] = f'{year}/{year}{month}/{folder}/کارکرد {start} تا {end}'
    return result

def package(data):
    files=data['files']
    kind=data.get('kind')
    if kind is None:
        if not 1<=len(files)<=150 or not all(day.fullmatch(data['range'][k]) for k in ('from','to')):
            raise ValueError('scope')
    elif kind=='performance':
        if data.get('format')!='zip' or len(files)!=1 or set(files[0])!={'label','pdf','xlsx'}:
            raise ValueError('performance')
    elif kind in ('vacation-report','vacation-details','project-report'):
        if data.get('format')!='xlsx' or len(files)!=1 or set(files[0])!={'label','xlsx'}:
            raise ValueError('xlsx scope')
        original=checked(files[0]['xlsx'],'xlsx')
        verify_xlsx_scope(kind,original,data['metadata'])
        return original
    else:
        raise ValueError('catalog kind')
    buffer=io.BytesIO()
    known=[]
    size=0
    bases=attendance_entry_paths(files,data['range']) if kind is None else {}
    with ZipFile(buffer,'w',compression=ZIP_DEFLATED,compresslevel=4) as dst:
        for item in files:
            label=item['label']
            if not isinstance(label,str) or not 5<=len(label)<=95 or '/' in label or '\\' in label or any(ord(c)<32 for c in label):
                raise ValueError('label')
            for ext in ('pdf','xlsx'):
                name=bases.get(label,label)+'.'+ext
                buf=checked(item[ext],ext)
                if kind=='performance' and ext=='xlsx':
                    verify_xlsx_scope(kind,buf,data['metadata'])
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
