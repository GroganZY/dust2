// Converts the extracted, compiled CS2 light maps to textures a WebGL viewer can sample.
// export-valve-map.py obtains these input files and installs the pinned build-only dependencies.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const [input, output, tools, maxSideText='2048'] = process.argv.slice(2);
if (!input || !output || !tools) throw Error('Usage: node export-valve-lighting.mjs <inputs> <outputs> <tool_modules> [max-side]');
const maxSide=Number(maxSideText);
if (!Number.isInteger(maxSide) || maxSide<16 || maxSide>16384) throw Error('Invalid light map size');
const moduleAt = file => import(pathToFileURL(path.resolve(tools,file)));
const { decodeVtexHDR, decodeVtex, vtexMip } = await moduleAt('@gmvjs/source2/dist/texture.js');
const { readResource } = await moduleAt('@gmvjs/source2/dist/resource.js');
const { default: pngjs } = await moduleAt('pngjs/lib/png.js');
await mkdir(output,{recursive:true});

function scanlineRle(bytes) {
  const chunks=[];
  for(let i=0;i<bytes.length;){
    let run=1;
    while(i+run<bytes.length && bytes[i+run]===bytes[i] && run<127)run++;
    if(run>=4){chunks.push(Buffer.from([128+run,bytes[i]]));i+=run;continue;}
    const start=i;
    while(i<bytes.length && i-start<128){
      if(i+3<bytes.length && bytes[i]===bytes[i+1] && bytes[i]===bytes[i+2] && bytes[i]===bytes[i+3])break;
      i++;
    }
    chunks.push(Buffer.from([i-start]),bytes.subarray(start,i));
  }
  return Buffer.concat(chunks);
}
function radianceHdr(rgb,width,height) {
  const result=[Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`)];
  const scan=Buffer.alloc(width*4);
  for(let y=0;y<height;y++){
    for(let x=0;x<width;x++){
      const i=3*(x+y*width), peak=Math.max(rgb[i],rgb[i+1],rgb[i+2]);
      const exp=peak>1e-32 ? Math.floor(Math.log2(peak))+1 : -128;
      const mul=exp===-128?0:256/Math.pow(2,exp);
      for(let k=0;k<3;k++)scan[k*width+x]=Math.max(0,Math.min(255,Math.floor(rgb[i+k]*mul)));
      scan[width*3+x]=exp+128;
    }
    result.push(Buffer.from([2,2,width>>8,width&255]));
    for(let c=0;c<4;c++)result.push(scanlineRle(scan.subarray(c*width,(c+1)*width)));
  }
  return Buffer.concat(result);
}
function downsample(bytes,width,height,components,maxDimension) {
  let src=bytes,w=width,h=height;
  while(w>maxDimension || h>maxDimension) {
    const nw=Math.max(1,w>>1),nh=Math.max(1,h>>1),dst=new src.constructor(nw*nh*components);
    for(let y=0;y<nh;y++) for(let x=0;x<nw;x++){
      const a=(Math.min(h-1,y*2)*w+Math.min(w-1,x*2))*components;
      const b=a+(x*2+1<w?components:0),c=a+(y*2+1<h?w*components:0),d=c+(b-a);
      for(let k=0;k<components;k++) dst[(y*nw+x)*components+k]=(src[a+k]+src[b+k]+src[c+k]+src[d+k])*.25;
    }
    src=dst;w=nw;h=nh;
  }
  return {bytes:src,width:w,height:h};
}
function linear(v) {const s=v/255;return s<=.04045?s/12.92:Math.pow((s+.055)/1.055,2.4);}
const entityText=await readFile(path.join(input,'entities.txt'),'utf8');
const ent=entityText.split(/^=+\d+=+\s*$/m).find(e=>/^classname\s+"light_environment"/m.test(e));
if(!ent)throw Error('No compiled light_environment entity');
function property(key) {
  const val=ent.match(new RegExp('^'+key+'[ \\t]+(.+)$','m'))?.[1];
  if(val===undefined)throw Error('Light is missing '+key);
  return val.replace(/["\[\]]/g,'').split(/[\s,]+/).filter(Boolean).map(Number);
}
const angles=property('angles'), color=property('color'), brightness=property('brightness')[0]*property('brightnessscale')[0];
const pitch=angles[0]*Math.PI/180,yaw=angles[1]*Math.PI/180;
const towardsSource=[-Math.cos(pitch)*Math.cos(yaw),-Math.cos(pitch)*Math.sin(yaw),Math.sin(pitch)];
const world=readResource(await readFile(path.join(input,'world.vwrld_c'))).kv();
const light=world?.m_worldLightingInfo;
if(!light?.m_bHasLightmaps || !light.m_vLightmapUvScale)throw Error('Missing compiled lightmap UV scale');
const report={
  scale:Array.from(light.m_vLightmapUvScale),shadowMaskGamma20:light.m_bBakedShadowsGamma20,sourceAngles:angles, towardsSunSourceXYZ:towardsSource,
  towardsSunVRFGltfYUp:[towardsSource[1],towardsSource[2],towardsSource[0]],
  towardsSunViewerYUp:[towardsSource[0],towardsSource[2],-towardsSource[1]],
  sunSRGB255:color,sunLinearRadiance:color.map(x=>linear(x)*brightness),
  sunBrightness:brightness,shadowChannel:property('bakedshadowindex')[0],
  encodedRows:'Source VTEX row order, first scanline is v=0. Use flipY=false when binding both maps to unflipped glTF UV values.',
  textures:{}
};
for(const name of ['irradiance','direct_light_shadows','directional_irradiance']){
  const bytes=await readFile(path.join(input,name+'.vtex_c'));
  const mip=vtexMip(bytes,maxSide);
  const info={original:mip.info,width:mip.w,height:mip.h};
  if(name==='irradiance'){
    const decoded=decodeVtexHDR(bytes,maxSide);
    if(!decoded)throw Error('Expected linear BC6H irradiance');
    const filtered=downsample(decoded.rgb,decoded.width,decoded.height,3,maxSide);
    info.width=filtered.width;info.height=filtered.height;
    await writeFile(path.join(output,name+'.hdr'),radianceHdr(filtered.bytes,filtered.width,filtered.height));
    info.file=name+'.hdr';info.encoding='linear irradiance in Radiance RGBE';
  }else{
    const decoded=decodeVtex(bytes,maxSide);
    const filtered=downsample(decoded.rgba,decoded.width,decoded.height,4,maxSide);
    info.width=filtered.width;info.height=filtered.height;
    const png=new pngjs.PNG({width:filtered.width,height:filtered.height});
    png.data=Buffer.from(filtered.bytes);
    await writeFile(path.join(output,name+'.png'),pngjs.PNG.sync.write(png));
    info.file=name+'.png';info.encoding='raw normalized RGBA data; no sRGB transfer';
  }
  report.textures[name]=info;
}
await writeFile(path.join(output,'lighting.json'),JSON.stringify(report,null,2)+'\n');
console.log(JSON.stringify(report,null,2));
