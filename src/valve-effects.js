import * as T from 'three';
import source from './valve-effect-masks.json';

async function decodeMask(url) {
  const blob = await (await fetch(url)).blob();
  const image = await createImageBitmap(blob,{colorSpaceConversion:'none',premultiplyAlpha:'none'});
  const texture = new T.Texture(image);
  texture.flipY=false;
  texture.colorSpace=T.NoColorSpace;
  texture.wrapS=texture.wrapT=T.RepeatWrapping;
  texture.minFilter=T.LinearMipmapLinearFilter;
  texture.magFilter=T.LinearFilter;
  texture.needsUpdate=true;
  return texture;
}

function depthCapture() {
  const depth=new T.DepthTexture(1,1,T.UnsignedIntType);
  const target=new T.WebGLRenderTarget(1,1,{depthTexture:depth,depthBuffer:true,stencilBuffer:false});
  const viewport=new T.Vector2(1,1);
  const planes=new T.Vector2(1,2);
  const enabled={value:0};
  let frame=-1;
  function capture(renderer,scene,camera) {
    const current=renderer.getRenderTarget();
    if (!current) {enabled.value=0;return;}
    if (frame===renderer.info.render.frame) return;
    frame=renderer.info.render.frame;
    viewport.set(current.width,current.height);
    planes.set(camera.near,camera.far);
    target.setSize(current.width,current.height);

    // The first transparent card sees exactly the opaque depth for this view.
    // A separate depth attachment avoids a read/write feedback loop, also when
    // the source is an MSAA framebuffer. Preserve Three's state after the blit.
    const gl=renderer.getContext();
    renderer.setRenderTarget(target);
    const destination=gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
    renderer.setRenderTarget(current);
    const framebuffer=gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
    const priorRead=gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER,framebuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,destination);
    gl.blitFramebuffer(0,0,current.width,current.height,0,0,current.width,current.height,
      gl.DEPTH_BUFFER_BIT,gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER,priorRead);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,framebuffer);
    enabled.value=1;
  }
  return {depth,viewport,planes,enabled,capture,dispose:()=>target.dispose()};
}

function materialFor(original, params, textures, white, captured, sourceUnits, colors) {
  const values=params.scalars;
  const additive=Boolean(params.flags.F_ADDITIVE_BLEND);
  const mat=new T.MeshBasicMaterial({
    name:original.name,color:original.color,opacity:original.opacity*values.g_flOpacityScale,
    vertexColors:colors, map:original.map, transparent:true,depthWrite:false,
    side:params.flags.F_RENDER_BACKFACES?T.DoubleSide:T.FrontSide,
    blending:additive?T.AdditiveBlending:T.NormalBlending,
    fog:!additive && Boolean(original.fog),
  });
  mat.color.multiplyScalar(values.g_flColorBoost);
  mat.forceSinglePass=true;
  mat.onBeforeCompile=shader=>{
    for(let i=0;i<3;i++) {
      const [key,scale]=params.slots[i];
      shader.uniforms['dustMask'+i]={value:key?textures[key]:white};
      shader.uniforms['dustUVScale'+i]={value:new T.Vector2(...scale)};
    }
    shader.uniforms.dustFade={value:new T.Vector4(values.g_flFadeDistance*sourceUnits,
      values.g_flFadeFalloff,values.g_flFadeMin,values.g_flFadeMax)};
    shader.uniforms.dustFresnel={value:new T.Vector4(values.g_flFresnelExponent,
      values.g_flFresnelFalloff,values.g_flFresnelMin,values.g_flFresnelMax)};
    shader.uniforms.dustFeather={value:new T.Vector2(values.g_flFeatherDistance*sourceUnits,values.g_flFeatherFalloff)};
    shader.uniforms.dustViewport={value:captured.viewport};
    shader.uniforms.dustPlanes={value:captured.planes};
    shader.uniforms.dustDepth={value:captured.depth};
    shader.uniforms.dustHaveDepth=captured.enabled;
    const vary='varying vec2 vDustUV; varying vec3 vDustView; varying vec3 vDustNormal;';
    shader.vertexShader=shader.vertexShader.replace('#include <common>','#include <common>\n'+vary)
      .replace('#include <project_vertex>',`#include <project_vertex>
        vDustUV=uv; vDustView=mvPosition.xyz; vDustNormal=normalMatrix*normal;`);
    shader.fragmentShader=shader.fragmentShader.replace('#include <common>',`#include <common>
      ${vary}
      uniform sampler2D dustMask0,dustMask1,dustMask2,dustDepth;
      uniform vec2 dustUVScale0,dustUVScale1,dustUVScale2,dustFeather,dustViewport,dustPlanes;
      uniform vec4 dustFade,dustFresnel;
      uniform float dustHaveDepth;`)
      .replace('#include <color_fragment>',`#include <color_fragment>
        float coverage=texture2D(dustMask0,vDustUV*dustUVScale0).r *
          texture2D(dustMask1,vDustUV*dustUVScale1).r *
          texture2D(dustMask2,vDustUV*dustUVScale2).r;
        vec3 N=normalize(vDustNormal);
        ${params.flags.F_RENDER_BACKFACES ? 'if(!gl_FrontFacing) N=-N;' : ''}
        float facing=clamp(dot(normalize(-vDustView),N),0.,1.);
        float facingFade=clamp(pow(facing,dustFresnel.x)*dustFresnel.y,0.,1.);
        coverage*=mix(dustFresnel.z,dustFresnel.w,facingFade);
        float distanceToEye=length(vDustView);
        coverage*=pow(mix(dustFade.z,dustFade.w,clamp(distanceToEye/dustFade.x,0.,1.)),dustFade.y);
        if(dustHaveDepth>.5){
          float depth=texture2D(dustDepth,gl_FragCoord.xy/dustViewport).r;
          float surfaceZ=dustPlanes.x*dustPlanes.y /
            max(.0000001,dustPlanes.y-depth*(dustPlanes.y-dustPlanes.x));
          float clearance=max(0.,surfaceZ+vDustView.z)*distanceToEye/max(-vDustView.z,.00001);
          coverage*=pow(clamp(clearance/dustFeather.x,0.,1.),dustFeather.y);
        }
        diffuseColor.a*=coverage;
        if(diffuseColor.a<.0001)discard;`);
  };
  // Only the backface branch specializes GLSL. UV scales and all five VMAT
  // profiles are uniforms, so the 61 cards share their GPU programs.
  mat.customProgramCacheKey=()=>`dust2-effect-${params.flags.F_RENDER_BACKFACES?2:1}`;
  return mat;
}

/** Called after map alignment and material setup, before any mesh batching. */
export async function createValveEffects() {
  const entries=await Promise.all(Object.entries(source.masks).map(async ([id,url])=>[id,await decodeMask(url)]));
  const textures=Object.fromEntries(entries);
  const white=new T.DataTexture(new Uint8Array([255,255,255,255]),1,1);
  white.needsUpdate=true;
  const captured=depthCapture();
  const created=[];
  return {
    apply(root, skyScale=1) {
      let count=0;
      const cache=new Map();
      root.traverse(mesh=>{
        if(!mesh.isMesh || Array.isArray(mesh.material))return;
        const original=mesh.material;
        const name=original.name.replace(/\.\d+$/,'');
        const params=source.materials[name];
        if(!params)return;
        const colors=Boolean(mesh.geometry.getAttribute('color'));
        const key=original.uuid+colors;
        if(!cache.has(key)) {
          const m=materialFor(original,params,textures,white,captured,skyScale/44,colors);
          created.push(m);cache.set(key,m);
        }
        mesh.material=cache.get(key);
        mesh.castShadow=false;mesh.receiveShadow=false;
        mesh.raycast=()=>{};
        mesh.onBeforeRender=captured.capture;
        count++;
      });
      return count;
    },
    dispose() {
      captured.dispose(); white.dispose();
      for(const tex of Object.values(textures)){tex.image.close();tex.dispose();}
      for(const mat of created)mat.dispose();
    },
  };
}
