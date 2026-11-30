import {getAuth} from "https://www.gstatic.com/firebasejs/11.0.0/firebase-auth.js";
const base="https://kdn-map-lookup.woojin1028.workers.dev";
async function api(path,body){
 const user=getAuth().currentUser;if(!user)throw Error("다시 로그인해 주세요.");
 const raw=body instanceof ArrayBuffer;
 const r=await fetch(base+path,{method:"POST",cache:"no-store",redirect:"error",credentials:"omit",headers:{Authorization:"Bearer "+await user.getIdToken(),"Content-Type":raw?"application/octet-stream":"application/json"},body:raw?body:JSON.stringify(body||{})});
 const j=await r.json();if(!r.ok)throw Error(({DCU_PREFIX_AMBIGUOUS:"앞 8자리가 같은 DCU가 여러 개입니다. 전체 번호를 입력하세요.",ACCESS_DENIED:"사용 권한이 없습니다.",DATA_VERSION_CHANGED:"자료가 변경됐습니다. 다시 시도해 주세요.",UPLOAD_INCOMPLETE:"일부 파일이 누락돼 적용하지 않았습니다."})[j.error]||j.error||("HTTP "+r.status));return j;
}
export function upload(el){
 el.innerHTML='<section class="panel"><label class="field">검침자료 엑셀 (.xlsx)<input type="file" accept=".xlsx"></label><button class="primary">변환 및 반영</button><p role="status">파일을 선택하세요. 완료될 때까지 이 화면을 열어 두세요.</p></section>';
 const f=el.querySelector("input"),btn=el.querySelector("button"),msg=el.querySelector("p");let w,busy=false;
 const set=t=>msg.textContent=t;
 function lock(v){busy=v;btn.disabled=f.disabled=v;el.dataset.lpBusy=v?"yes":"no";for(const selector of ['[data-act="back"]','[data-act="exit"]']){const button=document.querySelector(selector);if(button)button.disabled=v;}}
 const unload=e=>{if(busy){e.preventDefault();e.returnValue="";}};window.addEventListener("beforeunload",unload);
 btn.onclick=()=>{
 const file=f.files[0];if(!file||!file.name.toLowerCase().endsWith(".xlsx"))return set("검침자료 .xlsx 파일을 선택하세요.");
 lock(true);set("1/4 변환 준비 중…");w=new Worker(new URL("./lp-process.js?v=69",import.meta.url));
 const stop=()=>{w?.terminate();w=null;lock(false);};
 w.onerror=()=>{stop();set("처리가 중단되었습니다. 최신 Edge 또는 Chrome에서 PC 여유 공간과 배포 상태를 확인하세요.");};
 w.onmessage=async({data:d})=>{
 if(d.type==="progress")return set(d.text);
 if(d.type==="rpc"){
 const path="/lp-upload/"+d.op+(d.version?"?v="+encodeURIComponent(d.version):"")+(d.key?"&key="+encodeURIComponent(d.key)+"&sizes="+d.lengths.join(","):"");
 try{const result=await api(path,d.bytes??(d.op==="commit"?{inventory:d.inventory,rows:d.rows}:{}));w?.postMessage({id:d.id,result});}catch(e){w?.postMessage({id:d.id,error:e.message});}return;
 }
 if(d.type==="error"){stop();set("중단: "+d.text);return;}
 if(d.type==="done"){
 const {rows,version}=d.result;let extra="";set("새 자료 적용 완료 · 이전 자료 정리 중…");
 try{while((await api("/lp-upload/clean?v="+version)).more){}}catch{extra=" · 이전 자료 정리 상태 확인 필요";}
 stop();set("검침자료 적용 완료 · "+Object.entries(rows).map(([k,n])=>k+" "+n.toLocaleString()+"건").join(" / ")+extra);
 }};
 w.postMessage({file});
 };
 return ()=>{window.removeEventListener("beforeunload",unload);w?.terminate();};
}
export function lookup(){
 if(document.querySelector("#kdn-lp"))return;
 const d=document.createElement("dialog");d.id="kdn-lp";d.style.cssText="width:min(90vw,500px);max-height:80dvh;overflow:auto;border:1px solid #ddd;border-radius:16px;padding:18px;color:#102638";
 d.innerHTML='<form><div style="display:flex;justify-content:space-between;align-items:center"><strong>LP확인</strong><button type="button" aria-label="닫기">닫기</button></div><p><select aria-label="검색 종류"><option value="meter">계기번호</option><option value="contract">계약번호</option><option value="mac">모뎀 MAC</option><option value="dcu">DCU ID(전산화번호)</option></select> <input aria-label="검색할 번호" placeholder="검색할 번호" style="width:45%"> <button>검색</button></p></form><p role="status"></p><section></section><button class="more" hidden>더 보기</button>';
 document.body.append(d);d.showModal();const form=d.querySelector("form"),msg=d.querySelector("[role=status]"),out=d.querySelector("section"),more=d.querySelector(".more");let gen=0,last,next=null,version;
 form.querySelector("button").onclick=()=>d.close();d.onclose=()=>{gen++;d.remove();};
 function field(host,title,value,copy=false){if(!value)return;const line=document.createElement("div");line.style.cssText="margin:.35em 0;overflow-wrap:anywhere";line.textContent=title+" : "+value+" ";if(copy){const b=document.createElement("button");b.type="button";b.textContent="복사";b.onclick=async()=>{try{await navigator.clipboard.writeText(String(value));b.textContent="복사됨";}catch{msg.textContent="복사하지 못했습니다. 값을 선택해 복사해 주세요.";}};line.append(b);}host.append(line);}
 const selector=form.querySelector("select"),input=form.querySelector("input");
 selector.onchange=()=>{input.placeholder=selector.value==="dcu"?"전체 또는 앞 8자리":"검색할 번호";};
 function modemList(j,n){
  if(!j.dcu){msg.textContent="일치하는 DCU가 없습니다.";return;}
  field(out,"DCU ID(전산화번호)",j.dcu,true);field(out,"DCU 상태",j.dcu_state||"미확인");
  msg.textContent="연결 계기 "+j.total.toLocaleString()+"대";
  for(const group of j.modems){
   const block=document.createElement("article");block.style.cssText="padding:8px 0;border-top:1px solid #ddd";out.append(block);
   field(block,"모뎀 MAC",group.mac||"미등록",!!group.mac);
   const details=document.createElement("details"),summary=document.createElement("summary"),list=document.createElement("div"),btn=document.createElement("button"),status=document.createElement("p");
   summary.textContent="계기 "+group.count+"대 펼치기";btn.textContent="더 보기";btn.hidden=true;block.append(details);details.append(summary,list,status,btn);
   let loaded=false,offset=0,busy=false;
   async function load(){if(busy||offset===null)return;busy=true;btn.disabled=true;status.textContent="조회 중…";
    try{const hit=await api("/lp-search",{kind:"dcu",view:"meters",key:j.dcu,mac:group.mac,version:j.version,offset});
     if(n!==gen)return;
     for(const row of hit.rows){const item=document.createElement("div");item.style.cssText="padding:6px 10px;border-left:2px solid #ddd";list.append(item);field(item,"계기번호",row.meter,true);field(item,"계약번호",row.contract,true);field(item,"검침상태",row.reading);}
     loaded=true;offset=hit.next_offset;btn.hidden=offset===null;btn.textContent="더 보기";status.textContent="";
    }catch(e){status.textContent=e.message;btn.hidden=false;btn.textContent="다시 시도";}finally{busy=false;btn.disabled=false;}}
   btn.onclick=load;details.ontoggle=()=>{summary.textContent="계기 "+group.count+"대 "+(details.open?"접기":"펼치기");if(details.open&&!loaded)load();};
  }
 }
 async function go(append){const n=++gen;if(!append){last={kind:form.querySelector("select").value,key:form.querySelector("input").value.trim()};next=null;version=null;out.replaceChildren();}more.hidden=true;if(!last.key){msg.textContent="검색할 번호를 입력하세요.";return;}msg.textContent="조회 중…";
 try{if(last.kind==="dcu"){const j=await api("/lp-search",{...last,view:"modems"});if(n===gen){if(!Array.isArray(j.modems))throw Error("Cloudflare Worker 업데이트를 먼저 적용해 주세요.");modemList(j,n);}return;}
 const j=await api("/lp-search",append?{...last,offset:next,version}:last);if(n!==gen)return;
 if(!append&&last.kind==="dcu"&&j.dcu_state){field(out,"DCU ID(전산화번호)",last.key,true);field(out,"DCU 상태",j.dcu_state);}
 for(const r of j.rows){const card=document.createElement("article");card.style.cssText="border-top:1px solid #ddd;padding:8px 0";for(const [k,label] of [["meter","계기번호"],["contract","계약번호"],["mac","모뎀 MAC"],["dcu","DCU ID(전산화번호)"]])field(card,label,r[k],true);field(card,"검침상태",r.reading);field(card,"DCU 상태",r.dcu_state);field(card,"인입망통신",r.network);out.append(card);}
 msg.textContent="일치하는 계기 "+j.total.toLocaleString()+"건";next=j.next_offset;version=j.version;more.hidden=next==null;
 }catch(e){if(n===gen)msg.textContent=e.message;}}
 form.onsubmit=e=>{e.preventDefault();go(false);};more.onclick=()=>go(true);form.querySelector("input").focus();
}
