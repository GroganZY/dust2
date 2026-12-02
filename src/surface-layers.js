import * as T from 'three';

export async function loadSurfaceLayers(bytes){
  const length=new DataView(bytes.buffer,bytes.byteOffset,4).getUint32(0,true);
  const data=JSON.parse(new TextDecoder().decode(bytes.subarray(4,4+length)));
  const materialTextures=new Map();
  for(const [key,[start,size,role]] of Object.entries(data.images)){
    const block=bytes.subarray(4+length+start,4+length+start+size);
    const bitmap=await createImageBitmap(new Blob([block],{type:'image/webp'}),{premultiplyAlpha:'none',colorSpaceConversion:'none'});
    const tex=new T.Texture(bitmap);tex.flipY=false;
    tex.wrapS=tex.wrapT=T.RepeatWrapping;tex.anisotropy=4;tex.colorSpace=role==='color'?T.SRGBColorSpace:T.NoColorSpace;
    tex.needsUpdate=true;materialTextures.set(key,tex);
  }
  return {materials:data.materials,textures:materialTextures};
}

function tint(values){return new T.Color().setRGB(...values,T.SRGBColorSpace);}
/** Reapply the Source material's authored second layer and per-vertex blend values. */
export function applySurfaceLayers(root,layers){
  const cache=new Map();let count=0;
  root.traverse(obj=>{
    if(!obj.isMesh||!obj.geometry.hasAttribute('_dust_blend'))return;
    const old=obj.material, params=layers.materials[old.name];
    if(!params||!old.map)return;
    if(!cache.has(old)){
      const mat=old.clone();
      const previous=old.onBeforeCompile.bind(old);
      mat.customProgramCacheKey=()=>old.customProgramCacheKey()+'+dust-layer-'+params.mode;
      mat.onBeforeCompile=shader=>{
        previous(shader);
        Object.assign(shader.uniforms,{
          csTopLayer:{value:layers.textures.get(params.color)},csBlendMask:{value:layers.textures.get(params.mask)},
          csLayerTint:{value:tint(params.tint)},csBorderTint:{value:tint(params.borderTint)},
          csSoftness:{value:params.softness},csBorder:{value:new T.Vector3(...params.border)},
          csTopScale:{value:new T.Vector2(...params.uvScale)},csMaskScale:{value:new T.Vector2(...params.maskScale)}
        });
        shader.vertexShader='attribute vec4 _dust_blend;varying float csBlend;\n'+shader.vertexShader;
        shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>','#include <begin_vertex>\ncsBlend=_dust_blend.r;');
        shader.fragmentShader=`varying float csBlend; uniform sampler2D csTopLayer, csBlendMask;
          uniform vec3 csLayerTint,csBorderTint,csBorder; uniform vec2 csTopScale,csMaskScale; uniform float csSoftness;
          float csEdge(float weight,float mask,float softness){return smoothstep(max(0.,mask-softness),min(1.,mask+softness)+.000001,weight);}
        `+shader.fragmentShader;
        shader.fragmentShader=shader.fragmentShader.replace('#include <map_fragment>',`
          #include <map_fragment>
          vec4 csMaskTex=texture2D(csBlendMask,vMapUv*csMaskScale);
          float csCut=csMaskTex.${params.mode===3?'a':'g'};
          float csRatio=${params.mode===0?'csBlend':('csEdge(csBlend,csCut,'+(params.mode===1?'csMaskTex.r':'csSoftness')+')')};
          ${params.mode>1?'float cb=csEdge(clamp(csBlend+csBorder.x,0.,1.),csCut,csBorder.y);diffuseColor.rgb*=mix(vec3(1.),csBorderTint,(1.-abs(cb*2.-1.))*csBorder.z);':''}
          diffuseColor.rgb=mix(diffuseColor.rgb,texture2D(csTopLayer,vMapUv*csTopScale).rgb * csLayerTint * diffuse,csRatio);
        `);
      };
      cache.set(old,mat);
    }
    obj.material=cache.get(old);count++;
  });
  return count;
}
