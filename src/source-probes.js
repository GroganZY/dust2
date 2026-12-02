import * as T from 'three';
import { unzlibSync } from 'three/addons/libs/fflate.module.js';

function dataTexture(texture, linear = false) {
  texture.minFilter = texture.magFilter = linear ? T.LinearFilter : T.NearestFilter;
  texture.generateMipmaps = false;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

// Face order in the original atlas is Source +X,+Y,+Z,-X,-Y,-Z.
function probeShader(maxCandidates) {
  return `
    varying vec3 dustProbePosition;
    uniform highp sampler3D dustProbeAtlas;
    uniform highp usampler3D dustProbeGrid;
    uniform highp sampler2D dustProbeGroups, dustProbeVolumes;
    uniform vec3 dustProbeMin, dustProbeDims;
    uniform float dustProbeStep;
    vec3 dustProbeFace(vec3 uv, int face) {
      ivec3 octant=ivec3(face&1,(face>>1)&1,(face>>2)&1);
      vec3 value=texture(dustProbeAtlas,uv+vec3(octant)*0.5).rgb;
      return 8.0*value*value;
    }
    vec4 dustProbeLight(vec3 n, out float coverage) {
      coverage=0.0;
      vec4 light=vec4(0.0);
      ivec3 cell=ivec3(floor((dustProbePosition-dustProbeMin)/dustProbeStep));
      if(any(lessThan(cell,ivec3(0)))||any(greaterThanEqual(cell,textureSize(dustProbeGrid,0))))return light;
      int group=int(texelFetch(dustProbeGrid,cell,0).r);
      if(group==0)return light;
      vec3 weights=n*n;
      for(int i=0;i<${maxCandidates};i++){
        int id=int(round(texelFetch(dustProbeGroups,ivec2(i,group),0).r*255.0))-1;
        if(id<0)break;
        vec3 p=dustProbePosition-texelFetch(dustProbeVolumes,ivec2(0,id),0).xyz;
        vec3 extent=texelFetch(dustProbeVolumes,ivec2(1,id),0).xyz;
        vec3 edge=min(p,extent-p);
        if(any(lessThanEqual(edge,vec3(0.0))))continue;
        vec3 fade=clamp(edge*texelFetch(dustProbeVolumes,ivec2(2,id),0).xyz,0.0,1.0);
        float weight=(1.0-coverage)*smoothstep(0.0,1.0,min(fade.x,min(fade.y,fade.z)));
        vec3 size=texelFetch(dustProbeVolumes,ivec2(3,id),0).xyz;
        vec3 offset=texelFetch(dustProbeVolumes,ivec2(4,id),0).xyz;
        // Filtering stays half a reduced voxel inside each individual volume.
        vec3 uv=0.5*(offset+clamp(size*p/extent,vec3(1.0),max(vec3(1.0),size-1.0)))/dustProbeDims;
        vec3 diffuse=weights.x*dustProbeFace(uv,n.x<0.0?3:0)+weights.y*dustProbeFace(uv,n.y<0.0?4:1)+weights.z*dustProbeFace(uv,n.z<0.0?5:2);
        vec3 sunUv=(offset+size*clamp(p/extent,0.0,1.0))/dustProbeDims;
        float sunOcclusion=texture(dustProbeAtlas,sunUv).a;
        light+=weight*vec4(diffuse,sunOcclusion);
        coverage+=weight;
        if(coverage>0.999)break;
      }
      return light;
    }
  `;
}

export function createSourceProbes(bytes) {
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(view.getUint32(0)!==0x4c505632)throw new Error('Invalid Dust II light probe header');
  const headerEnd=8+view.getUint32(4,true);
  const {dims,gridSize,volumes,groups,min,step}=JSON.parse(new TextDecoder().decode(bytes.subarray(8,headerEnd)));
  const raw=unzlibSync(bytes.subarray(headerEnd));
  const atlasBytes=dims.reduce((v,n)=>v*n,4),cells=gridSize.reduce((v,n)=>v*n,1);
  if(raw.length!==atlasBytes+cells*2)throw new Error('Incomplete Dust II light probe data');
  const atlas=dataTexture(new T.Data3DTexture(raw.subarray(0,atlasBytes),...dims),true);
  atlas.format=T.RGBAFormat;
  const grid=dataTexture(new T.Data3DTexture(new Uint16Array(raw.buffer,raw.byteOffset+atlasBytes,cells),...gridSize));
  grid.format=T.RedIntegerFormat;grid.type=T.UnsignedShortType;
  const count=Math.max(...groups.map(g=>g.length));
  const groupData=new Uint8Array(count*groups.length);
  groups.forEach((g,row)=>g.forEach((id,col)=>{groupData[row*count+col]=id+1;}));
  const members=dataTexture(new T.DataTexture(groupData,count,groups.length,T.RedFormat));
  const volumeData=new Float32Array(volumes.length*20);
  volumes.forEach((v,i)=>{
    const extent=v.max.map((n,axis)=>n-v.min[axis]);
    const invFade=v.fade.map(n=>1/Math.max(.001,n));
    [v.min,extent,invFade,v.size,v.offset].forEach((xyz,j)=>volumeData.set(xyz,20*i+4*j));
  });
  const params=dataTexture(new T.DataTexture(volumeData,5,volumes.length,T.RGBAFormat,T.FloatType));
  const uniforms={dustProbeAtlas:{value:atlas},dustProbeGrid:{value:grid},dustProbeVolumes:{value:params},
    dustProbeGroups:{value:members},dustProbeMin:{value:new T.Vector3(...min)},dustProbeDims:{value:new T.Vector3(...dims)},dustProbeStep:{value:step}};
  const fragment=probeShader(count);
  function attach(material) {
    const oldCompile=material.onBeforeCompile.bind(material),oldKey=material.customProgramCacheKey.bind(material);
    material.customProgramCacheKey=()=>oldKey()+'-dust-lpv';
    material.onBeforeCompile=(shader,renderer)=>{
      oldCompile(shader,renderer);
      Object.assign(shader.uniforms,uniforms);
      shader.vertexShader='varying vec3 dustProbePosition;\n'+shader.vertexShader.replace('#include <project_vertex>',`
        #include <project_vertex>
        vec3 probeWorld=(modelMatrix*vec4(transformed,1.0)).xyz;
        dustProbePosition=44.0*vec3(probeWorld.x-5.072727,22.413636-probeWorld.z,probeWorld.y);`);
      // Both masks attenuate the same sun. Preserve sharper mesh self shadows without darkening
      // surfaces twice at the soft edge of a building's cast shadow.
      const begin=T.ShaderChunk.lights_fragment_begin.replace(/directLight\.color \*= (\( directLight\.visible && receiveShadow \) \? getShadow\( directionalShadowMap[^;]+);/,
        'directLight.color *= min(dustSunVisibility, $1);').replace(
        'getDirectionalLightInfo( directionalLight, directLight );',`getDirectionalLightInfo( directionalLight, directLight );
        #if !defined(USE_SHADOWMAP) || (UNROLLED_LOOP_INDEX >= NUM_DIR_LIGHT_SHADOWS)
          directLight.color *= dustSunVisibility;
        #endif`);
      shader.fragmentShader=fragment+shader.fragmentShader.replace('#include <lights_fragment_begin>',`
        vec3 probeNormal=inverseTransformDirection(normal,viewMatrix);
        float dustCoverage;
        vec4 bakedProbe=dustProbeLight(vec3(probeNormal.x,-probeNormal.z,probeNormal.y),dustCoverage);
        float dustSunVisibility=1.0-bakedProbe.a;
        ${begin}`).replace('#include <lights_fragment_maps>',`
          #include <lights_fragment_maps>
          irradiance=(1.0-dustCoverage)*irradiance+PI*bakedProbe.rgb;
          #if defined(USE_ENVMAP) && defined(RE_IndirectSpecular)
            iblIrradiance*=1.0-dustCoverage;
          #endif`);
    };
  }
  return {
    apply(map){
      const seen=new Set();let meshes=0;
      map.traverse(node=>{
        if(!node.isMesh||node.geometry.hasAttribute('_dust_light_uv')||!node.material.isMeshStandardMaterial)return;
        if(!seen.has(node.material)){attach(node.material);seen.add(node.material);}
        meshes++;
      });
      return meshes;
    }
  };
}
