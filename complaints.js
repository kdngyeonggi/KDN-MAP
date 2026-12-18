const fields=[["meter","계기번호",100],["customer","고객번호 (계약번호)",100],["lot","지번주소",300],["road","도로명주소",300]];
function node(tag,text,cls){
 const el=document.createElement(tag);if(text!=null)el.textContent=String(text);if(cls)el.className=cls;return el;
}
function button(text,cls){const b=node("button",text,cls);b.type="button";return b;}
const timestamp=new Intl.DateTimeFormat("ko-KR",{dateStyle:"medium",timeStyle:"short",timeZone:"Asia/Seoul"});
export function mountComplaints(root,{api}){
 const ac=new AbortController(),signal=ac.signal;
 const tabs=node("div",null,"chips kdn-complaint-tabs");
 const register=button("민원등록"),browse=button("민원개소 확인");
 tabs.append(register,browse);const panel=node("section",null,"panel kdn-complaint-panel");root.replaceChildren(tabs,panel);
 let generation=0;
 function intro(tab,title,hint){
  const gen=++generation;
  register.setAttribute("aria-pressed",String(tab==="register"));browse.setAttribute("aria-pressed",String(tab==="browse"));
  panel.replaceChildren(node("h3",title),node("p",hint,"mini"));
  return ()=>!signal.aborted&&generation===gen;
 }
 function formPage(){
  const alive=intro("register","민원등록","아는 값만 입력하세요. 등록 후 해당 파트의 작업 리스트를 올리면 일치하는 계기·고객번호·주소에 민원 표시가 적용됩니다.");
  const form=node("form"), box=node("div",null,"kdn-complaint-fields"), values={};
  for(const [key,label,max] of [...fields,["note","민원사항",2000]]){
   const row=node("label",label,"kdn-complaint-field");
   if(key==="note")row.classList.add("full");
   const field=node(key==="note"?"textarea":"input");field.maxLength=max;field.autocomplete="off";
   if(key==="note")field.rows=5;
   row.append(field);box.append(row);values[key]=field;
  }
  const submit=button("민원 등록","primary");submit.type="submit";
  const status=node("p",null,"notice");status.setAttribute("role","status");
  form.append(box,submit,status);panel.append(form);
  form.onsubmit=async e=>{
   e.preventDefault();if(submit.disabled)return;
   const body=Object.fromEntries(Object.entries(values).map(([k,input])=>[k,input.value.trim()]));
   if(!Object.values(body).some(Boolean)){status.textContent="하나 이상의 항목을 입력해 주세요.";return;}
   submit.disabled=register.disabled=browse.disabled=true;status.textContent="저장 중…";
   try{
    const result=await api("/api/complaints",{method:"POST",body,signal});
    if(alive())listPage(result.matchable?"민원을 등록했습니다. 해당 파트의 작업 리스트를 다시 올리면 지도에 반영됩니다.":"민원을 등록했습니다. 계기번호·고객번호·주소가 없어 지도 알림은 표시되지 않습니다.");
   }catch(err){if(alive())status.textContent=err.message;}
   finally{if(!signal.aborted)submit.disabled=register.disabled=browse.disabled=false;}
  };
 }
 function listPage(feedback=""){
  const alive=intro("browse","민원개소 확인","모든 관리자가 등록한 민원을 최신순으로 확인합니다.");
  const status=node("p",feedback,"notice");status.setAttribute("role","status");
  const items=node("div",null,"kdn-complaint-items"), more=button("더 보기","sub");more.hidden=true;panel.append(status,items,more);
  let next=null,busy=false;
  const load=async append=>{
   if(busy)return;
   busy=true;more.disabled=true;
   if(!feedback)status.textContent="목록 확인 중…";
   try{
    const q=append&&next?"?after="+encodeURIComponent(next):"";
    const result=await api("/api/complaints"+q,{signal});if(!alive())return;
    for(const r of result.items){
     const card=node("article",null,"kdn-complaint-item");
     card.append(node("strong",r.meter?"계기 "+r.meter:r.customer?"고객 "+r.customer:r.lot||r.road||"미지정 민원"));
     const summary=fields.filter(([key])=>r[key]).map(([key,label])=>label+": "+r[key]);
     if(summary.length)card.append(node("p",summary.join(" · "),"mini"));
     card.append(node("p",r.note||"등록된 민원사항 없음","kdn-complaint-note"));
     const when=Number.isFinite(r.createdAt)?timestamp.format(r.createdAt):"";
     card.append(node("small",[when,r.author].filter(Boolean).join(" · "),"mini"));items.append(card);
    }
    next=result.next;more.hidden=!next;more.textContent="더 보기";status.textContent=feedback||(!items.children.length?"등록된 민원이 없습니다.":"");feedback="";
   }catch(err){if(alive()){status.textContent=err.message;more.hidden=false;more.textContent="다시 불러오기";}}
   finally{busy=false;more.disabled=false;}
  };
  more.onclick=()=>void load(!!next);void load(false);
 }
 register.onclick=formPage;browse.onclick=()=>listPage();formPage();
 return ()=>ac.abort();
}
export function verifyMarkerComplaints(api,body){
 const ac=new AbortController();const dialog=node("dialog",null,"kdn-complaint-dialog");
 const heading=node("h2","민원 확인 중"),status=node("p","해당 마커에 등록된 민원을 확인하고 있어요.");status.setAttribute("role","status");
 const list=node("div",null,"kdn-complaint-alert-list"),actions=node("div",null,"actions");
 const cancel=button("닫기","sub"),done=button("확인하고 작업 열기","primary"),retry=button("다시 확인","primary");
 done.hidden=retry.hidden=true;actions.append(cancel,retry,done);dialog.append(heading,status,list,actions);
 dialog.setAttribute("aria-label","작업 전 민원 확인");document.body.append(dialog);
 return new Promise(resolve=>{
  let ended=false;
  const finish=proceed=>{if(ended)return;ended=true;ac.abort();if(dialog.open)dialog.close();dialog.remove();resolve(proceed);};
  cancel.onclick=()=>finish(false);done.onclick=()=>finish(true);
  dialog.addEventListener("cancel",e=>{e.preventDefault();finish(false);});
  try{dialog.showModal();}catch{finish(false);return;}
  const load=async()=>{
   retry.hidden=true;heading.textContent="민원 확인 중";status.textContent="해당 마커에 등록된 민원을 확인하고 있어요.";
   const timer=setTimeout(()=>{if(!ended){status.textContent="응답이 늦어지고 있어요. 닫은 뒤 마커를 다시 열 수 있습니다.";}},10000);
   try{
    const result=await api("/api/complaints/match",{method:"POST",body,signal:ac.signal});if(ended)return;
    if(!Array.isArray(result?.items))throw Error("서버 응답을 확인하지 못했습니다.");
    if(!result.items.length){finish(true);return;}
    heading.textContent="민원개소";status.textContent="작업 전에 아래 민원사항을 확인해 주세요.";
    for(const item of result.items){
     const card=node("article",null,"kdn-complaint-item");
     if(item.meters?.length)card.append(node("strong","해당 계기: "+item.meters.join(", ")));
     card.append(node("p",item.note||"민원개소로 등록되어 있습니다. 작업 전 관리자에게 확인해 주세요.","kdn-complaint-note"));
     list.append(card);
    }
    done.hidden=false;done.focus();
   }catch(e){if(!ended){heading.textContent="민원 확인 실패";status.textContent=e.message||"잠시 후 다시 시도해 주세요.";retry.hidden=false;}}
   finally{clearTimeout(timer);}
  };
  retry.onclick=()=>void load();void load();
 });
}

export function confirmMarkerComplaints(items){
 const dialog=node("dialog",null,"kdn-complaint-dialog");
 const heading=node("h2","민원개소"),status=node("p","작업 전에 아래 민원사항을 확인해 주세요.");
 const list=node("div",null,"kdn-complaint-alert-list"),actions=node("div",null,"actions");
 for(const item of items){
  const card=node("article",null,"kdn-complaint-item");
  if(item.meters?.length)card.append(node("strong","해당 계기: "+item.meters.join(", ")));
  card.append(node("p",item.note||"민원개소로 등록되어 있습니다. 작업 전 관리자에게 확인해 주세요.","kdn-complaint-note"));
  list.append(card);
 }
 const cancel=button("닫기","sub"),done=button("확인하고 작업 열기","primary");
 actions.append(cancel,done);dialog.append(heading,status,list,actions);
 dialog.setAttribute("aria-label","작업 전 민원 확인");document.body.append(dialog);
 return new Promise(resolve=>{
  const finish=proceed=>{if(dialog.open)dialog.close();dialog.remove();resolve(proceed);};
  cancel.onclick=()=>finish(false);done.onclick=()=>finish(true);
  dialog.addEventListener("cancel",e=>{e.preventDefault();finish(false);});
  try{dialog.showModal();done.focus();}catch{finish(false);}
 });
}
