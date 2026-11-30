import json, re, hashlib, zipfile
from js import appendChunk, progress
from openpyxl import load_workbook
LP = ("LP1", "LP2", "LP3")
HEADERS = ("계약번호", "계기번호", "검침상태", "모뎀MAC", "DCU ID", "인입망통신")
WIRED = {"HPGP", "K-DCU", "PLC", "PLC(LwM2M)"}
MOBILE = {"LTE", "LTE_IV", "SMGW-C"}
TYPES = {x.upper(): x for x in WIRED | MOBILE}
STATES = {"간선망 장애": "PING FAIL", "검침실패(3시간 이상)": "검침실패"}
FIELDS = ("contract", "meter", "mac", "dcu")
LABELS = ("계약번호", "계기번호", "모뎀 MAC", "DCU ID")
COLUMNS = ("contract", "meter", "reading", "mac", "dcu", "network", "dcu_state")
SHARDS = 1024


def identifier(cell):
    v = cell.value
    if v is None:
        return ""
    if cell.data_type == "e":
        raise ValueError(f"{cell.coordinate}: 엑셀 오류 값")
    if isinstance(v, str):
        return v.strip()
    if isinstance(v, (int, float)) and not isinstance(v, bool) and v >= 0 and v == int(v):
        s = str(int(v))
        if len(s) > 15:
            raise ValueError(f"{cell.coordinate}: 16자리 이상 번호는 엑셀에서 텍스트로 저장해야 합니다.")
        fmt = cell.number_format or ""
        return s.zfill(len(fmt)) if re.fullmatch(r"0+", fmt) else s
    raise ValueError(f"{cell.coordinate}: 번호를 텍스트로 저장해 주세요.")


def display_mac(raw, network):
    if not raw:
        return ""
    if network in WIRED:
        value = raw.replace(":", "")
        if not re.fullmatch(r"[0-9A-Za-z]+", value):
            raise ValueError("D열 모뎀MAC에 숫자·영문 외 값이 있습니다.")
        return value
    if network in MOBILE:
        if re.fullmatch(r"012[0-9]{8}", raw):
            return raw
        value = re.sub(r"\s*[:：]\s*", ":", raw)
        if re.fullmatch(r"[0-9]{2}(?::[0-9]{2})+", value):
            return "012" + "".join(group[1] for group in value.split(":"))
        if re.fullmatch(r"[0-9]{16}", value):
            return "012" + value[1::2]
        raise ValueError("D열 모뎀MAC 형식을 확인해 주세요.")
    raise ValueError("F열 인입망통신이 비어 있어 모뎀MAC을 변환할 수 없습니다.")


def reading(cell, network):
    if network == "PLC(LwM2M)":
        return "검침실패"
    if cell.value is None or str(cell.value).strip() == "":
        return "미확인"
    m = re.fullmatch(r"\s*([0-9]+)\s*/\s*([0-9]+)\s*", str(cell.value))
    if not m:
        raise ValueError("C열 검침상태가 숫자/숫자가 아닙니다. 날짜로 자동 변환됐다면 원본 값을 텍스트로 입력해 주세요.")
    return "검침실패" if int(m[1]) == 0 else "검침성공"


def norm_header(s):
    return re.sub(r"\s+", "", str(s or "")).upper()


def sheet_rows(book, name, headers, header_row):
    rows = book[name].iter_rows(min_row=header_row, max_col=len(headers))
    actual = next(rows, ())
    if tuple(norm_header(c.value) for c in actual) != tuple(map(norm_header, headers)):
        raise ValueError(f"{name} 시트 {header_row}행 제목이 예상 형식과 다릅니다: " + ", ".join(headers))
    for n, cells in enumerate(rows, header_row + 1):
        if any(c.value is not None and str(c.value).strip() for c in cells):
            yield n, cells


async def convert(path):
    with zipfile.ZipFile(path) as z:
        if sum(x.file_size for x in z.infolist()) > 5_000_000_000: raise ValueError("파일의 압축 해제 크기가 너무 큽니다.")
    wb=load_workbook(path,read_only=True,data_only=True,keep_links=False)
    buffers={}; sizes={}; states={}; counts={}; bad=0
    async def add(kind,key,record):
        if not key:return
        i=int.from_bytes(hashlib.sha256(key.encode()).digest()[:4],"big")%1024
        name=f"{kind}_{i:04}"; buf=buffers.setdefault(name,bytearray())
        line=(json.dumps([key,*record],ensure_ascii=False,separators=(",",":"))+"\n").encode()
        sizes[name]=sizes.get(name,0)+len(line)
        if sizes[name]>8*1024**2:raise ValueError("한 검색 묶음이 허용 크기를 초과합니다.")
        buf.extend(line)
        if len(buf)>=32768:
            await appendChunk(name,bytes(buf));buf.clear()
    try:
        if not set((*LP,"DCU")).issubset(wb.sheetnames):raise ValueError("LP1, LP2, LP3, DCU 시트가 모두 필요합니다.")
        for n,cells in sheet_rows(wb,"DCU",("DCU ID","DCU상태"),1):
            key,state=map(identifier,cells);state=STATES.get(state,state)
            if not key or (key in states and states[key]!=state):raise ValueError(f"DCU {n}행: ID 또는 중복 상태를 확인하세요.")
            if key not in states: await add("dcu_info",key,[state]);states[key]=state
        counts["DCU"]=len(states)
        ids=set(states)
        for name in LP:
            count=0;progress(f"{name} 시트 변환 중")
            for n,cells in sheet_rows(wb,name,HEADERS,1):
                try:
                    a,b,c,d,e,f=cells
                    contract,meter=identifier(a),identifier(b);label=identifier(f);network=TYPES.get(label.upper(),"")
                    if not(contract or meter) or (label and not network):raise ValueError("번호 또는 인입망통신을 확인하세요.")
                    try:mac=display_mac(identifier(d),network)
                    except ValueError:mac="";bad+=1
                    dcu=identifier(e) if network in WIRED else ""
                    if dcu:ids.add(dcu)
                    record=[contract,meter,reading(c,network),mac,dcu,network,states.get(dcu,"")]
                    for kind,key in zip(FIELDS,(contract,meter,mac.upper(),dcu)):await add(kind,key,record)
                except ValueError as ex:raise ValueError(f"{name} {n}행: {ex}") from ex
                count+=1
                if count%25000==0:progress(f"{name}: {count:,}행 변환")
            counts[name]=count
        if not sum(counts[n] for n in LP):raise ValueError("검색할 계기가 없습니다.")
        progress("검색 파일 정리 중")
        for key in sorted(ids):
            if len(key)>=8:await add("dcu_prefix",key[:8],[key])
        for name,b in buffers.items():
            if b:await appendChunk(name,bytes(b))
        return json.dumps(dict(rows=counts,macWarnings=bad))
    finally:wb.close()
