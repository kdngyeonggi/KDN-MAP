const TTL=45000;
export function createComplaintTileCache(api,part,clock=Date.now){
 const cached=new Map(), pending=new Map(), controller=new AbortController();
 const ready=file=>cached.get(file)?.until>clock();
 function load(files){
  const wanted=[...new Set(files)];
  const missing=wanted.filter(file=>!ready(file)&&!pending.has(file));
  for(let start=0;start<missing.length;start+=4){
   const chunk=missing.slice(start,start+4);
   const requestController=new AbortController(), abort=()=>requestController.abort();
   controller.signal.addEventListener("abort",abort,{once:true});
   const timer=setTimeout(abort,12000);
   const request=Promise.resolve().then(()=>api("/api/complaints/visible",{method:"POST",body:{part,files:chunk},signal:requestController.signal}))
    .then(result=>{
     if(controller.signal.aborted)throw Error("지도 범위가 변경되었습니다.");
     if(!Array.isArray(result?.tiles)||result.tiles.length!==chunk.length)throw Error("민원 확인 응답을 받지 못했습니다.");
     const tiles=new Map(result.tiles.map(t=>[t.file,t.groups]));
     if(chunk.some(f=>!Array.isArray(tiles.get(f))))throw Error("민원 확인 응답을 받지 못했습니다.");
     const entries=chunk.map(f=>[f,new Map(tiles.get(f).map(g=>{
      if(typeof g.group!=="string"||!Array.isArray(g.items))throw Error("민원 확인 응답을 받지 못했습니다.");
      return [g.group,g.items];
     }))]);
     for(const [file,groups] of entries){
      cached.delete(file);
      cached.set(file,{until:clock()+TTL,groups});
      if(cached.size>128)cached.delete(cached.keys().next().value);
     }
    }).finally(()=>{
     clearTimeout(timer);
     controller.signal.removeEventListener("abort",abort);
     for(const file of chunk)pending.delete(file);
    });
   for(const file of chunk)pending.set(file,request);
  }
  return Promise.all([...new Set(wanted.map(file=>pending.get(file)).filter(Boolean))]);
 }
 function peek(group,files){
  if(!files.length||files.some(file=>!ready(file)))return null;
  const result=new Map();
  for(const file of files)for(const item of cached.get(file).groups.get(group)||[]){
   if(!result.has(item.id))result.set(item.id,{id:item.id,note:item.note,meters:new Set()});
   const m=result.get(item.id).meters;
   for(const v of item.meters||[])if(m.size<20)m.add(v);
  }
  return [...result.values()].sort((a,b)=>b.id.localeCompare(a.id)).map(item=>({...item,meters:[...item.meters]}));
 }
 return {load,peek,clear:()=>{controller.abort();cached.clear();}};
}
