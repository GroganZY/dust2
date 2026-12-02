// Match each exported primitive against the original map's baked-light vertex stream.
// A detail/ambient-occlusion UV is also often in [0,1]; range alone cannot identify it.
import { readFile, writeFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [file, sourceDir, packages, sx, sy] = process.argv.slice(2);
if (!sy) throw Error('Usage: node identify-valve-light-uv.mjs map.gltf compiled_worldnodes tool_node_modules scaleX scaleY');
const originalScale=[Number(sx),Number(sy)];
const load=name=>import(pathToFileURL(path.resolve(packages,'@gmvjs/source2/dist',name+'.js')));
const {readResource} = await load('resource');
const {embeddedDraws}=await load('mesh');
const gltf=JSON.parse(await readFile(file,'utf8'));
const bins=await Promise.all(gltf.buffers.map(x=>readFile(path.resolve(path.dirname(file),decodeURI(x.uri)))));
const compiled=new Set(await readdir(sourceDir));
const groups=new Map();
for(let i=0;i<gltf.meshes.length;i++){
  const base=gltf.meshes[i].name.replace(/(?:_fragment\d+|\.meshset_\d+)(?:\..*)?$/,'');
  if(!groups.has(base))groups.set(base,[]);groups.get(base).push(i);
}
function floats(accessor) {
  const a=gltf.accessors[accessor],v=gltf.bufferViews[a.bufferView],buf=bins[v.buffer];
  if(a.componentType!==5126||a.type!=='VEC2')return null;
  const off=(a.byteOffset??0)+(v.byteOffset??0),step=v.byteStride??8;
  return i=>[buf.readFloatLE(off+i*step),buf.readFloatLE(off+i*step+4)];
}
function indices(accessor) {
  const a=gltf.accessors[accessor],v=gltf.bufferViews[a.bufferView],buf=bins[v.buffer];
  const off=(a.byteOffset??0)+(v.byteOffset??0),size=({5125:4,5123:2,5121:1})[a.componentType];
  if(!size)throw Error('Unsupported index type '+a.componentType);
  const ids=new Set();
  for(let i=0;i<Math.min(a.count,100);i++){
    const j=Math.floor(i*(a.count-1)/(Math.min(a.count,100)-1||1));
    ids.add(buf.readUIntLE(off+j*(v.byteStride??size),size));
  }
  return [...ids];
}
function pack(u,v) {return Math.round(u*65535)*65536+Math.round(v*65535);}
const found={},statistics={},unknown=[];
let unchecked=0;
for(const [base,meshIndices] of groups){
  if(!compiled.has(base+'.vmdl_c')){unchecked+=meshIndices.length;continue;}
  const res=readResource(await readFile(path.join(sourceDir,base+'.vmdl_c')));
  const data=res.kv('MDAT'), defs=data?.m_sceneObjects?.flatMap(o=>o.m_drawCalls??[])??[];
  if(!defs.some(d=>d.m_bHasBakedLightingFromLightMap===true))continue;
  const draws=embeddedDraws(res,0,base)??[],reference=new Set();
  for(let k=0;k<draws.length;k++){
    if(defs[k]?.m_bHasBakedLightingFromLightMap!==true)continue;
    const raw=draws[k]?.uv2;if(!raw)continue;
    for(let j=0;j<raw.length;j+=2)reference.add(pack(raw[j],raw[j+1]));
  }
  if(reference.size<2)continue;
  for(const m of meshIndices){
    const mesh=gltf.meshes[m];
    for(const [p,primitive] of mesh.primitives.entries()){
      const samples=indices(primitive.indices);
      const matches=[];
      for(const [attr,accessor] of Object.entries(primitive.attributes)){
        if(!/^TEXCOORD_[1-9]\d*$/.test(attr))continue;
        const get=floats(accessor);if(!get)continue;
        for(const alreadyScaled of (Math.abs(originalScale[0]-1)<.00001&&Math.abs(originalScale[1]-1)<.00001?[false]:[false,true])){
          const divisor=alreadyScaled?originalScale:[1,1],success=new Set();let n=0;
          for(const i of samples){
            const [u,v]=get(i),k=pack(u/divisor[0],v/divisor[1]);
            if(reference.has(k)){success.add(k);n++;}
          }
          // Small compiled charts can deliberately sample one nonzero light texel.
          if((success.size>=2 || (success.size===1 && !success.has(0))) && n/samples.length>.97)matches.push({attribute:attr,scale:alreadyScaled?[1,1]:originalScale});
        }
      }
      if(matches.length===1){
        (found[m]??={})[p]=matches[0];
        const k=matches[0].attribute+' x '+matches[0].scale.join(',');
        statistics[k]=(statistics[k]??0)+1;
      }else unknown.push({mesh:m,primitive:p,name:mesh.name,candidates:matches});
    }
  }
}
const name=path.basename(file,'.gltf');
const output=path.join(path.dirname(file),name+'-light-uv.json');
await writeFile(output,JSON.stringify({source:name,originalScale,meshes:found,statistics,unchecked,unmatched:unknown},null,2)+'\n');
console.log(JSON.stringify({meshes:gltf.meshes.length,statistics,unchecked,unmatched:unknown.length,examples:unknown.slice(0,4)}));
