import * as T from 'three';

// Estimate the diffuse sky visible from the board using the height of the
// closed terrain section. World-space sampling keeps the contacts fixed as
// the exhibit rotates. The map is computed once and only affects ambient light.
export function addBoardOcclusion(board, section, stand) {
  const size=256;
  const width=board.geometry.parameters.width;
  const scale=size/width;
  const height=new Float32Array(size*size);
  const vertices=section.geometry.getAttribute('position');
  const index=section.geometry.index.array;
  const boardY=stand.position.y+board.position.y+board.geometry.parameters.height/2;
  const projectX=i=>(vertices.getX(i)-stand.position.x)*scale+size/2-.5;
  const projectZ=i=>(vertices.getZ(i)-stand.position.z)*scale+size/2-.5;
  for(let i=0;i<index.length;i+=3) {
    const a=index[i], b=index[i+1], c=index[i+2];
    const ha=vertices.getY(a)-boardY,hb=vertices.getY(b)-boardY,hc=vertices.getY(c)-boardY;
    if(Math.max(ha,hb,hc)<=0)continue;
    const ax=projectX(a),az=projectZ(a),bx=projectX(b),bz=projectZ(b),cx=projectX(c),cz=projectZ(c);
    const abx=bx-ax,abz=bz-az,acx=cx-ax,acz=cz-az;
    const area=abx*acz-abz*acx;
    if(Math.abs(area)<1e-5)continue;
    const xmin=Math.max(0,Math.ceil(Math.min(ax,bx,cx))),xmax=Math.min(size-1,Math.floor(Math.max(ax,bx,cx)));
    const zmin=Math.max(0,Math.ceil(Math.min(az,bz,cz))),zmax=Math.min(size-1,Math.floor(Math.max(az,bz,cz)));
    for(let z=zmin;z<=zmax;z++)for(let x=xmin;x<=xmax;x++) {
      const wb=((x-ax)*acz-(z-az)*acx)/area;
      const wc=(abx*(z-az)-abz*(x-ax))/area;
      if(wb>=0&&wc>=0&&wb+wc<=1) {
        const p=z*size+x;
        height[p]=Math.max(height[p],ha+wb*(hb-ha)+wc*(hc-ha));
      }
    }
  }

  const directions=Array.from({length:12},(_,i)=>{
    const angle=i*Math.PI/6;
    return [1,2,4,7,12,20].map(radius=>{
      const dx=Math.round(radius*Math.cos(angle)),dz=Math.round(radius*Math.sin(angle));
      return {dx,dz,distanceSq:(dx*dx+dz*dz)/(scale*scale)};
    });
  });
  const visibility=new Uint8Array(size*size);
  for(let z=0;z<size;z++)for(let x=0;x<size;x++) {
    let occluded=0;
    for(const samples of directions) {
      let horizon=0;
      for(const {dx,dz,distanceSq} of samples) {
        const nx=x+dx,nz=z+dz;
        if(nx<0||nx>=size||nz<0||nz>=size)break;
        const h=height[nz*size+nx],squared=h*h;
        horizon=Math.max(horizon,squared/(squared+distanceSq));
      }
      occluded+=horizon;
    }
    visibility[z*size+x]=Math.round(255*(1-occluded/directions.length));
  }
  const map=new T.DataTexture(visibility,size,size,T.RedFormat);
  map.channel=1;map.name='Display board diffuse sky visibility';
  map.minFilter=T.LinearMipmapLinearFilter;map.magFilter=T.LinearFilter;
  map.generateMipmaps=true;map.needsUpdate=true;
  const pos=board.geometry.getAttribute('position'),uv=new Float32Array(pos.count*2);
  for(let i=0;i<pos.count;i++) {
    uv[2*i]=pos.getX(i)/width+.5;uv[2*i+1]=pos.getZ(i)/width+.5;
  }
  board.geometry.setAttribute('uv1',new T.BufferAttribute(uv,2));
  board.material.aoMap=map;
}
