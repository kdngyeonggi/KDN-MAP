import './install-jsqr.js?v=1.4.0';
const options={meterType:['일반고압','자모뎀(AE)','자모뎀(G)','자모뎀(AMIGO)'],carrier:['SK','KT','LG'],manufacturer:['가이아스','누리','타이드']};
const names=['설치 전','설치 후','신호'];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[c]);
const select=(label,key)=>`<div class="irow"><label for="i-${key}">${label}</label><select id="i-${key}" data-pick="${key}"><option value="">선택 안 함</option>${options[key].map(v=>`<option>${v}</option>`).join('')}<option value="__direct">직접입력</option></select><input name="${key}" placeholder="${label} 직접 입력" maxlength="100" hidden></div>`;
async function pixels(file){
 if(file.size>25*1024*1024)throw Error('25MB 이하 사진을 선택하세요.');
 const url=URL.createObjectURL(file),im=new Image();
 try{
  im.src=url;await im.decode();
  if(!im.naturalWidth||!im.naturalHeight)throw Error('사진을 읽을 수 없습니다.');
  const canv=document.createElement('canvas'),ctx=canv.getContext('2d');
  for(const max of [1800,1400,1050,760,540]){
   const f=Math.min(1,max/Math.max(im.width,im.height));canv.width=Math.max(1,Math.round(im.width*f));canv.height=Math.max(1,Math.round(im.height*f));ctx.fillStyle='#fff';ctx.fillRect(0,0,canv.width,canv.height);ctx.drawImage(im,0,0,canv.width,canv.height);
   for(const q of [.83,.7,.52]){const blob=await new Promise(ok=>canv.toBlob(ok,'image/jpeg',q));if(blob&&blob.size<=580000)return blob;}
  }
  throw Error('사진 크기를 줄이지 못했습니다.');
 }finally{URL.revokeObjectURL(url);}
}
const b64=blob=>new Promise((ok,err)=>{const r=new FileReader();r.onload=()=>ok(String(r.result).split(',')[1]);r.onerror=err;r.readAsDataURL(blob);});
let nativeQr;
try{if(typeof globalThis.BarcodeDetector==='function')nativeQr=new globalThis.BarcodeDetector({formats:['qr_code']});}catch{}
const oldDecode=(img)=>{const w=img.videoWidth||img.naturalWidth,h=img.videoHeight||img.naturalHeight;if(!w||!h)return '';
 const canvas=document.createElement('canvas'),scale=Math.min(1,1600/Math.max(w,h));canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
 const c=canvas.getContext('2d',{willReadFrequently:true});c.drawImage(img,0,0,canvas.width,canvas.height);const p=c.getImageData(0,0,canvas.width,canvas.height);
 return globalThis.jsQR?.(p.data,p.width,p.height,{inversionAttempts:'attemptBoth'})?.data||'';};
async function decode(img){
 if(nativeQr){try{const codes=await nativeQr.detect(img);if(codes.length)return codes.map(x=>x.rawValue);}catch{}}
 return [oldDecode(img)];
}
const labelPattern='(?:modem[ _-]*mac|mac(?:[ _-]*(?:address|addr|no|번호))?|모뎀[ _-]*맥|맥[ _-]*번호)';
const exactMac=/^(?:(?:[0-9a-f]{2}[:.\- ]){5}(?:[0-9a-f]{2})|(?:[0-9a-f]{2}[:.\- ]){7}(?:[0-9a-f]{2})|(?:[0-9a-f]{4}\.){2,3}[0-9a-f]{4}|[0-9a-f]{12}|[0-9a-f]{16}|012\d{8})$/i;
const macCandidate='(?:[0-9a-f]{2}(?:[:.\\- ][0-9a-f]{2}){7}|[0-9a-f]{2}(?:[:.\\- ][0-9a-f]{2}){5}|[0-9a-f]{4}(?:\\.[0-9a-f]{4}){2,3}|[0-9a-f]{16}|[0-9a-f]{12}|012\\d{8})';
const explicitMac=new RegExp(`(?:^|[^a-z0-9_])${labelPattern}["']?\\s*[:=]\\s*["']?(${macCandidate})(?=$|[\\s/&#,;)}"'])`,'gi');
const exact=v=>typeof v==='string'&&exactMac.test(v.trim())?v.trim().replace(/[:.\- ]/g,'').toUpperCase():'';
export function extractMac(value){
 let v=String(value??'').slice(0,4096).trim().normalize('NFKC');
 if(/%[0-9a-f]{2}/i.test(v)){try{v=decodeURIComponent(v);}catch{}}
 const plain=exact(v);if(plain)return plain;
 const hits=new Set([...v.matchAll(explicitMac)].map(m=>exact(m[1])).filter(Boolean));
 return hits.size===1?[...hits][0]:'';
}
export function openInstall({meter,target,api,onSaved}){
 if(document.querySelector('#kdn-install-dialog'))return;
 const d=document.createElement('dialog');d.id='kdn-install-dialog';d.className='kdn-install';
 d.innerHTML=`<form><header><small>KDN MAP · 고압</small><h2>어플작성</h2><div>계기번호 ${esc(meter)}</div><button type="button" data-close aria-label="닫기">×</button></header>
 <main><strong>현장 사진</strong><div class="iphotos">${names.map((n,i)=>`<button type="button" data-slot="${i+1}"><span>＋</span><b>${n}</b></button>`).join('')}</div>
 <p class="islot-menu" hidden><b data-slot-title></b> <button type="button" data-camera>촬영</button> <button type="button" data-gallery>사진첩</button> <button type="button" data-remove>삭제</button> <button type="button" data-slot-cancel>취소</button></p>
 <input type="file" accept="image/*" capture="environment" data-capture hidden><input type="file" accept="image/*" data-album hidden>
 <strong>모뎀 유형</strong><div class="itypes"><button type="button" data-type="Master" aria-pressed="false">Master</button><button type="button" data-type="Slave" aria-pressed="false">Slave</button></div>
 <label for="i-mac">모뎀 MAC</label><select data-master hidden><option value="">같은 마커의 Master MAC 선택</option><option value="__direct">직접입력</option></select>
 <div class="imac"><input name="mac" id="i-mac" maxlength="100" placeholder="MAC 직접 입력"><button type="button" data-qr>QR 스캔</button></div>
 <div data-qr-pane hidden><p data-qr-state class="inote" role="status"></p><video muted playsinline autoplay hidden></video><button type="button" data-qr-photo>QR 촬영</button> <button type="button" data-qr-album>사진첩</button> <button type="button" data-qr-close>스캔 닫기</button>
 <label>기본 카메라로 읽은 QR 내용 붙여넣기<input data-qr-paste maxlength="4096" autocomplete="off"></label><button type="button" data-qr-apply>MAC 가져오기</button></div><input type="file" accept="image/*" capture="environment" data-qr-file hidden><input type="file" accept="image/*" data-qr-gallery hidden>
 <div class="iseals">${[1,2,3].map(i=>`<label>봉인번호 ${i}<input name="seal${i}" maxlength="100"></label>`).join('')}</div>
 ${select('계기 타입','meterType')}${select('모뎀 통신사','carrier')}${select('모뎀 제조사','manufacturer')}
 <label>비고1<input name="remark1" maxlength="240"></label><label>비고2<input name="remark2" maxlength="240"></label>
 <p class="inote">저장하면 해당 계기가 모뎀설치로 완료 처리됩니다. 빈 항목은 엑셀에서도 빈칸으로 표시됩니다.</p></main>
 <footer><output role="status"></output><div><button type="button" data-close>취소</button><button class="isave" type="submit">저장 및 작업완료</button></div></footer></form>`;
 document.body.append(d);
 const q=s=>d.querySelector(s),msg=q('output'),form=q('form'),master=q('[data-master]'),mac=q('[name=mac]'),video=q('video'),imgs=new Map();
 let slot=0, type='',stream=null,scanSeq=0,timer,choosing=false,busy=false,requestId=crypto.randomUUID();
 const changed=()=>{if(!busy)requestId=crypto.randomUUID();}; form.addEventListener('input',changed);
 function stopQr(){scanSeq++;clearTimeout(timer);stream?.getTracks().forEach(t=>t.stop());stream=null;video.srcObject=null;video.hidden=true;q('[data-qr-pane]').hidden=true;}
 function close(){if(busy||choosing)return;stopQr();for(const p of imgs.values())URL.revokeObjectURL(p.url);d.close();d.remove();}
 d.addEventListener('cancel',e=>{e.preventDefault();close();});d.querySelectorAll('[data-close]').forEach(b=>b.onclick=close);
 function draw(i){const b=q('[data-slot="'+i+'"]'),p=imgs.get(i);b.innerHTML=p?`<img src="${p.url}" alt=""><b>${names[i-1]}</b>`:`<span>＋</span><b>${names[i-1]}</b>`;}
 d.querySelectorAll('[data-slot]').forEach(b=>b.onclick=()=>{slot=+b.dataset.slot;q('.islot-menu').hidden=false;q('[data-slot-title]').textContent=names[slot-1];q('[data-remove]').hidden=!imgs.has(slot);});
 q('[data-camera]').onclick=()=>q('[data-capture]').click();q('[data-gallery]').onclick=()=>q('[data-album]').click();
 q('[data-slot-cancel]').onclick=()=>q('.islot-menu').hidden=true;
 q('[data-remove]').onclick=()=>{const p=imgs.get(slot);if(p)URL.revokeObjectURL(p.url);imgs.delete(slot);draw(slot);changed();q('.islot-menu').hidden=true;};
 for(const sel of ['[data-capture]','[data-album]'])q(sel).onchange=async e=>{
  const f=e.currentTarget.files[0],i=slot;e.currentTarget.value='';if(!f)return;
  choosing=true;q('.isave').disabled=true;msg.textContent='사진을 준비하고 있습니다…';
  try{const blob=await pixels(f),p=imgs.get(i);if(p)URL.revokeObjectURL(p.url);imgs.set(i,{blob,url:URL.createObjectURL(blob)});draw(i);changed();msg.textContent='';q('.islot-menu').hidden=true;}
  catch(e){msg.textContent=e.message||'사진을 읽을 수 없습니다.';}finally{choosing=false;q('.isave').disabled=false;}
 };
 master.onchange=()=>{mac.disabled=!!master.value&&master.value!=='__direct';changed();};
 d.querySelectorAll('[data-type]').forEach(b=>b.onclick=async()=>{
  type=type===b.dataset.type?'':b.dataset.type;changed();
  d.querySelectorAll('[data-type]').forEach(n=>n.setAttribute('aria-pressed',String(type===n.dataset.type)));
  master.hidden=type!=='Slave';master.value='';mac.disabled=false;
  if(type!=='Slave')return;
  try{const data=await api('/api/records/masters',{method:'POST',body:target});if(!d.isConnected||type!=='Slave')return;
   const old=master.value;master.innerHTML='<option value="">같은 마커의 Master MAC 선택</option><option value="__direct">직접입력</option>';
   for(const r of data.masters||[]){const o=document.createElement('option');o.value=r.id;o.textContent=r.meter+' · '+r.mac;master.append(o);}master.value=old;
  }catch(e){msg.textContent=e.message+' · MAC 직접입력은 가능합니다.';}
 });
 d.querySelectorAll('[data-pick]').forEach(s=>s.onchange=()=>{const input=q('[name="'+s.dataset.pick+'"]');input.hidden=s.value!=='__direct';if(!input.hidden)input.focus();changed();});
 const qrMsg=q('[data-qr-state]');
 function scanValue(values){
  const macs=[...new Set(values.map(extractMac).filter(Boolean))];
  if(macs.length!==1)return false;
  master.value=type==='Slave'?'__direct':'';mac.disabled=false;mac.value=macs[0];changed();stopQr();msg.textContent='MAC을 입력했습니다.';return true;
 }
 q('[data-qr-close]').onclick=stopQr;
 q('[data-qr-photo]').onclick=()=>q('[data-qr-file]').click();
 q('[data-qr-album]').onclick=()=>q('[data-qr-gallery]').click();
 q('[data-qr-apply]').onclick=()=>{if(!scanValue([q('[data-qr-paste]').value]))qrMsg.textContent='내용에서 MAC 하나를 찾지 못했습니다. 확인한 MAC만 위 입력칸에 직접 입력할 수 있어요.';};
 for(const sel of ['[data-qr-file]','[data-qr-gallery]'])q(sel).onchange=async e=>{
  const seq=scanSeq,file=e.currentTarget.files[0];e.currentTarget.value='';if(!file)return;
  const url=URL.createObjectURL(file);
  try{const img=new Image();img.src=url;await img.decode();const values=await decode(img);if(seq!==scanSeq)return;
   if(!scanValue(values))qrMsg.textContent=values.some(Boolean)?'QR은 읽었지만 MAC 형식을 확인할 수 없습니다. 기본 카메라로 읽은 내용을 붙여넣거나 MAC을 직접 입력하세요.':'사진에서 QR을 읽지 못했습니다. 스티커 전체를 선명하게 찍어 주세요.';
  }catch{if(seq===scanSeq)qrMsg.textContent='사진을 읽지 못했습니다. 다시 촬영하거나 다른 사진을 골라 주세요.';}finally{URL.revokeObjectURL(url);}
 };
 q('[data-qr]').onclick=async()=>{
  stopQr();q('[data-qr-pane]').hidden=false;qrMsg.textContent='카메라를 여는 중…';const seq=scanSeq;
  try{
   const v=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'},width:{ideal:1280},height:{ideal:720}},audio:false});
   if(seq!==scanSeq||!d.isConnected){v.getTracks().forEach(t=>t.stop());return;}
   stream=v;video.hidden=false;video.srcObject=v;await video.play();if(seq!==scanSeq)return;
   qrMsg.textContent='스티커 전체가 보이도록 비추고 초점이 맞을 때까지 잠시 기다리세요.';
   async function tick(){
    if(seq!==scanSeq)return;
    try{const values=await decode(video);if(seq!==scanSeq)return;if(scanValue(values))return;
     if(values.some(Boolean))qrMsg.textContent='QR은 읽었지만 MAC 형식을 확인할 수 없습니다. 기본 카메라로 읽은 내용을 붙여넣거나 MAC을 직접 입력하세요.';
    }catch{}
    if(seq===scanSeq)timer=setTimeout(tick,350);
   }
   void tick();
  }catch{if(seq===scanSeq){stream?.getTracks().forEach(t=>t.stop());stream=null;video.srcObject=null;video.hidden=true;qrMsg.textContent='카메라를 열 수 없습니다. 브라우저의 카메라 권한을 확인하거나 아래 촬영·사진첩을 이용하세요.';}}
 };
 form.onsubmit=async e=>{
  e.preventDefault();if(busy||choosing)return;stopQr();
  const fields={modemType:type},m=type==='Slave'&&master.value!=='__direct'?master.value:'';
  for(const key of ['mac','seal1','seal2','seal3','remark1','remark2'])fields[key]=q('[name="'+key+'"]').value;
  for(const k of Object.keys(options)){const s=q('[data-pick="'+k+'"]');fields[k]=s.value==='__direct'?q('[name="'+k+'"]').value:s.value;}
  if(m)fields.mac='';
  // Retrying an uncertain network result keeps the same ID until an input changes.
  const disabled=[...d.querySelectorAll('button,input,select')].map(n=>[n,n.disabled]);disabled.forEach(([n])=>n.disabled=true);busy=true;msg.textContent='작업결과와 사진을 저장하고 있습니다…';
  try{const photos=await Promise.all([...imgs].map(async([slot,p])=>({slot,jpeg:await b64(p.blob)})));
   const r=await api('/api/records/install',{method:'POST',body:{...target,requestId,fields,masterId:m,photos}});
   if(!r.saved)throw Error('저장 결과를 확인할 수 없습니다. 다시 시도하세요.');
   busy=false;close();onSaved();
  }catch(e){msg.textContent=e.message||'저장하지 못했습니다.';}finally{busy=false;disabled.forEach(([n,v])=>n.disabled=v);}
 };
 d.showModal();
}
