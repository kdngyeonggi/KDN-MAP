import { stableRowKey, safeDocId, markerMemoKey, displayWorker, formatWorkTime } from "./work-keys.js?v=51";
export const PART_INFO = Object.freeze({
  reinforcement:["보강공사",""], low_construction:["저압시공","lowc_"], low_voltage:["저압","low_"],
  high_voltage:["고압","high_"], relay_table:["보강공사_중계표","relay_"]
});
const RESULTS = ["모뎀설치","작업불가","재방문"];
const fieldNames = {meter:"meterNo",contract:"contractNo"};
const num = n => n.toLocaleString("ko-KR");
const own = (o,k) => Object.prototype.hasOwnProperty.call(o,k);
const text = v => String(v ?? "");
export const normalizeNumber = v => text(v).normalize("NFKC").toUpperCase().replace(/[\s\u2010-\u2015\u2212-]/g,"");
function currentStatus(part,v) {
  const value=text(v).trim(), compact=value.replace(/\s+/g,"").toUpperCase();
  if(part==="low_voltage" && compact==="PPA")return "사전협의";
  const known=(part==="reinforcement"||part==="low_construction")?[]:part==="high_voltage"?["점검","험로","긴급","초긴급",...RESULTS]:
    ["MKAMI",part==="low_voltage"?"사전협의":"PPA","기타","긴급","점검","험로",...RESULTS];
  return known.includes(compact)?compact:value;
}
function belongs(part,d) {
  if (!d || typeof d.key!=="string" || !d.key || (d.workType || "reinforcement")!==part) return false;
  return !Object.keys(PART_INFO).some(k=>k!==part && d.key.startsWith(k+"|"));
}
function memo(d) { return d.kind==="markerMemo" || d.key.startsWith("markerMemo|") || (typeof d.status!=="string" && own(d,"memo")); }
function record(part,d) {
  if(!belongs(part,d) || memo(d) || typeof d.status!=="string") return null;
  const ms=d.updatedAt?.toMillis?.() || 0;
  return {key:d.key, when:ms?formatWorkTime(ms).slice(0,16):"기록 없음", result:currentStatus(part,d.status), worker:displayWorker(d.updatedByEmail),
    time:ms, meter:text(d.meterNo), contract:text(d.contractNo),
    address:text(d.address), branch:text(d.branch)};
}
function numbers(q,row) {
  return normalizeNumber(row.meter)===q || normalizeNumber(row.contract)===q;
}
function collectLatest(part,docs) {
  const map=new Map();
  for(const d of docs){const r=record(part,d);if(r && (!map.has(r.key) || map.get(r.key).time<r.time))map.set(r.key,r);}
  return map;
}
export function markerCounts(part,cat,docs){
 const changes=collectLatest(part,docs),groups=new Map();
 for(const row of cat.values())for(const id of row.groups){
  if(!groups.has(id))groups.set(id,[]);
  groups.get(id).push(row);
 }
 const partialKeys=new Set();
 for(const d of docs){
  if(!record(part,d))continue;
  if(d.partialAt && d.updatedAt && d.partialAt.isEqual?.(d.updatedAt))partialKeys.add(d.key);
 }
 const counts=Object.fromEntries(RESULTS.map(k=>[k,0]));
 for(const rows of groups.values()){
  const votes=new Map(),statuses=[],seen=new Set();let partial=false,changed=false;
  for(const row of rows){
   if(seen.has(row.key))continue;seen.add(row.key);
   const ch=changes.get(row.key),status=ch?.result||row.original;
   if(status)statuses.push(status);
   if(ch && RESULTS.includes(ch.result)){
    changed=true;votes.set(ch.result,(votes.get(ch.result)||0)+1);
    if(partialKeys.has(row.key))partial=true;
   }
  }
  if(!changed)continue;
  let result;
  if(partial){
   const max=Math.max(...votes.values());
   result=RESULTS.find(k=>votes.get(k)===max);
  }else if(statuses.length && statuses.every(k=>RESULTS.includes(k))){
   result=statuses.includes("작업불가")?"작업불가":statuses.includes("재방문")?"재방문":"모뎀설치";
  }
  if(result)counts[result]++;
 }
 return counts;
}
function chunks(a,size=30) {return Array.from({length:Math.ceil(a.length/size)},(_,i)=>a.slice(i*size,(i+1)*size));}
function fileFor(part,name) {
  const prefix=PART_INFO[part][1];
  if(!/^(?:(?:low|high|relay|lowc)_)?tile_[A-Za-z0-9_.-]+\.json$/.test(name) || name.includes(".."))
    throw Error("파트의 지도 자료 파일명을 확인하세요.");
  const used=/^(low_|high_|relay_|lowc_)/.exec(name)?.[1];
  if(used && used!==prefix)throw Error("다른 파트의 지도 자료가 포함되어 있습니다.");
  return used?name:prefix+name;
}
async function readJson(file,signal) {
  const r=await fetch(file,{cache:"no-cache",credentials:"same-origin",signal});
  if(!r.ok)throw Error("지도 자료를 불러오지 못했습니다: "+file);
  return r.json();
}
// Keep compact meter records only, never the full set of tile objects or a persistent customer cache.
async function loadCatalog(part,json,signal,check,progress) {
  const manifest=await json(PART_INFO[part][1]+"tiles_index.json",signal);check();
  if(!Array.isArray(manifest?.tiles) || (manifest.workType && manifest.workType!==part))
    throw Error("파트의 지도 자료 목록을 확인하세요.");
  const files=[...new Set(manifest.tiles.map(t=>fileFor(part,text(t?.file))))], rows=new Map(), pieces=new Map();
  for(const [i,file] of files.entries()) {
    check();progress("계기 자료 확인 중 · "+(i+1)+" / "+files.length);
    const groups=await json(file,signal); check();
    if(!Array.isArray(groups))throw Error("지도 자료 형식이 올바르지 않습니다: "+file);
    let processed=0;
    for(const g of groups) {
      if(!g || !g.n || !Array.isArray(g.rows))throw Error("계기 목록을 확인할 수 없습니다: "+file);
      if(g.workType && g.workType!==part)throw Error("지도 자료의 파트가 일치하지 않습니다.");
      const fragmented=g.rowOffset!==undefined || g.rowTotal!==undefined, offset=fragmented?g.rowOffset:0;
      if(fragmented) {
        if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(g.rowTotal)||g.rowTotal<offset+g.rows.length)
          throw Error("분할된 계기 자료의 행 위치가 올바르지 않습니다.");
        const piece=pieces.get(g.n) || {total:g.rowTotal,spans:[]};
        if(piece.total!==g.rowTotal)throw Error("분할된 계기 자료의 크기가 일치하지 않습니다.");
        piece.spans.push([offset,offset+g.rows.length]);pieces.set(g.n,piece);
      }
      for(const [j,r] of g.rows.entries()) {
        if(!r || typeof r!=="object")throw Error("지도 자료의 계기 행을 확인하세요.");
        const key=stableRowKey(part,g.n,offset+j,r), prev=rows.get(key);
        if(prev) {if(!prev.groups.includes(g.n))prev.groups.push(g.n);}
        else rows.set(key,{key,meter:text(r.m),contract:text(r.c),original:(part==="low_voltage"?currentStatus(part,r.k):text(r.k)).replace(/\s+/g,""),
          address:text(r.f),branch:text(r.branch||g.branch),groups:[g.n]});
        if(++processed%4096===0){await new Promise(done=>setTimeout(done,0));check();}
      }
    }
  }
  for(const {total,spans} of pieces.values()){
    let end=0;for(const [start,next] of spans.sort((a,b)=>a[0]-b[0])){
      if(start!==end)throw Error("분할된 계기 자료에 누락 또는 중복이 있습니다.");end=next;
    }
    if(end!==total)throw Error("분할된 계기 자료를 모두 읽지 못했습니다.");
  }
  return rows;
}

// The portal uses the same default DB, document IDs, and permitted part scopes as the field map.
// Firestore is imported only upon an explicit lookup/export; these screens do not load Kakao.
export async function makeFirebaseReader() {
  const f=await import("https://www.gstatic.com/firebasejs/11.0.0/firebase-firestore.js");
  const db=f.getFirestore(),status=f.collection(db,"statusOverrides"),logs=f.collection(db,"statusLogs"),id=f.documentId();
  async function read(ref,constraints,check) {
    check();const snap=await f.getDocsFromServer(f.query(ref,...constraints));check();
    if(snap.metadata.fromCache || snap.metadata.hasPendingWrites)throw Error("서버의 최신 작업내역을 확인한 뒤 다시 시도하세요.");
    return snap.docs.map(doc=>doc.data());
  }
  const range=p=>[f.where(id,">=",p),f.where(id,"<",p+"\uf8ff")];
  const scope=part=>part==="reinforcement"?range(safeDocId("v2|")):[f.where("workType","==",part)];
  async function partDocs(part,withMemos,check) {
    const refs=[scope(part)];
    if(part==="reinforcement" && withMemos)refs.push(range(safeDocId("markerMemo|reinforcement|")));
    return (await Promise.all(refs.map(c=>read(status,c,check)))).flat().filter(d=>belongs(part,d));
  }
  return {
    watch(part,check,onData,onError){
      check();
      return f.onSnapshot(f.query(status,...scope(part)),{includeMetadataChanges:true},snap=>{
        try{
          check();
          if(snap.metadata.fromCache || snap.metadata.hasPendingWrites)return;
          onData(snap.docs.map(d=>d.data()).filter(d=>belongs(part,d)&&!memo(d)));
        }catch(e){onError(e);}
      },onError);
    },
    all:(part,check)=>partDocs(part,true,check),
    async matched(part,needles,known,check) {
      const docs=[],keys=new Set();
      try {
        for(const [field,values] of needles)for(const batch of chunks(values)) {
          docs.push(...await read(status,[...scope(part),f.where(field,batch.length===1?"==":"in",batch.length===1?batch[0]:batch)],check));
        }
      } catch(e) {
        // Older projects need no new indexes: fall back only to this part's existing map query.
        if(e?.code!=="failed-precondition" || !/index/i.test(e.message||""))throw e;
        return partDocs(part,false,check);
      }
      for(const d of docs)if(belongs(part,d) && !memo(d))keys.add(d.key);
      // Some historic overrides have only the stable key, not searchable meter/contract fields.
      for(const batch of chunks(known.filter(k=>!keys.has(k))))
        docs.push(...await read(status,[f.where(id,"in",batch.map(safeDocId))],check));
      return docs.filter(d=>belongs(part,d));
    },
    async past(part,keys,check) {
      // Exact keys come exclusively from rows in the authorized part's static manifest.
      const docs=[];for(const batch of chunks(keys))docs.push(...await read(logs,[f.where("key","in",batch)],check));
      return docs.filter(d=>belongs(part,d));
    }
  };
}
export function createRecordService({authorize,active,api,reader=makeFirebaseReader,json=readJson,workbook}) {
  const cached=new Map();let dbPromise=null;
  const db=()=>dbPromise || (dbPromise=Promise.resolve().then(reader).catch(e=>{dbPromise=null;throw e;}));
  function start(part,opt) {
    if(!own(PART_INFO,part))throw Error("파트를 다시 선택하세요.");
    const check=()=>{if(opt.signal?.aborted || !active())throw Error("화면 또는 로그인 계정이 변경되었습니다.");};
    const progress=t=>{check();opt.progress?.(t);};check();return {check,progress};
  }
  async function catalog(part,opt,check,progress) {
    const hit=cached.get(part),now=Date.now();
    if(hit && now-hit.at<90000){cached.delete(part);cached.set(part,hit);return hit.rows;}
    cached.delete(part);
    const rows=await loadCatalog(part,json,opt.signal,check,progress);check();
    for(const [key,item] of cached)if(now-item.at>=90000)cached.delete(key);
    cached.set(part,{rows,at:Date.now()});
    // A lookup always covers every allowed part. Reuse compact catalogs between
    // lookups, retaining the largest one and a bounded number of additional rows.
    const biggest=[...cached].reduce((a,b)=>a[1].rows.size>=b[1].rows.size?a:b)[0];
    let extra=[...cached].reduce((n,[k,c])=>n+(k===biggest?0:c.rows.size),0);
    for(const [k,c] of cached){if(extra<=100000)break;if(k!==biggest){cached.delete(k);extra-=c.rows.size;}}
    return rows;
  }
  async function lookup(part,raw,opt={}) {
    const {check,progress}=start(part,opt),q=normalizeNumber(raw);
    if(!q||String(raw).length>120)throw Error("조회할 계기번호 또는 계약번호를 입력하세요.");
    await authorize(part);check();
    const cat=await catalog(part,opt,check,progress), matched=[];
    for(const row of cat.values())if(numbers(q,row))matched.push(row);
    const needles=[];
    for(const field of Object.keys(fieldNames)) {
      const values=new Set([text(raw).trim(),q,...matched.filter(r=>normalizeNumber(r[field])===q).map(r=>r[field])]);
      needles.push([fieldNames[field],[...values].filter(Boolean)]);
    }
    progress("저장된 작업내역 확인 중…");
    const store=await db();check();
    const changes=collectLatest(part,await store.matched(part,needles,matched.map(r=>r.key),check));check();
    const keySet=new Set(matched.map(r=>r.key));
    const missing=matched.filter(r=>!changes.has(r.key)).map(r=>r.key);
    let historic=new Map(),pastUnavailable=false;
    if(missing.length)try {historic=collectLatest(part,await store.past(part,missing,check));check();}
    catch(e){check();if(e?.code==="unauthenticated")throw e;pastUnavailable=true;}
    const items=matched.map(row=>({part,row,change:changes.get(row.key)||null,past:historic.get(row.key)||null,
      pastUnknown:pastUnavailable && !changes.has(row.key),orphan:false}));
    for(const [key,r] of changes)if(!keySet.has(key) && numbers(q,r))
      items.push({part,row:cat.get(key)||{...r,original:""},change:r,past:null,pastUnknown:false,orphan:!cat.has(key)});
    return items;
  }
  async function listChanges(part,opt={}) {
    const {check,progress}=start(part,opt);
    await authorize(part);check();progress("선택한 파트의 작업내역 확인 중…");
    const store=await db();check();
    const docs=await store.all(part,check);check();
    const changes=[...collectLatest(part,docs).values()]
      .sort((a,b)=>b.time-a.time || a.key.localeCompare(b.key));
    if(!changes.length)return {count:0,markers:[],orphan:0};
    const memos=new Map(docs.filter(d=>belongs(part,d)&&memo(d)).map(d=>[d.key,text(d.memo??d.text)]));
    const cat=await catalog(part,opt,check,progress);
    let orphan=0;
    const markers=new Map();
    for(const ch of changes){
      const row=cat.get(ch.key),ids=row?.groups?.length?row.groups:[null];
      if(!row)orphan++;
      for(const id of ids){
        const key=id===null?"missing:"+ch.key:"marker:"+id;
        if(!markers.has(key))markers.set(key,{id:key,address:row?.address||ch.address||"주소 정보 없음",
          branch:row?.branch||ch.branch,orphan:!row,time:0,items:[],memo:id===null?"":memos.get(markerMemoKey(part,id))||""});
        const marker=markers.get(key);marker.time=Math.max(marker.time,ch.time);
        marker.items.push({...ch,meter:row?.meter??ch.meter,contract:row?.contract??ch.contract,
          original:row?row.original:"확인 불가"});
      }
    }
    return {count:changes.length,orphan,markers:[...markers.values()].sort((a,b)=>b.time-a.time||a.id.localeCompare(b.id))};
  }
  async function download(part,opt={}) {
    const {check,progress}=start(part,opt);
    await authorize(part);check();progress("선택한 파트의 작업내역 확인 중…");
    const store=await db();check();
    const docs=await store.all(part,check);check();
    const changes=[...collectLatest(part,docs).values()]
      .sort((a,b)=>b.time-a.time || a.key.localeCompare(b.key));
    if(!changes.length)return {count:0};
    const memos=new Map(docs.filter(d=>belongs(part,d)&&memo(d)).map(d=>[d.key,text(d.memo??d.text)]));
    const cat=await catalog(part,opt,check,progress);
    let orphan=0;
    const label=PART_INFO[part][0], rows=changes.map(ch=>{
      const r=cat.get(ch.key);if(!r)orphan++;
      const notes=r?[...new Set(r.groups.map(g=>memos.get(markerMemoKey(part,g))).filter(Boolean))]:[];
      return [label,r?.contract??ch.contract,r?.meter??ch.meter,r?r.original:"확인 불가",ch.result,ch.worker,
        ch.time?formatWorkTime(ch.time):"",notes.join("\n\n"),r?.address||ch.address,r?"":"현재 지도 데이터에 없는 기록 · 메모 연결 불가"];
    });
    progress(num(rows.length)+"건의 엑셀 생성 중…");await new Promise(resolve=>setTimeout(resolve,0));check();
    const writer=workbook || (await import("./work-xlsx.js?v=52")).createWorkExportWorkbook;check();
    const stamp=formatWorkTime(Date.now()).replace(/[-:]/g,"").replace(" ","_");
    return {count:rows.length,orphan,blob:writer(rows),name:"KDN_MAP_"+label+"_전체변경_"+stamp+".xlsx"};
  }
  async function reset(part,opt={}) {
    const scope="status-and-memos-v2";
    if(opt.scope!==scope)throw Error("최신 화면에서 작업 상태와 마커 메모 삭제 안내를 다시 확인하세요.");
    const {check,progress}=start(part,opt);await authorize(part,"reset");check();
    let statuses=0,memos=0,newer=0,cursor=null;const seen=new Set();
    const counts=()=>"작업 상태 "+num(statuses)+"건 · 마커 메모 "+num(memos)+"건";
    try {
      do {
        check();const p=await api("/api/status/reset-map",{method:"POST",body:{part,cursor,scope},signal:opt.signal});
        if(p?.scope!==scope || ![p.statuses,p.memos,p.newer,p.deleted].every(n=>Number.isSafeInteger(n)&&n>=0) ||
          p.deleted!==p.statuses+p.memos || !(p.next===null || (typeof p.next==="string" && p.next && !seen.has(p.next))))
          throw Error("작업 상태·메모 초기화 응답을 확인할 수 없습니다. 관리 함수와 웹 파일의 버전을 확인하세요.");
        statuses+=p.statuses;memos+=p.memos;newer+=p.newer;cursor=p.next;seen.add(cursor);
        progress("초기화 중 · "+counts()+" 삭제");
      }while(cursor!==null);
      return {scope,deleted:statuses+memos,statuses,memos,newer};
    }catch(e){
      const reason=e.message==="초기화할 파트를 다시 선택하세요." && cursor===null
        ?"메모 초기화를 지원하는 관리 함수가 배포되었는지 확인하세요 (UPDATE_MAP_RESET.cmd).":e.message;
      throw Error("초기화 중단 · 서버에서 확인한 삭제: "+counts()+". "+reason);
    }finally{cached.delete(part);}
  }
  async function watchCounts(part,opt={}){
    const {check,progress}=start(part,opt);await authorize(part);check();
    const cat=await catalog(part,opt,check,progress),store=await db();check();
    let unsubscribe=()=>{},stopped=false;
    const stop=()=>{if(stopped)return;stopped=true;unsubscribe();opt.signal?.removeEventListener("abort",stop);};
    unsubscribe=store.watch(part,check,docs=>{
      if(stopped)return;check();opt.onData?.(markerCounts(part,cat,docs));
    },e=>{if(!stopped)opt.onError?.(e);});
    if(opt.signal?.aborted)stop();else opt.signal?.addEventListener("abort",stop,{once:true});
    return stop;
  }
  async function archivedRows(part,records,opt={}){
    const {check,progress}=start(part,opt);
    if(!records.some(r=>!r.original||!r.meter))return records;
    await authorize(part);check();
    const cat=await catalog(part,opt,check,progress);
    return records.map(r=>{
      const c=cat.get(r.key);
      return c?{...r,meter:r.meter||c.meter,contract:r.contract||c.contract,address:r.address||c.address,original:r.original||c.original}:r;
    });
  }
  return {lookup,listChanges,download,reset,watchCounts,archivedRows,clear:()=>cached.clear()};
}
