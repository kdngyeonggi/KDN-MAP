import {getAuth} from "https://www.gstatic.com/firebasejs/11.0.0/firebase-auth.js";
const base="https://kdn-map-lookup.woojin1028.workers.dev";
async function api(path,body){
 const user=getAuth().currentUser;if(!user)throw Error("다시 로그인해 주세요.");
 const raw=body instanceof ArrayBuffer;
 const r=await fetch(base+path,{method:"POST",cache:"no-store",redirect:"error",credentials:"omit",headers:{Authorization:"Bearer "+await user.getIdToken(),"Content-Type":raw?"application/octet-stream":"application/json"},body:raw?body:JSON.stringify(body||{})});
 const j=await r.json();if(!r.ok)throw Error(({DCU_PREFIX_AMBIGUOUS:"앞 8자리가 같은 DCU가 여러 개입니다. 전체 번호를 입력하세요.",ACCESS_DENIED:"사용 권한이 없습니다.",DATA_VERSION_CHANGED:"자료가 변경됐습니다. 다시 시도해 주세요.",HIGH_DATA_NOT_READY:"고압 LP자료가 아직 등록되지 않았습니다.",REAL_DATA_NOT_READY:"공통 LP자료가 아직 등록되지 않았습니다.",UPLOAD_INCOMPLETE:"일부 파일이 누락돼 적용하지 않았습니다."})[j.error]||j.error||("HTTP "+r.status));return j;
}

function styles(){
 if(document.getElementById('kdn-lp-style'))return;
 const css=document.createElement('style');css.id='kdn-lp-style';css.textContent=`
#kdn-lp,.lp-upload{--lp-ink:#172e29;--lp-muted:#66766d;--lp-line:#dce4da;--lp-green:#245b4a;--lp-yellow:#f7cb45;font:14px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","Malgun Gothic",sans-serif;letter-spacing:-.02em;color:var(--lp-ink)}
#kdn-lp,#kdn-lp *,.lp-upload *{box-sizing:border-box}
#kdn-lp{width:min(640px,calc(100vw - 24px));max-width:640px;max-height:88dvh;overflow:auto;border:1px solid #d7e0d4;border-radius:24px;padding:0;background:#f4f6f0;box-shadow:0 28px 90px #10292142}
#kdn-lp::backdrop{background:#1229228c;backdrop-filter:blur(4px)}
#kdn-lp button,#kdn-lp input,#kdn-lp select,.lp-upload button{font:inherit}
#kdn-lp button,.lp-upload button{cursor:pointer}
#kdn-lp [hidden],.lp-upload [hidden]{display:none!important}
#kdn-lp :focus-visible,.lp-upload :focus-visible{outline:3px solid #1c8070;outline-offset:3px}
#kdn-lp .lp-head{display:flex;justify-content:space-between;align-items:center;gap:16px;background:#18352d;color:#fffdf2;padding:25px 28px}
#kdn-lp .lp-eyebrow,.lp-upload .lp-eyebrow{display:block;font-size:10px;font-weight:800;letter-spacing:.15em;color:#c3d4c5;margin-bottom:5px}
#kdn-lp h2{font-size:27px;letter-spacing:-.05em;margin:0;line-height:1.25}
#kdn-lp .lp-head p{margin:6px 0 0;font-size:12px;color:#cbd9cc}
#kdn-lp .lp-close{flex-shrink:0;border:1px solid #526c5e;background:#ffffff0c;color:#fffdf2;border-radius:12px;width:42px;height:42px;font-size:25px;line-height:1}
#kdn-lp .lp-body{padding:23px 26px 26px}
#kdn-lp .lp-searchbox{padding:18px;background:#fffefa;border:1px solid var(--lp-line);border-radius:16px}
#kdn-lp .lp-searchlabel{display:block;font-size:12px;font-weight:750;margin-bottom:9px;color:var(--lp-green)}
#kdn-lp .lp-searchrow{display:grid;grid-template-columns:1fr 1.38fr auto;gap:8px}
#kdn-lp input,#kdn-lp select{min-width:0;width:100%;height:45px;border:1px solid #bdcbbb;background:#fff;border-radius:10px;padding:8px 10px;color:var(--lp-ink);font-size:13px}
#kdn-lp .lp-searchbtn{border:1px solid #e3b936;background:var(--lp-yellow);font-weight:800;border-radius:10px;padding:9px 18px;color:#302b17}
#kdn-lp .lp-status{font-size:13px;color:#526b5a;margin:17px 2px 12px;overflow-wrap:anywhere}
#kdn-lp .lp-status:empty{display:none}
#kdn-lp .lp-results{display:grid;gap:12px}
#kdn-lp .lp-card{border:1px solid var(--lp-line);background:#fffefa;border-radius:16px;padding:17px 18px;min-width:0}
#kdn-lp .lp-field{display:grid;grid-template-columns:126px minmax(0,1fr) auto;align-items:start;gap:9px;padding:7px 0;overflow-wrap:anywhere;border-bottom:1px solid #edf0e9}
#kdn-lp .lp-field:last-child{border-bottom:0}
#kdn-lp .lp-label{font-size:12px;color:var(--lp-muted);padding-top:3px}
#kdn-lp .lp-value{font-weight:650;font-size:14px;font-variant-numeric:tabular-nums;min-width:0;padding-top:1px}
#kdn-lp .lp-copy{font-size:11px;color:#446050;border:1px solid #d7dfd2;border-radius:7px;padding:3px 8px;background:#f6f8f1;white-space:nowrap}
#kdn-lp .lp-chip{display:inline-block;border-radius:7px;padding:2px 9px;font-size:12px;background:#edf1e8;color:#53624f}
#kdn-lp .lp-chip.ok{background:#e0eee3;color:#245d3b}#kdn-lp .lp-chip.fail{background:#fff0d6;color:#85570f}
#kdn-lp .lp-dcu{background:#eaf0e5;border-color:#d1ddca}
#kdn-lp .lp-modem-title{font-size:10px;letter-spacing:.12em;color:#7b8d77;font-weight:800;margin:0 0 6px}
#kdn-lp details{margin-top:14px}
#kdn-lp summary{list-style:none;display:flex;justify-content:space-between;align-items:center;gap:12px;border:1px solid #b7cdb3;border-radius:11px;background:#edf4e7;color:#245b3f;cursor:pointer;padding:11px 14px;font-weight:750;font-size:13px;min-height:46px;box-shadow:0 2px 0 #dce7d5}
#kdn-lp summary::-webkit-details-marker{display:none}
#kdn-lp summary:hover{background:#e0edd8;border-color:#8da984}
#kdn-lp summary::after{content:'⌄';font-size:20px;line-height:1}#kdn-lp details[open]>summary::after{content:'⌃'}
#kdn-lp .lp-meter-list{display:grid;gap:9px;margin-top:12px}
#kdn-lp .lp-meter{border:1px solid #e1e7dc;border-left:3px solid #9ab691;border-radius:10px;padding:9px 12px;background:#f7f9f3}
#kdn-lp .lp-inline-status{font-size:12px;color:var(--lp-muted);margin:8px 0}#kdn-lp .lp-inline-status:empty{display:none}
#kdn-lp .lp-more{display:block;width:100%;border:1px solid #bdcbbb;background:#fffefa;color:#345c43;border-radius:10px;font-weight:700;padding:10px 15px;margin-top:13px}
.lp-upload .lp-upload-grid{display:grid;grid-template-columns:1.05fr .95fr;align-items:start;gap:15px}
.lp-upload .lp-source-icon{display:grid;place-items:center;width:46px;height:46px;border-radius:13px;background:#e2ecd9;color:#3b6747;margin-bottom:12px}
.lp-upload .lp-source-icon svg{width:25px;height:25px}
.lp-upload .lp-drop{min-height:172px;border-color:#a7b99c;background:#f6f8f0;gap:7px}
.lp-upload .lp-drop:hover{border-color:#6c8c64;background:#f0f5e9}
.lp-upload .lp-fileinfo{padding:11px 13px;background:#f1f4eb;border:1px solid #e0e6d9;border-radius:10px;margin-top:12px;font-size:12px;color:#62745c;overflow-wrap:anywhere}
.lp-upload .lp-sheetlist{display:flex;flex-wrap:wrap;gap:6px;margin:15px 0}.lp-upload .lp-sheetlist span{font-size:11px;font-weight:750;background:#edf2e7;color:#526a46;border:1px solid #dce5d3;border-radius:7px;padding:4px 10px}
.lp-upload .lp-progress{display:grid;gap:0;margin:17px 0 19px;padding:0;list-style:none;counter-reset:step}
.lp-upload .lp-progress li{position:relative;display:flex;align-items:center;gap:11px;padding:10px 0;color:#788574;font-size:13px;counter-increment:step}
.lp-upload .lp-progress li:before{content:counter(step);display:grid;place-items:center;flex-shrink:0;width:27px;height:27px;border-radius:9px;background:#edf0e7;border:1px solid #dde4d6;font-size:12px;font-weight:800;z-index:1}
.lp-upload .lp-progress li[data-done=true]{color:#45643a}.lp-upload .lp-progress li[data-done=true]:before{content:'✓';background:#e0ebd7;border-color:#c8dbb9}
.lp-upload .lp-progress li[data-active=true]{color:#203d2c;font-weight:750}.lp-upload .lp-progress li[data-active=true]:before{background:#f7cb45;color:#3e3514;border-color:#e3b939}
.lp-upload .lp-upload-status{padding:14px;background:#edf2e7;border:1px solid #dde5d5;border-radius:12px;font-size:13px;color:#4e6743;overflow-wrap:anywhere}
.lp-upload .lp-upload-status[data-state=error]{color:#8b4530;background:#fcf0e8;border-color:#edd4c3}.lp-upload .lp-upload-status[data-state=done]{background:#e4efde;border-color:#c5dabb;color:#2e5935}
@media(max-width:600px){#kdn-lp{border-radius:19px;max-height:91dvh}#kdn-lp .lp-head{padding:20px}#kdn-lp .lp-body{padding:16px}#kdn-lp .lp-searchbox{padding:13px}#kdn-lp .lp-searchrow{grid-template-columns:minmax(0,1fr) auto}#kdn-lp select{grid-column:1/-1}#kdn-lp .lp-field{grid-template-columns:106px minmax(0,1fr) auto;gap:6px}#kdn-lp .lp-card{padding:14px}#kdn-lp .lp-value{font-size:13px}#kdn-lp .lp-label{font-size:11px}.lp-upload .lp-upload-grid{grid-template-columns:1fr}}
`;document.head.append(css);
}

export function upload(el,{scopes=["common","high"]}={}){
 let cleanup=()=>{};function render(scope){if(!scopes.includes(scope))return;cleanup();cleanup=mountUpload(el,scope,render,scopes);}render(scopes[0]);return ()=>cleanup();
}
function mountUpload(el,scope,onScope,scopes){
 const high=scope==='high',prefix=high?'/hv-upload/':'/lp-upload/';
 styles();
 el.innerHTML=`<div class="lp-upload"><section class="panel"><div class="tinylabel">LP DATA / TARGET</div><h3>업로드할 자료</h3><div class="chips"><button type="button" data-lp-scope="common" aria-pressed="${!high}">공통 LP자료</button><button type="button" data-lp-scope="high" aria-pressed="${high}">고압 LP자료</button></div><p class="mini" style="margin-top:10px">${high?'고압 파트 전용 · 첫 번째 시트의 A~G열':'보강공사 · 저압 · 보강공사_중계표 전용 · LP1 / LP2 / LP3 / DCU 시트'}</p></section><div class="lp-upload-grid"><section class="panel"><div class="tinylabel">01 / SOURCE</div><h3>검침자료 엑셀</h3><p class="mini">${high?"고압":"공통"} LP 검색자료만 새 엑셀로 교체합니다.</p><div class="lp-sheetlist">${high?"<span>고압 · 첫 번째 시트</span>":"<span>LP1</span><span>LP2</span><span>LP3</span><span>DCU</span>"}</div><label class="drop lp-drop"><i class="lp-source-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M5 3h9l5 5v13H5zM14 3v5h5M12 17V10m-3 3 3-3 3 3"/></svg></i><strong>엑셀 파일 선택</strong><span>클릭하여 검침자료를 선택하세요 · .xlsx</span><input aria-label="검침자료 엑셀 파일 선택" type="file" accept=".xlsx"></label><div class="lp-fileinfo">선택한 파일 없음</div><button class="primary wide">변환 및 반영</button><p class="mini" style="margin-top:12px">완료될 때까지 이 화면을 열어 두세요.</p></section><section class="panel"><div class="tinylabel">02 / PROGRESS</div><h3>자료 반영 현황</h3><p class="mini">변환부터 검색자료 적용까지 확인하세요.</p><ol class="lp-progress"><li>엑셀 열기 · 변환 준비</li><li>시트 검사 · 자료 변환</li><li>Cloudflare 자료 전송</li><li>업로드 검증 · 적용 완료</li></ol><p class="lp-upload-status" role="status" aria-live="polite">파일을 선택하면 자료 반영을 시작할 수 있습니다.</p></section></div></div>`;
 for(const b of el.querySelectorAll("[data-lp-scope]"))if(!scopes.includes(b.dataset.lpScope))b.remove();
 const f=el.querySelector("input"),btn=el.querySelector(".primary"),msg=el.querySelector("[role=status]");let w,busy=false;
 const set=t=>{msg.textContent=t;const phase=Number(/^(\d)\/4/.exec(t)?.[1]||0),done=t.startsWith("검침자료 적용 완료");msg.dataset.state=done?"done":/중단|중지|못했습니다/.test(t)?"error":"progress";if(phase||done)el.querySelectorAll('.lp-progress li').forEach((li,i)=>{li.dataset.done=String(done||i+1<phase);li.dataset.active=String(!done&&i+1===phase);});};
 f.onchange=()=>{const file=f.files[0];el.querySelector('.lp-fileinfo').textContent=file?file.name+' · '+(file.size/1024/1024).toLocaleString('ko-KR',{maximumFractionDigits:1})+' MB':'선택한 파일 없음';if(!busy)set(file?'파일이 준비되었습니다. 변환 및 반영을 눌러주세요.':'파일을 선택하세요.');};
 function lock(v){busy=v;btn.disabled=f.disabled=v;el.dataset.lpBusy=v?"yes":"no";el.querySelectorAll("[data-lp-scope]").forEach(b=>b.disabled=v);for(const selector of ['[data-act="back"]','[data-act="exit"]']){const button=document.querySelector(selector);if(button)button.disabled=v;}}
 const unload=e=>{if(busy){e.preventDefault();e.returnValue="";}};window.addEventListener("beforeunload",unload);
 btn.onclick=()=>{
 const file=f.files[0];if(!file||!file.name.toLowerCase().endsWith(".xlsx"))return set("검침자료 .xlsx 파일을 선택하세요.");
 lock(true);set("1/4 변환 준비 중…");w=new Worker(new URL("./lp-process.js?v=high-lp-v72",import.meta.url));
 const stop=()=>{w?.terminate();w=null;lock(false);};
 w.onerror=()=>{stop();set("처리가 중단되었습니다. 최신 Edge 또는 Chrome에서 PC 여유 공간과 배포 상태를 확인하세요.");};
 w.onmessage=async({data:d})=>{
 if(d.type==="progress")return set(d.text);
 if(d.type==="rpc"){
 const path=prefix+d.op+(d.version?"?v="+encodeURIComponent(d.version):"")+(d.key?"&key="+encodeURIComponent(d.key)+"&sizes="+d.lengths.join(","):"");
 try{const result=await api(path,d.bytes??(d.op==="commit"?{inventory:d.inventory,rows:d.rows}:{}));w?.postMessage({id:d.id,result});}catch(e){w?.postMessage({id:d.id,error:e.message});}return;
 }
 if(d.type==="error"){stop();set("중단: "+d.text);return;}
 if(d.type==="done"){
 const {rows,version}=d.result;let extra="";set("새 자료 적용 완료 · 이전 자료 정리 중…");
 try{while((await api(prefix+"clean?v="+version)).more){}}catch{extra=" · 이전 자료 정리 상태 확인 필요";}
 stop();set("검침자료 적용 완료 · "+Object.entries(rows).map(([k,n])=>(k==="HV"?"고압":k)+" "+n.toLocaleString()+"건").join(" / ")+extra);
 }};
 w.postMessage({file,scope});
 };
 for(const b of el.querySelectorAll("[data-lp-scope]"))b.onclick=()=>{if(!busy)onScope(b.dataset.lpScope);};
 return ()=>{window.removeEventListener("beforeunload",unload);w?.terminate();};
}
export function lookup(part){
 const high=part==="high_voltage",endpoint=high?"/hv-search":"/lp-search";
 styles();
 if(document.querySelector("#kdn-lp"))return;
 const d=document.createElement("dialog");d.id="kdn-lp";d.setAttribute('aria-labelledby','lp-title');
 d.innerHTML='<header class="lp-head"><div><span class="lp-eyebrow">KDN MAP · LP LOOKUP</span><h2 id="lp-title">LP확인</h2><p>검침상태와 연결 장비를 한눈에 확인하세요.</p></div><button class="lp-close" type="button" aria-label="닫기">×</button></header><div class="lp-body"><form class="lp-searchbox"><label class="lp-searchlabel" for="lp-key">조회할 장비 검색</label><div class="lp-searchrow"><select aria-label="검색 종류"><option value="meter">계기번호</option><option value="contract">계약번호</option><option value="mac">모뎀 MAC</option><option value="dcu">DCU ID(전산화번호)</option></select><input id="lp-key" aria-label="검색할 번호" placeholder="검색할 번호" autocomplete="off"><button class="lp-searchbtn">검색</button></div></form><p class="lp-status" role="status" aria-live="polite">계기번호, 계약번호, 모뎀 MAC 또는 DCU를 검색하세요.</p><section class="lp-results"></section><button class="more lp-more" hidden>더 보기</button></div>';
 if(high){d.querySelector('#lp-title').textContent='고압 LP확인';d.querySelector('.lp-head p').textContent='고압 계기의 운전·검침·통신 상태를 확인하세요.';d.querySelector('select').innerHTML='<option value="meter">계기번호</option>';d.querySelector('select').hidden=true;d.querySelector('.lp-searchrow').style.gridTemplateColumns='minmax(0,1fr) auto';d.querySelector('input').placeholder='계기번호';d.querySelector('.lp-status').textContent='고압 계기번호를 입력하세요.';}
 document.body.append(d);d.showModal();const form=d.querySelector("form"),msg=d.querySelector("[role=status]"),out=d.querySelector("section"),more=d.querySelector(".more");let gen=0,last,next=null,version;
 d.querySelector(".lp-close").onclick=()=>d.close();d.onclose=()=>{gen++;d.remove();};
 function field(host,title,value,copy=false){if(!value)return;const line=document.createElement("div");line.className="lp-field";const label=document.createElement('span'),text=document.createElement('span');label.className='lp-label';label.textContent=title;text.className='lp-value';text.textContent=value;if(title==='검침상태'||title==='DCU 상태'){text.classList.add('lp-chip');text.classList.add(value==='검침성공'||value==='정상'?'ok':'fail');}line.append(label,text);if(copy){const b=document.createElement("button");b.className='lp-copy';b.type="button";b.textContent="복사";b.setAttribute('aria-label',title+' 복사');b.onclick=async()=>{try{await navigator.clipboard.writeText(String(value));b.textContent="복사됨";}catch{msg.textContent="복사하지 못했습니다. 값을 선택해 복사해 주세요.";}};line.append(b);}host.append(line);}
 const selector=form.querySelector("select"),input=form.querySelector("input");
 selector.onchange=()=>{input.placeholder=selector.value==="dcu"?"전체 또는 앞 8자리":"검색할 번호";};
 function modemList(j,n){
  if(!j.dcu){msg.textContent="일치하는 DCU가 없습니다.";return;}
  const overview=document.createElement("article");overview.className="lp-card lp-dcu";out.append(overview);field(overview,"DCU ID(전산화번호)",j.dcu,true);field(overview,"DCU 상태",j.dcu_state||"미확인");
  msg.textContent="연결 계기 "+j.total.toLocaleString()+"대";
  for(const group of j.modems){
   const block=document.createElement("article");block.className="lp-card";out.append(block);
   const caption=document.createElement("p");caption.className="lp-modem-title";caption.textContent="CONNECTED MODEM";block.append(caption);
   field(block,"모뎀 MAC",group.mac||"미등록",!!group.mac);
   const details=document.createElement("details"),summary=document.createElement("summary"),list=document.createElement("div"),btn=document.createElement("button"),status=document.createElement("p");
   summary.textContent="하위 계기 확인 · "+group.count+"대";list.className="lp-meter-list";status.className="lp-inline-status";btn.className="lp-more";btn.textContent="더 보기";btn.hidden=true;block.append(details);details.append(summary,list,status,btn);
   let loaded=false,offset=0,busy=false;
   async function load(){if(busy||offset===null)return;busy=true;btn.disabled=true;status.textContent="조회 중…";
    try{const hit=await api(endpoint,{kind:"dcu",view:"meters",key:j.dcu,mac:group.mac,version:j.version,offset});
     if(n!==gen)return;
     for(const row of hit.rows){const item=document.createElement("div");item.className="lp-meter";list.append(item);field(item,"계기번호",row.meter,true);field(item,"계약번호",row.contract,true);field(item,"검침상태",row.reading);}
     loaded=true;offset=hit.next_offset;btn.hidden=offset===null;btn.textContent="더 보기";status.textContent="";
    }catch(e){status.textContent=e.message;btn.hidden=false;btn.textContent="다시 시도";}finally{busy=false;btn.disabled=false;}}
   btn.onclick=load;details.ontoggle=()=>{summary.textContent=(details.open?"하위 계기 접기":"하위 계기 확인")+" · "+group.count+"대";if(details.open&&!loaded)load();};
  }
 }
 async function go(append){const n=++gen;if(!append){last={kind:form.querySelector("select").value,key:form.querySelector("input").value.trim()};if(last.kind==="mac"||last.kind==="dcu")last.key=last.key.toUpperCase();next=null;version=null;out.replaceChildren();}more.hidden=true;if(!last.key){msg.textContent="검색할 번호를 입력하세요.";return;}msg.textContent="조회 중…";
 try{if(last.kind==="dcu"){const j=await api(endpoint,{...last,view:"modems"});if(n===gen){if(!Array.isArray(j.modems))throw Error("Cloudflare Worker 업데이트를 먼저 적용해 주세요.");modemList(j,n);}return;}
 const j=await api(endpoint,append?{...last,offset:next,version}:last);if(n!==gen)return;
 if(!append&&last.kind==="dcu"&&j.dcu_state){field(out,"DCU ID(전산화번호)",last.key,true);field(out,"DCU 상태",j.dcu_state);}
 for(const r of j.rows){const card=document.createElement("article");card.className="lp-card";if(high){for(const [k,label] of [['meter','계기번호'],['operation','운전상태'],['reading','검침상태'],['regular','정기검침상태'],['last_reading','최종검침일시'],['last_contact','최종통신일시'],['note','비고']])field(card,label,r[k]||'-',k==='meter');}else{for(const [k,label] of [["meter","계기번호"],["contract","계약번호"],["mac","모뎀 MAC"],["dcu","DCU ID(전산화번호)"]])field(card,label,r[k],true);field(card,"검침상태",r.reading);field(card,"DCU 상태",r.dcu_state);field(card,"인입망통신",r.network);}out.append(card);}
 msg.textContent="일치하는 계기 "+j.total.toLocaleString()+"건";next=j.next_offset;version=j.version;more.hidden=next==null;
 }catch(e){if(n===gen)msg.textContent=e.message;}}
 form.onsubmit=e=>{e.preventDefault();go(false);};more.onclick=()=>go(true);form.querySelector("input").focus();
}
