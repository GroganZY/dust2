import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { loadSurfaceLayers,applySurfaceLayers } from './surface-layers.js';
import { createValveSky,placeValveSkybox,createValvePostPass } from './valve-sky.js';
import { createSourceFog } from './source-fog.js';
import { createValveEffects } from './valve-effects.js';
import { readResource } from './resource-pack.js';
import { loadSunMask } from './sun-mask.js';
import { createSourceProbes } from './source-probes.js';
import { configureMapTextureSampling } from './material-sampling.js';

async function pngTexture(bytes){
  const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}),{colorSpaceConversion:'none',premultiplyAlpha:'none'});
  const tex=new T.Texture(bitmap);
  tex.flipY=false;tex.colorSpace=T.NoColorSpace;tex.generateMipmaps=false;
  tex.minFilter=tex.magFilter=T.LinearFilter;tex.needsUpdate=true;return tex;
}
function hdrTexture(bytes) {
  const buffer=bytes.byteOffset===0 && bytes.byteLength===bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
  const raw=new HDRLoader().parse(buffer);
  const tex=new T.DataTexture(raw.data,raw.width,raw.height,T.RGBAFormat,raw.type);
  tex.minFilter=tex.magFilter=T.LinearFilter;tex.generateMipmaps=false;tex.flipY=false;
  tex.colorSpace=T.LinearSRGBColorSpace;tex.needsUpdate=true;return tex;
}
function alignMap(group){
  group.rotation.y=Math.PI/2;group.scale.setScalar(1/(44*.0254));
  group.position.set(5.072727,0,22.413636);group.updateMatrixWorld(true);
}
// The two visibility maps describe the same sunlight. A second occluder can
// block additional light, but a shared penumbra must only be applied once.
const bakedDirectionalLights = T.ShaderChunk.lights_fragment_begin.replace(
  /directLight\.color \*= ([^;]*getShadow\( directionalShadowMap\[ i \][^;]*);\s*#endif/,
  `directLight.color *= min(1.0 - texture2D(csSunMask, csLm).r, ($1));
   #else
     directLight.color *= 1.0 - texture2D(csSunMask, csLm).r;
   #endif`
);
function lightmapMeshes(map,atlas,mask,dominant){
  const caches=[new Map(),new Map()];
  let lit=0,unmapped=0;
  map.traverse(mesh=>{
    if(!mesh.isMesh)return;
    mesh.castShadow=true;mesh.receiveShadow=true;
    const original=mesh.material;
    if(!original.isMeshStandardMaterial)return;
    const baked=mesh.geometry.hasAttribute('_dust_light_uv');
    if(baked)lit++;else unmapped++;
    const cache=caches[Number(baked)];
    if(!cache.has(original)){
      const mat=original.clone();
      // The ORM composites in VRF 21.2's macOS export store metal in R and
      // occlusion in B. The shared dielectric default is RGB(0,255,255).
      // Leave green roughness, base colour and tangent-space normals untouched.
      const packedOrm=!!mat.metalnessMap;
      mat.customProgramCacheKey=()=>`dust-valve-light-v3:${+baked}:${+packedOrm}`;
      mat.onBeforeCompile=shader=>{
        if(packedOrm){
          shader.fragmentShader=shader.fragmentShader
            .replace('#include <metalnessmap_fragment>',T.ShaderChunk.metalnessmap_fragment.replace('texelMetalness.b','texelMetalness.r'))
            .replace('#include <aomap_fragment>',T.ShaderChunk.aomap_fragment.replace('vAoMapUv ).r','vAoMapUv ).b'));
        }
        if(!baked)return;
        shader.uniforms.csIrradiance={value:atlas};shader.uniforms.csSunMask={value:mask};shader.uniforms.csDirection={value:dominant};
        shader.vertexShader='attribute vec2 _dust_light_uv; varying vec2 csLm;\n'+shader.vertexShader;
        shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\ncsLm=_dust_light_uv;');
        shader.fragmentShader='varying vec2 csLm; uniform sampler2D csIrradiance; uniform sampler2D csSunMask;uniform sampler2D csDirection;\n'+shader.fragmentShader;
        shader.fragmentShader=shader.fragmentShader.replace('#include <lights_fragment_begin>',bakedDirectionalLights);
        shader.fragmentShader=shader.fragmentShader.replace('#include <lights_fragment_maps>',
          `#include <lights_fragment_maps>
          vec3 csLight=texture2D(csIrradiance,csLm).rgb;
          #ifdef USE_NORMALMAP_TANGENTSPACE
            vec3 encoded=texture2D(csDirection,csLm).rgb;
            vec2 xy=encoded.xy*2.-1.;
            xy*=.99619/max(.99619,length(xy));
            float z=sqrt(max(.0076,1.-dot(xy,xy)));
            csLight*=mix(max(0.,dot(normalize(mapN),vec3(xy,z)))/z,1.,encoded.z);
          #endif
          irradiance=PI*csLight;
          // The baked irradiance already includes sky. Keep the sky's specular
          // reflection but exclude Three's second diffuse environment term.
          #if defined(USE_ENVMAP) && defined(RE_IndirectSpecular)
            iblIrradiance=vec3(0.);
          #endif
        `);
      };
      cache.set(original,mat);
    }
    mesh.material=cache.get(original);
  });
  return {lit,unmapped};
}

export async function loadAuthentic(renderer){
  const basis=new KTX2Loader();
  const manager=new T.LoadingManager();
  const releases=[];
  if(window.dustResources.basisJS){
    const files=new Map();
    for(const [name,k,type] of [['basis_transcoder.js','basisJS','text/javascript'],['basis_transcoder.wasm','basisWasm','application/wasm']]){
      const u=URL.createObjectURL(new Blob([await readResource(k)],{type}));files.set(name,u);releases.push(u);
    }
    const localManager=new T.LoadingManager();
    localManager.setURLModifier(path=>files.get(path.split('/').pop())||path);
    basis.manager=localManager;basis.setTranscoderPath('basis/').setWorkerLimit(2).detectSupport(renderer);
  }
  const loader=new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder).setKTX2Loader(basis);
  try{
    const info=JSON.parse(new TextDecoder().decode(await readResource('lighting')));
    const map=(await loader.parseAsync((await readResource('map')).buffer,'')).scene;
    configureMapTextureSampling(map,renderer);
    const atlas=hdrTexture(await readResource('irradiance'));
    const mask=await loadSunMask(renderer,pngTexture);
    const lmStats=lightmapMeshes(map,atlas,mask,await pngTexture(await readResource('directionalIrradiance')));
    const layers=await loadSurfaceLayers(await readResource('layers'));
    lmStats.layered=applySurfaceLayers(map,layers);
    const probes=createSourceProbes(await readResource('probes'));
    lmStats.probed=probes.apply(map);
    map.traverse(obj=>{if(obj.isLight)obj.visible=false;});
    alignMap(map);
    const skybox=(await loader.parseAsync((await readResource('skybox')).buffer,'')).scene;
    lightmapMeshes(skybox,hdrTexture(await readResource('skyIrradiance')),await pngTexture(await readResource('skyDirectShadow')),await pngTexture(await readResource('skyDirectionalIrradiance')));
    applySurfaceLayers(skybox,layers);
    placeValveSkybox(skybox,map);
    skybox.traverse(obj=>{if(obj.isLight)obj.visible=false;if(obj.isMesh){obj.castShadow=false;obj.receiveShadow=false;}});
    const effects=await createValveEffects();
    lmStats.effects=effects.apply(map);
    lmStats.skyEffects=effects.apply(skybox,16);
    const skyInfo=JSON.parse(new TextDecoder().decode(await readResource('skyInfo')));
    const sky=createValveSky(renderer,await readResource('skyHDR'),skyInfo);
    const fog=createSourceFog(renderer,sky,skyInfo,map.rotation.y);
    fog.apply(map);fog.apply(skybox);
    const post=createValvePostPass(renderer,await readResource('skyLUT'));
    return {map,info,lmStats,sky,skybox,post,fog};
  }finally{
    basis.dispose();
    for(const u of releases)URL.revokeObjectURL(u);
  }
}
