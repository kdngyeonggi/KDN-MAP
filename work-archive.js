import {formatWorkTime} from "./work-keys.js?v=51";
import {createWorkExportWorkbook,createWorkExcelZip} from "./work-xlsx.js?v=77";
const slots={1:"설치전",2:"설치후",3:"신호"};
const extra=["모뎀 유형","모뎀 MAC","봉인번호 1","봉인번호 2","봉인번호 3","계기타입","모뎀 통신사","모뎀 제조사","비고1","비고2","사진(설치전)","사진(설치후)","사진(신호)"];
const fields=["modemType","mac","seal1","seal2","seal3","meterType","carrier","manufacturer","remark1","remark2"];
const dayOf=ms=>new Date(ms+9*3600000).toISOString().slice(0,10);
const safe=v=>String(v??"").trim().replace(/[<>:"/\\|?*\x00-\x1f]/g,"_").slice(0,100)||"계기번호없음";
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const num=v=>Number(v||0).toLocaleString("ko-KR");
const highPart="high_voltage";
export function fileNames(label,date){
 const compact=date.replaceAll("-","");
 return {xlsx:safe(label)+"_"+compact+".xlsx",zip:safe(label)+"_사진_"+compact+".zip"};
}
export function assembleArchive(label,part,date,records){
 const names=fileNames(label,date), photos=[], used=new Set(), high=part===highPart;
 const rows=records.map((r,index)=>{
  const paths=[1,2,3].map(slot=>{
   if(!high||!r.id||!r.slots?.includes(slot))return "";
   const filename=safe(r.meter)+"("+slots[slot]+").jpg";
   let path="사진/"+filename;
   if(used.has(path.toLowerCase()))path="사진/기록-"+(index+1)+"/"+filename;
   used.add(path.toLowerCase());photos.push({id:r.id,slot,path});return path;
  });
  const base=r.photoOnly?[label,"",r.meter,"","","","","","",""]:[label,r.contract,r.meter,r.original,r.status,r.worker,formatWorkTime(r.ts),r.memo,r.address,
   !r.original&&!r.meter?"이전 지도 자료에서 원본 정보를 확인할 수 없음":""];
  return high?[...base,...fields.map(k=>r.install?.[k]??""),...paths]:base;
 });
 return {...names,photos,workbook:createWorkExportWorkbook(rows,high?extra:[])};
}
function download(blob,name){
 const url=URL.createObjectURL(blob),a=document.createElement("a");
 try{a.href=url;a.download=name;document.body.append(a);a.click();}
 finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),60000);}
}
function shift(month,delta){
 const [y,m]=month.split("-").map(Number);
 return new Date(Date.UTC(y,m-1+delta,1)).toISOString().slice(0,7);
}
function monthGrid(month,days,selected,multi=null){
 const [y,m]=month.split("-").map(Number), lead=new Date(Date.UTC(y,m-1,1)).getUTCDay(), n=new Date(Date.UTC(y,m,0)).getUTCDate();
 return '<div class="kdn-archive-grid" role="group" aria-label="작업 기록 달력">'+
 ["일","월","화","수","목","금","토"].map(d=>'<b class="kdn-weekday">'+d+'</b>').join("")+"<span></span>".repeat(lead)+
 Array.from({length:n},(_,i)=>{
  const date=month+"-"+String(i+1).padStart(2,"0"), data=days?.[date], label=!days?"확인 중":data===true?"있음":data===false||date>dayOf(Date.now())?"없음":"미확인";
  const marked=multi?multi.has(date):date===selected;
  return '<button type="button" data-date="'+date+'" data-has-records="'+(data===true)+'" aria-pressed="'+marked+'" aria-label="'+date+' '+label+'"'+(multi&&data!==true&&!marked?' disabled':'')+'><strong>'+(i+1)+'</strong><span class="'+(data===true?"present":"")+'">'+label+'</span></button>';
 }).join("")+"</div>";
}
export function mountWorkArchive(el,{part,label,partNav,bindParts,onPart,api,canDelete,records,lock}){
 const high=part===highPart, life=new AbortController(), signal=life.signal;
 let date=dayOf(Date.now()), month=date.slice(0,7), days=null, daily=null, seq=0, busy=false;
 let calendarError="", stopCounts, countsScope, prepared=false;
 const monthCache=new Map(), selectedDays=new Set();
 let multiMode=false;
 const route=(p,values)=>"/api/records/"+p+"?"+new URLSearchParams({part,...values});
 const post=(p,body)=>api("/api/records/"+p,{method:"POST",body:{part,...body},signal});
 el.innerHTML='<section class="panel"><h3>대상 파트</h3>'+partNav+'</section>'+
  '<div class="panes"><section class="panel kdn-archive-panel"><div class="tinylabel">01 / ARCHIVE</div><div id="kdnArchiveDates"></div></section>'+
  '<section class="panel kdn-archive-panel"><div class="tinylabel">02 / DOWNLOAD</div><h3>선택 일자 작업내역</h3><div class="kdn-archive-daybar"><p id="kdnArchiveDay"></p><button type="button" data-action="reloadDay" class="sub kdn-archive-control">선택일 내역 확인</button></div><div id="kdnArchiveActions"></div><p id="kdnArchiveMsg" class="notice" role="status"></p>'+
  (canDelete?'<div class="kdn-archive-count"><div class="kdn-archive-countbar"><h4>실시간 마커 변경현황</h4><button type="button" data-action="watchCounts" class="sub kdn-archive-control" aria-pressed="false">실시간 현황 보기</button></div><div aria-label="마커 변경 건수">'+["모뎀설치","작업불가","재방문"].map(n=>'<span>'+n+' <b data-live="'+n+'">—</b>건</span>').join("")+'</div><p id="kdnArchiveCountMsg" class="mini">버튼을 눌렀을 때만 실시간 현황을 조회합니다.</p><div class="kdn-archive-reset"><button type="button" data-action="resetMap" class="danger kdn-archive-button">지도만 초기화</button></div><p class="mini">선택한 파트 전체 지도에 적용됩니다. 저장된 작업 이력과 사진은 유지됩니다.</p></div>':"")+
  '</section></div>';
 const $=q=>el.querySelector(q);
 const msg=(text,error=false)=>{if(signal.aborted)return;const node=$("#kdnArchiveMsg");node.className="notice"+(error?" err":"");node.textContent=text;};
 const beforeLeave=e=>{if(busy){e.preventDefault();e.returnValue="";}};
 function paint(){
  if(signal.aborted)return;
  const count=selectedDays.size;
  $("#kdnArchiveDates").innerHTML='<div class="kdn-archive-heading"><h3>'+"작업 기록 달력"+'</h3>'+
   '<div class="kdn-archive-calendar-actions"><button type="button" data-action="multiMode" class="sub kdn-archive-control" aria-pressed="'+multiMode+'">'+(multiMode?"여러 날짜 선택 종료":"여러 날짜 선택")+'</button>'+
   (canDelete&&!multiMode?'<button type="button" id="kdnMonthDelete" class="danger kdn-archive-button">당월 전체기록 삭제</button>':"")+'</div></div>'+
   (multiMode?'<p class="mini kdn-archive-multi-tip">기록이 있는 날짜를 눌러 선택하거나 해제할 수 있습니다. 달을 바꿔도 선택은 유지됩니다.</p>':"")+
   '<div class="kdn-archive-month"><button type="button" data-month="-1" aria-label="이전 달">‹</button><b>'+month+'</b><button type="button" data-month="1" aria-label="다음 달">›</button></div>'+monthGrid(month,days,date,multiMode?selectedDays:null)+(calendarError?'<p class="notice err">'+esc(calendarError)+'</p>':"")+
   (days&&!prepared&&month+"-01"<dayOf(Date.now())?'<div class="kdn-archive-month-check"><button type="button" data-action="prepareMonth" class="sub kdn-archive-control">당월 작업이력 확인</button><p class="mini">선택한 달의 이전 날짜에 기록이 있는지 확인합니다.</p></div>':"")+
   '<p class="mini">한국시간 기준'+(canDelete?" · 전체기록 삭제 대상: "+month:"")+'</p>';
  const daysChosen=[...selectedDays].sort();
  const control=$("[data-action=reloadDay]");
  control.hidden=multiMode;
  if(multiMode){
   $("#kdnArchiveDay").textContent="선택한 날짜 "+num(count)+"일";
   $("#kdnArchiveActions").innerHTML='<button type="button" data-action="multiExcel" '+(!count?'disabled':'')+' class="primary kdn-archive-button">선택일 엑셀 다운로드</button>'+
    (canDelete?'<button type="button" data-action="multiDelete" '+(!count?'disabled':'')+' class="danger kdn-archive-button">선택일 엑셀내역 삭제</button>':'')+
    (count?'<p class="mini kdn-archive-selected-days" aria-label="선택한 날짜 목록">'+daysChosen.join(" · ")+'</p>':'');
  }else{
  const total=daily?.filter(r=>!r.photoOnly).length, photos=daily?.reduce((n,r)=>n+(r.slots?.length||0),0);
  $("#kdnArchiveDay").textContent=date+(daily?' · 작업내역 '+num(total)+'건'+(high?' · 사진 '+num(photos)+'장':''):days?.[date]===true?' · 저장된 내역 있음':days?.[date]===false?' · 저장된 내역 없음':'');
  $("#kdnArchiveActions").innerHTML='<button type="button" data-action="excel" class="primary kdn-archive-button">엑셀 다운로드</button>'+
   (canDelete?'<button type="button" data-action="deleteExcel" class="danger kdn-archive-button" '+(!total?"disabled":"")+'>엑셀내역 삭제</button>':"")+
   (high?'<button type="button" data-action="zip" class="sub kdn-archive-button">사진 다운로드</button>'+
   (canDelete?'<button type="button" data-action="deletePhotos" class="danger kdn-archive-button" '+(!photos?"disabled":"")+'>사진내역 삭제</button>':""):"");

  }
  el.querySelectorAll("[data-part], [data-action=reloadDay], [data-action=watchCounts]").forEach(b=>b.disabled=busy);
  if(canDelete)$("[data-action=resetMap]").disabled=busy;
  if(busy)el.querySelectorAll("button,input,select").forEach(b=>b.disabled=true);
 }
 function changeDate(next){
  if(busy||!/^(20\d\d)-\d\d-\d\d$/.test(next)||!Number.isFinite(Date.parse(next)))return;
  const monthChanged=next.slice(0,7)!==month;
  date=next;month=next.slice(0,7);
  if(monthChanged){const cached=monthCache.get(month);days=cached?.days||null;prepared=!!cached?.prepared;calendarError="";}
  void refresh(!days);
 }
 function acceptMonth(m,result){
  days={...(result?.days||{})};prepared=!!result?.prepared;calendarError="";
  monthCache.set(m,{days,prepared});
 }
 function acceptDay(d,records){
  daily=Array.isArray(records)?records:[];
  if(days){days={...days,[d]:daily.length>0};monthCache.set(month,{days,prepared});}
  paint();
 }
 async function refresh(reloadMonth=true,preserveMessage=false,loadDay=false){
  const current=++seq,d=date,m=month;
  daily=null;paint();
  if(!preserveMessage)msg(loadDay?"작업내역 확인 중…":"");
  const requests=loadDay?[api(route("day",{date:d}),{signal}).then(r=>{
   if(current!==seq||signal.aborted)return;
   acceptDay(d,r.records);
   if(!preserveMessage)msg(daily.length?"":"해당 날짜에 저장된 작업내역이 없습니다.");
  }).catch(e=>{if(current===seq)msg("작업내역 조회 실패: "+e.message,true);})]:[];
  if(reloadMonth)requests.push(api(route("month",{month:m}),{signal}).then(r=>{
   if(current!==seq||signal.aborted)return;acceptMonth(m,r);paint();
  }).catch(e=>{if(current===seq&&!signal.aborted){calendarError="달력 조회 실패: "+e.message;paint();}}));
  await Promise.all(requests);
 }
 async function withBusy(fn){
  if(busy)return;busy=true;lock(true);paint();window.addEventListener("beforeunload",beforeLeave);
  try{await fn();}catch(e){msg(e.message,true);}
  finally{busy=false;lock(false);window.removeEventListener("beforeunload",beforeLeave);paint();}
 }
 async function readSelectedDay(){
  const r=await api(route("day",{date}),{signal});
  acceptDay(date,r.records);return daily;
 }
 async function files(){
  const data=await readSelectedDay();
  if(!data.length)throw Error("해당 날짜에 저장된 작업내역이 없습니다.");
  let enriched=data;
  if(data.some(r=>!r.photoOnly&&(!r.original||!r.meter))){
   try{enriched=await (await records()).archivedRows(part,data,{signal,progress:t=>msg(t)});}
   catch(e){if(signal.aborted)throw e;}
  }
  if(signal.aborted)throw Error("화면이 변경됐습니다.");
  return assembleArchive(label,part,date,enriched);
 }
 async function exportFiles(zip){
  msg(zip?"엑셀과 사진 파일을 준비하는 중…":"엑셀 파일을 준비하는 중…");
  const f=await files();if(!zip){if(!daily.some(r=>!r.photoOnly))throw Error("선택 날짜에 엑셀 작업내역이 없습니다.");const plain=daily.some(r=>r.photoOnly)?assembleArchive(label,part,date,daily.filter(r=>!r.photoOnly)).workbook:f.workbook;download(plain,f.xlsx);msg("엑셀 다운로드 요청을 완료했습니다.");return;}
  if(!f.photos.length)throw Error("선택 날짜에 저장된 사진이 없습니다.");
  const entries=Object.create(null);entries[f.xlsx]=new Uint8Array(await f.workbook.arrayBuffer());
  let size=entries[f.xlsx].length, done=0;
  for(let i=0;i<f.photos.length;i+=4){
   const batch=f.photos.slice(i,i+4);
   const out=await Promise.all(batch.map(x=>api(route("photo",{id:x.id,slot:x.slot}),{blob:true,signal})));
   for(const [j,b] of out.entries()){
    if(!/^image\/jpeg(?:$|;)/i.test(b.type))throw Error("사진 파일 형식을 확인할 수 없습니다.");
    size+=b.size;if(size>250*1024*1024)throw Error("사진 ZIP이 250MB를 넘습니다. 하루 등록 사진 수를 확인하세요.");
    entries[batch[j].path]=new Uint8Array(await b.arrayBuffer());done++;
   }
   msg("사진 내려받는 중 · "+num(done)+" / "+num(f.photos.length));
  }
  if(!signal.aborted){download(createWorkExcelZip(entries,"application/zip"),f.zip);msg("사진 ZIP 다운로드 요청을 완료했습니다.");}
 }
 function deletePhotos(){
  const chosen=date;
  if(!confirm(label+" "+chosen+"의 사진을 영구 삭제할까요? 엑셀 작업내역은 유지됩니다."))return;
  void withBusy(async()=>{
   const ids=(await readSelectedDay()).filter(r=>r.slots?.length&&r.id).map(r=>r.id);
   let count=0;for(let i=0;i<ids.length;i+=12){msg("사진 삭제 중 · "+num(count)+"장");count+=(await post("photos/delete",{date:chosen,ids:ids.slice(i,i+12)})).count;}
   msg("사진 "+num(count)+"장 삭제 완료");await refresh(true,true);
  });
 }
 function resetMap(){
  if(!confirm(label+" 파트의 지도만 초기화할까요? 선택한 날짜와 관계없이 이 파트 전체의 현재 작업 상태와 마커 메모를 지웁니다. 저장된 작업 이력과 사진은 유지됩니다."))return;
  if(!confirm(label+" 지도 초기화를 실행할까요? 삭제한 마커 메모는 복구할 수 없습니다."))return;
  void withBusy(async()=>{
   msg("지도 초기화 준비 중…");
   const r=await (await records()).reset(part,{scope:"status-and-memos-v2",signal,progress:t=>msg(t)});
   msg("지도 초기화 완료 · 작업 상태 "+num(r.statuses)+"건 · 마커 메모 "+num(r.memos)+"건"+
    (r.newer?" · 초기화 시작 이후의 변경 "+num(r.newer)+"건은 유지했습니다.":""));
   monthCache.clear();await refresh(true,true);
  });
 }
 async function multiDownload(){
  const requested=[...selectedDays].sort(), groups=[];
  let allRows=0;
  for(const [i,d] of requested.entries()){
   msg("엑셀 준비 중 · "+(i+1)+" / "+requested.length+"일 · "+d);
   let result;
   try{result=await api(route("day",{date:d}),{signal});}
   catch(e){throw Error(d+" 조회 실패: "+e.message+" · 엑셀은 생성하지 않았습니다.");}
   const rows=(result.records||[]).filter(r=>!r.photoOnly).sort((a,b)=>(a.ts||0)-(b.ts||0));
   if(rows.length){groups.push(...rows);allRows+=rows.length;}
   if(allRows>1048575)throw Error("엑셀에 담을 수 있는 행 수를 넘었습니다. 날짜를 나눠서 받으세요.");
  }
  if(!groups.length)throw Error("선택한 날짜에 저장된 엑셀 작업내역이 없습니다.");
  let enriched=groups;
  if(groups.some(r=>!r.original||!r.meter)){
   try{enriched=await (await records()).archivedRows(part,groups,{signal,progress:t=>msg(t)});}
   catch(e){if(signal.aborted)throw e;}
  }
  if(signal.aborted)return;
  const first=requested[0], last=requested.at(-1), period=first===last?first:first+"_"+last;
  const result=assembleArchive(label,part,period,enriched);
  download(result.workbook,result.xlsx);
  msg("엑셀 다운로드 요청 완료 · "+num(requested.length)+"일 선택 · "+num(allRows)+"건");
 }
 async function purgePeriod(chosen,wholeMonth,onProgress){
  for(const kind of (high?["archive","logs","live"]:["logs","live"])){
   let pages=0,cursor=null;
   do{
    if(signal.aborted)throw Error("화면이 변경되어 남은 삭제 작업을 중단했습니다.");
    if(++pages>10000)throw Error("아직 삭제되지 않은 기록이 있습니다. 다시 확인 후 실행하세요.");
    const path=wholeMonth?"month/delete":"excel/delete", scope=wholeMonth?{month:chosen}:{date:chosen};
    const r=await post(path,{...scope,kind,confirm:part+" "+chosen,cursor});
    onProgress(r);cursor=r.more?r.cursor:null;
   }while(cursor);
  }
 }
 function deleteSelectedDates(){
  if(!canDelete||!selectedDays.size)return;
  const requested=[...selectedDays].sort();
  if(!confirm(label+" · "+requested.length+"일의 엑셀 작업내역, 작업 상태, 마커 메모를 영구 삭제할까요?\n"+requested.join(", ")+(high?"\n사진은 유지됩니다.":"")))return;
  void withBusy(async()=>{
   let done=0,count=0,failure=null;
   for(const chosen of requested){
    monthCache.delete(chosen.slice(0,7));
    msg("선택일 삭제 중 · "+(done+1)+" / "+requested.length+"일 · "+chosen);
    try{await purgePeriod(chosen,false,r=>{count+=r.count;});}
    catch(e){failure={date:chosen,error:e};break;}
    selectedDays.delete(chosen);done++;
   }
   if(!signal.aborted)await refresh(true,true);
   if(failure){
    msg(done+"일 완료 · "+failure.date+" 처리 중 중단: "+failure.error.message+" · 해당 날짜는 일부 삭제됐을 수 있습니다.",true);
    return;
   }
   msg("선택일 삭제 완료 · "+num(done)+"일 · 처리된 작업기록·상태·메모 "+num(count)+"건");
  });
 }
 function deleteRecords(wholeMonth){
  const chosen=wholeMonth?month:date, title=label+" "+chosen;
  if(wholeMonth){
   if(!confirm(title+"의 작업 상태, 변경 이력, 마커 메모"+(high?", 사진":"")+"를 모두 삭제할까요? 다른 월과 파트는 유지됩니다."))return;
   if(prompt('삭제를 확인하려면 "'+title+'"를 입력하세요.')?.trim()!==title)return;
  }else{
   if(!confirm(title+"의 엑셀 작업내역, 작업 상태, 마커 메모를 삭제할까요?"+(high?" 사진은 유지됩니다.":"")))return;
   if(!confirm("선택한 작업일의 엑셀내역을 영구 삭제하시겠습니까?"))return;
  }
  void withBusy(async()=>{
   let count=0,photos=0;
   msg("기록 삭제 중…");
   await purgePeriod(chosen,wholeMonth,r=>{
    count+=r.count;photos+=r.photos;msg("기록 삭제 중 · "+num(count)+"건");
   });
   msg((wholeMonth?"전체기록":"엑셀내역")+" 삭제 완료 · 작업 기록·상태·메모 "+num(count)+"건"+(high&&wholeMonth?" · 사진 "+num(photos)+"장":""));await refresh(true,true);
  });
 }
 const click=e=>{
  if(busy)return;
  const target=e.target.closest("button");if(!target)return;
  if(target.dataset.month){const m=shift(month,Number(target.dataset.month));changeDate(m==dayOf(Date.now()).slice(0,7)?dayOf(Date.now()):m+"-01");}
  else if(target.dataset.date){
   const clicked=target.dataset.date;
   if(!multiMode)changeDate(clicked);
   else{
    if(selectedDays.has(clicked))selectedDays.delete(clicked);
    else if(days?.[clicked]===true)selectedDays.add(clicked);
    paint();
    $(`[data-date="${clicked}"]`)?.focus({preventScroll:true});
   }
  }
  else if(target.dataset.action==="multiMode"){
   multiMode=!multiMode;selectedDays.clear();msg("");paint();
   $("[data-action=multiMode]")?.focus({preventScroll:true});
  }
  else if(target.dataset.action==="multiExcel"&&multiMode&&selectedDays.size)void withBusy(multiDownload);
  else if(target.dataset.action==="multiDelete"&&multiMode&&canDelete)deleteSelectedDates();
  else if(target.id==="kdnMonthDelete"&&canDelete)deleteRecords(true);
  else if(target.dataset.action==="prepareMonth")void withBusy(async()=>{
   msg("당월 작업이력을 확인하는 중…");
   const result=await post("month/prepare",{month});acceptMonth(month,result);paint();
   msg("당월 작업이력을 확인했습니다.");
  });
  else if(target.dataset.action==="watchCounts"&&canDelete)void toggleCounts();
  else if(target.dataset.action==="reloadDay")void refresh(false,false,true);
  else if(target.dataset.action==="excel")void withBusy(()=>exportFiles(false));
  else if(target.dataset.action==="zip"&&high)void withBusy(()=>exportFiles(true));
  else if(target.dataset.action==="resetMap"&&canDelete)resetMap();
  else if(target.dataset.action==="deleteExcel"&&canDelete)deleteRecords(false);
  else if(target.dataset.action==="deletePhotos"&&high&&canDelete)deletePhotos();
 };
 el.addEventListener("click",click,{signal});
 bindParts(p=>{if(!busy)onPart(p);});
 async function toggleCounts(){
  const control=$("[data-action=watchCounts]"), info=$("#kdnArchiveCountMsg");
  if(countsScope){
   countsScope.abort();countsScope=null;stopCounts?.();stopCounts=null;
   control.textContent="실시간 현황 보기";control.setAttribute("aria-pressed","false");info.textContent="실시간 조회를 멈췄습니다.";
   return;
  }
  const scope=new AbortController();countsScope=scope;
  control.textContent="실시간 조회 끄기";control.setAttribute("aria-pressed","true");info.textContent="실시간 연결 중…";
  try{
   const s=await records();if(signal.aborted||scope.signal.aborted)return;
   const stop=await s.watchCounts(part,{signal:scope.signal,
    progress:t=>{if(!scope.signal.aborted)info.textContent=t;},
    onData:counts=>{if(scope.signal.aborted)return;for(const n of el.querySelectorAll("[data-live]"))n.textContent=num(counts[n.dataset.live]);info.textContent="실시간 연결됨 · 마커 기준";},
    onError:()=>{if(!scope.signal.aborted)info.textContent="실시간 현황을 확인할 수 없습니다.";}});
   if(signal.aborted||scope.signal.aborted)stop();else stopCounts=stop;
  }catch(e){if(!signal.aborted&&!scope.signal.aborted){
   countsScope=null;control.textContent="실시간 현황 보기";control.setAttribute("aria-pressed","false");info.textContent="실시간 현황을 불러오지 못했습니다.";
  }}
 }
 void refresh();
 return ()=>{life.abort();countsScope?.abort();stopCounts?.();window.removeEventListener("beforeunload",beforeLeave);};
}
