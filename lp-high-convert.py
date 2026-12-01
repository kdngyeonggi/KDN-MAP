import json, re, hashlib, zipfile
from datetime import datetime, date
from js import appendChunk, progress
from openpyxl import load_workbook
HEADERS=('계기번호','운전상태','검침상태','정기검침상태','최종검침일시','최종통신일시','비고')

def identifier(cell):
    v=cell.value
    if v is None:return ''
    if cell.data_type=='e':raise ValueError(f'{cell.coordinate}: 엑셀 오류 값')
    if isinstance(v,str):return v.strip()
    if isinstance(v,(int,float)) and not isinstance(v,bool) and v>=0 and v==int(v):
        s=str(int(v))
        if len(s)>15:raise ValueError(f'{cell.coordinate}: 16자리 이상 번호는 텍스트로 저장하세요.')
        fmt=cell.number_format or ''
        return s.zfill(len(fmt)) if re.fullmatch(r'0+',fmt) else s
    raise ValueError(f'{cell.coordinate}: 계기번호를 텍스트로 저장하세요.')

def text(cell):
    v=cell.value
    if v is None:return ''
    if cell.data_type=='e':raise ValueError(f'{cell.coordinate}: 엑셀 오류 값')
    if isinstance(v,(datetime,date)):return v.strftime('%Y-%m-%d %H:%M:%S')
    return str(int(v)) if isinstance(v,float) and v.is_integer() else str(v).strip()

def timestamp(cell):
    value=text(cell)
    if re.fullmatch(r'\d{14}',value):
        try:return datetime.strptime(value,'%Y%m%d%H%M%S').strftime('%Y-%m-%d %H:%M:%S')
        except ValueError:pass
    return value

async def convert(path):
    with zipfile.ZipFile(path) as z:
        if sum(i.file_size for i in z.infolist())>5_000_000_000:raise ValueError('파일의 압축 해제 크기가 너무 큽니다.')
    book=load_workbook(path,read_only=True,data_only=True,keep_links=False)
    buffers={};sizes={};count=0
    try:
        sheet=book.worksheets[0];rows=sheet.iter_rows(max_col=7)
        normalize=lambda v:re.sub(r'\s+','',str(v or ''))
        if tuple(normalize(c.value) for c in next(rows,()))!=HEADERS:raise ValueError('첫 번째 시트 A~G열 제목을 확인하세요: '+', '.join(HEADERS))
        progress('2/4 고압 LP자료 변환 중')
        for n,cells in enumerate(rows,2):
            if not any(c.value is not None and str(c.value).strip() for c in cells):continue
            meter=identifier(cells[0])
            if not meter:raise ValueError(f'{sheet.title} {n}행: 계기번호가 없습니다.')
            record=[meter,*[text(c) for c in cells[1:4]],timestamp(cells[4]),timestamp(cells[5]),text(cells[6])]
            i=int.from_bytes(hashlib.sha256(meter.encode()).digest()[:4],'big')%1024
            name=f'meter_{i:04}';buf=buffers.setdefault(name,bytearray())
            line=(json.dumps([meter,*record],ensure_ascii=False,separators=(',',':'))+'\n').encode()
            sizes[name]=sizes.get(name,0)+len(line)
            if sizes[name]>8*1024**2:raise ValueError('한 검색 묶음의 크기가 제한을 초과합니다.')
            buf.extend(line)
            if len(buf)>=32768:await appendChunk(name,bytes(buf));buf.clear()
            count+=1
            if count%25000==0:progress(f'2/4 고압 LP자료 {count:,}행 변환')
        if not count:raise ValueError('검색할 고압 계기가 없습니다.')
        for name,buf in buffers.items():
            if buf:await appendChunk(name,bytes(buf))
        return json.dumps({'rows':{'HV':count},'source_sheet':sheet.title})
    finally:book.close()
