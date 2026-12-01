/* Dedicated worker: large search indexes are spooled to a private temporary directory. */
const runtime=new URL("./excel-runtime/",location.href).href;
const progress=text=>postMessage({type:"progress",text});self.progress=progress;
let dir,root,folder,acks=new Map(),seq=0;
self.appendChunk=async(name,proxy)=>{
 const bytes=proxy.toJs?proxy.toJs():proxy;
 const fh=await dir.getFileHandle(name,{create:true}),h=await fh.createSyncAccessHandle();
 try{if(h.write(bytes,{at:h.getSize()})!==bytes.length)throw Error("PC 저장공간이 부족합니다.");}finally{h.close();}
};
async function rpc(op,props,transfer=[]){const id=++seq;const p=new Promise((ok,no)=>acks.set(id,{ok,no}));postMessage({type:"rpc",id,op,...props},transfer);return p;}
async function run(file,scope){
 const high=scope==="high";
 if(!file||file.size>220*1024**2)throw Error("220MB 이하의 xlsx 파일을 선택하세요.");
 progress("1/4 엑셀 열기 · PC 임시 공간 준비");
 root=await navigator.storage.getDirectory();folder="kdn-lp-"+crypto.randomUUID();dir=await root.getDirectoryHandle(folder,{create:true});
 const runtimeRes=async url=>{const r=await fetch(url);if(!r.ok)throw Error("엑셀 변환 파일을 읽을 수 없습니다.");return r;};
 importScripts(runtime+"pyodide.js");const py=await loadPyodide({indexURL:runtime});
 await py.loadPackage("hashlib");py.FS.mkdirTree("/wheels");py.FS.mkdirTree("/input");
 for(const n of ["openpyxl-3.1.5-py2.py3-none-any.whl","et_xmlfile-2.0.0-py3-none-any.whl","defusedxml-0.7.1-py2.py3-none-any.whl"])py.unpackArchive(await(await runtimeRes(runtime+n)).arrayBuffer(),"zip",{extractDir:"/wheels"});
 if(py.FS.filesystems.WORKERFS)py.FS.mount(py.FS.filesystems.WORKERFS,{blobs:[{name:"source.xlsx",data:file}]},"/input");
 else py.FS.writeFile("/input/source.xlsx",new Uint8Array(await file.arrayBuffer()));
 progress(high?"2/4 고압 엑셀 검사 중":"2/4 엑셀 검사 · DCU 상태 읽기");
 const result=JSON.parse(await py.runPythonAsync("import sys\nsys.path.insert(0,'/wheels')\n"+await(await runtimeRes(high?"./lp-high-convert.py?v=high-lp-v72":"./lp-convert.py?v=69")).text()+"\nawait convert('/input/source.xlsx')"));
 const packs=new Map();
 for await(const [name,fh] of dir.entries()){
  const m=/^(contract|meter|mac|dcu|dcu_info|dcu_prefix)_(\d{4})$/.exec(name);if(!m)continue;
  const i=Number(m[2]),id=m[1]+"/"+(i>>4);if(!packs.has(id))packs.set(id,[]);packs.get(id)[i%16]=fh;
 }
 const {version}=await rpc("start",{});const inventory=[];let done=0;
 for(const [key,handles] of packs){
  const lengths=Array(16).fill(0),blobs=[];
  for(let i=0;i<16;i++)if(handles[i]){
   const f=await handles[i].getFile(),gz=await new Response(f.stream().pipeThrough(new CompressionStream("gzip"))).blob();
   if(gz.size>1048576)throw Error("검색 묶음의 압축 크기가 제한을 초과합니다.");lengths[i]=gz.size;blobs.push(gz);
  }
  const bytes=await new Blob(blobs).arrayBuffer();
  await rpc("part",{version,key,lengths,bytes},[bytes]);inventory.push([key,lengths.reduce((a,b)=>a+b,0)]);
  progress("3/4 Cloudflare 전송 · "+(++done)+" / "+packs.size);
 }
 progress("4/4 업로드 검증 · 검색자료 전환");const resp=await rpc("commit",{version,inventory,rows:result.rows});
 return {...result,...resp,version};
}
onmessage=async({data})=>{if(data.id){const a=acks.get(data.id);if(a){acks.delete(data.id);data.error?a.no(Error(data.error)):a.ok(data.result);}return;}
 let msg;try{msg={type:"done",result:await run(data.file,data.scope)};}catch(e){msg={type:"error",text:String(e.message).split('\n').filter(Boolean).at(-1)};}
 finally{try{if(dir)await root.removeEntry(folder,{recursive:true});}catch{}}
 postMessage(msg);
};
