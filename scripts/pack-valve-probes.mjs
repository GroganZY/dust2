// Assemble six directional probe fields into the octants of a filterable WebGL 3D texture.
// The alpha plane retains every original sun-occlusion voxel at its native resolution.
import {readFile, writeFile} from 'node:fs/promises';
import {deflateSync} from 'node:zlib';
import {vtexMip} from '../.cache/valve/lighting-tools/node_modules/@gmvjs/source2/dist/texture.js';
import {decodeBC6H} from '../.cache/valve/lighting-tools/node_modules/@gmvjs/core/dist/images/bc6h.js';
import {decodeBC7} from '../.cache/valve/lighting-tools/node_modules/@gmvjs/core/dist/images/bc7.js';

const [irrFile,shadowFile,volFile,out]=process.argv.slice(2);
const [irr,shadow]=await Promise.all([irrFile,shadowFile].map(async path=>vtexMip(await readFile(path),4096)));
const volumes=JSON.parse(await readFile(volFile,'utf8'));
const dims=[irr.w,irr.h,shadow.info.depth];
const [w,h,d]=dims;
if(irr.info.format!==19||shadow.info.format!==20||shadow.w!==w||shadow.h!==h||irr.info.depth!==d*6||dims.some(n=>n%2)){
  throw Error('Unexpected Dust II BC6H/BC7 probe volume layout');
}
// Each filter footprint contains eight original cells. Filter in linear space prior to quantization.
const atlas=new Uint8Array(w*h*d*4), total=w*h;
let clipped=0;
for(let face=0;face<6;face++){
  const components=3;
  const x0=(face&1)*w/2,y0=((face>>1)&1)*h/2,z0=((face>>2)&1)*d/2;
  for(let z=0;z<d;z+=2){
    const slice=face*d+z;
    const front=decodeBC6H(irr.src,irr.so+slice*total,w,h);
    const back=decodeBC6H(irr.src,irr.so+(slice+1)*total,w,h);
    for(let y=0;y<h;y+=2)for(let x=0;x<w;x+=2){
      const index=components*(y*w+x);
      const target=4*(x0+x/2+w*(y0+y/2+h*(z0+z/2)));
      for(let c=0;c<3;c++){
        const a=index+c,b=a+components,cc=a+w*components,dd=cc+components;
        const value=(front[a]+front[b]+front[cc]+front[dd]+back[a]+back[b]+back[cc]+back[dd])*.125;
        if(value>8)clipped++;
        atlas[target+c]=Math.min(255,Math.round(Math.sqrt(Math.max(value,0)/8)*255));
      }
    }
  }
}
for(let z=0;z<d;z++){
  const slice=decodeBC7(shadow.src,shadow.so+z*total,w,h);
  for(let i=0;i<total;i++)atlas[4*(z*total+i)+3]=slice[4*i];
}
// A cell stores the index of its list of overlapping light entities. The shader still checks
// original floating-point bounds and edge fades, so this acceleration structure does not quantize them.
const step=64;
const min=dims.map((_,axis)=>Math.floor(Math.min(...volumes.map(v=>v.min[axis]))/step)*step);
const gridSize=dims.map((_,axis)=>Math.ceil((Math.max(...volumes.map(v=>v.max[axis]))-min[axis])/step));
const grid=new Uint16Array(gridSize[0]*gridSize[1]*gridSize[2]);
const groups=[[]],groupIds=new Map([['',0]]);
for(let z=0,i=0;z<gridSize[2];z++)for(let y=0;y<gridSize[1];y++)for(let x=0;x<gridSize[0];x++,i++){
  const tile=[x,y,z].map((n,k)=>n*step+min[k]);
  const members=[];
  for(const [id,vol] of volumes.entries()){
    if(tile.every((start,k)=>start<vol.max[k]&&start+step>vol.min[k]))members.push(id);
  }
  const key=members.join(',');
  if(!groupIds.has(key)){groupIds.set(key,groups.length);groups.push(members);}
  grid[i]=groupIds.get(key);
}
const header=Buffer.from(JSON.stringify({version:2,layout:'rgb:half-grid-six-octants;alpha:native-direct-shadow-r',dims,volumes,step,min,gridSize,groups}));
const prefix=Buffer.alloc(8);prefix.write('LPV2');prefix.writeUInt32LE(header.length,4);
const z=deflateSync(Buffer.concat([atlas,new Uint8Array(grid.buffer)]),{level:9});
await writeFile(out,Buffer.concat([prefix,header,z]));
console.log({volumes:volumes.length,groups:groups.length,maxLocalCandidates:Math.max(...groups.map(g=>g.length)),dims,gridSize,clippedHDRChannels:clipped,bytes:prefix.length+header.length+z.length});
