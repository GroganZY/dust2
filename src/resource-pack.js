// Classic scripts may read adjacent files even when the page is opened using file://.
// One decoder runs at a time, so each temporary base64 chunk can be discarded immediately.
let pending=Promise.resolve();
function readPart(part, target, start){
  return new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    let decoded=false,settled=false;
    function finish(error){
      if(settled)return;
      settled=true;delete window.dustChunk;script.remove();
      error?reject(error):resolve();
    }
    window.dustChunk=value=>{
      try{
        if(decoded)throw new Error('Duplicate asset chunk');
        const out=target.subarray(start,start+part.bytes);
        if(typeof out.setFromBase64==='function'){
          const {read,written}=out.setFromBase64(value);
          if(written!==part.bytes||read!==value.length)throw new Error('Truncated asset '+part.file);
        }else{
          const raw=atob(value);
          if(raw.length!==part.bytes)throw new Error('Truncated asset '+part.file);
          for(let i=0;i<raw.length;i++)out[i]=raw.charCodeAt(i);
        }
        decoded=true;
      }catch(error){finish(error);}
    };
    script.onload=()=>finish(decoded?null:new Error('Empty asset '+part.file));
    script.onerror=()=>finish(new Error('无法读取 '+part.file));
    script.src=new URL(part.file,document.baseURI).href;
    document.head.append(script);
  });
}
export function readResource(name){
  async function read(){
    const asset=window.dustResources[name];
    if(!asset)throw new Error('Missing local resource '+name);
    const target=new Uint8Array(asset.bytes);let at=0;
    for(const part of asset.parts){await readPart(part,target,at);at+=part.bytes;}
    if(at!==target.length)throw new Error('Incomplete asset '+name);
    return target;
  }
  const job=pending.then(read);pending=job.catch(()=>{});return job;
}
