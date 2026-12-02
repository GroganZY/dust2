import * as T from 'three';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

function asBuffer(bytes) {
  if (bytes instanceof ArrayBuffer) return bytes;
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
}

/** sky.hdr is already oriented in VRF glTF world axes. mapYaw aligns that world to the viewer. */
export function createValveSky(renderer, hdrBytes, info) {
  const raw = new HDRLoader().parse(asBuffer(hdrBytes));
  const panorama = new T.DataTexture(raw.data,raw.width,raw.height,T.RGBAFormat,raw.type);
  panorama.name = 'Dust II • sky_de_dust2';
  panorama.colorSpace = T.LinearSRGBColorSpace;
  panorama.flipY = true;
  panorama.minFilter = panorama.magFilter = T.LinearFilter;
  panorama.generateMipmaps = false;
  panorama.mapping = T.EquirectangularReflectionMapping;
  panorama.needsUpdate = true;
  const generator = new T.PMREMGenerator(renderer);
  const prefiltered = generator.fromEquirectangular(panorama);
  generator.dispose();
  const intensity = 2 ** info.brightnessEV * info.brightnessScale;
  return {
    panorama,
    environment: prefiltered.texture,
    attach(scene, mapYaw = 0) {
      scene.background = panorama;
      scene.backgroundIntensity = intensity;
      scene.backgroundRotation.set(0,mapYaw,0);
      scene.environment = prefiltered.texture;
      scene.environmentRotation.set(0,mapYaw,0);
      scene.environmentIntensity = intensity;
    },
    dispose() { panorama.dispose(); prefiltered.dispose(); },
  };
}

/** Place a separately loaded VRF sky map into main scene coordinates, including the map's display transform. */
export function placeValveSkybox(skyGroup, alignedMap) {
  alignedMap.updateWorldMatrix(true,false);
  skyGroup.matrix.copy(alignedMap.matrixWorld)
    .multiply(new T.Matrix4().makeTranslation(125.1712,-82.0928,3.2512))
    .multiply(new T.Matrix4().makeScale(16,16,16));
  skyGroup.matrixAutoUpdate = false;
  skyGroup.updateMatrixWorld(true);
  return skyGroup;
}

const vert = `
  in vec3 position;
  out vec2 vUV;
  void main() {
    vUV = position.xy * .5 + .5;
    gl_Position = vec4(position.xy,0.,1.);
  }
`;

function fullscreen(fragmentShader, uniforms) {
  return new T.RawShaderMaterial({
    glslVersion:T.GLSL3, vertexShader:vert, fragmentShader, uniforms,
    depthWrite:false, depthTest:false, blending:T.NoBlending, toneMapped:false,
  });
}

/**
 * Draw the main scene in linear HDR, then apply the map's exported RGBA8 LUT.
 * renderDraw(draw, exposure) accepts a custom drawing callback for multi-scene skybox rendering.
 * Exposure is a linear scalar, clamped to the map's master post_processing_volume.
 */
export function createValvePostPass(renderer, lutBytes) {
  const bytes = lutBytes instanceof Uint8Array ? lutBytes : new Uint8Array(lutBytes);
  if (bytes.length !== 32 ** 3 * 4) throw new Error('Unexpected de_dust2 color correction volume');
  const lut = new T.Data3DTexture(bytes,32,32,32);
  lut.format = T.RGBAFormat;
  lut.minFilter = lut.magFilter = T.LinearFilter;
  lut.unpackAlignment = 1;
  lut.needsUpdate = true;

  const gl = renderer.getContext();
  const supported = gl.getInternalformatParameter(gl.RENDERBUFFER,gl.RGBA16F,gl.SAMPLES);
  const samples = Math.min(supported?.[0] || 0, 4);
  // Depth is used only during geometry rendering. Both post passes sample color.
  const linear = new T.WebGLRenderTarget(1,1,{
    type:T.HalfFloatType,depthBuffer:true,resolveDepthBuffer:false,samples,
  });
  const bloom = new T.WebGLRenderTarget(1,1,{
    type:T.HalfFloatType,depthBuffer:false,minFilter:T.LinearMipmapLinearFilter,
    magFilter:T.LinearFilter,generateMipmaps:true,
  });
  const uniforms = {
    uScene:{value:linear.texture},uLut:{value:lut},uBloom:{value:bloom.texture},
    uLightUnits:{value:new T.Vector3(.90,.90,.90)},uExposure:{value:1},uWhite:{value:2**1.648926},
  };
  const extract = fullscreen(`
    precision highp float;
    in vec2 vUV;
    out vec4 outputPixel;
    uniform sampler2D uScene;
    uniform float uExposure; uniform vec3 uLightUnits;
    void main() {
      vec2 stepSize = 1./vec2(textureSize(uScene,0));
      vec3 sum = vec3(0.);
      for(int y=0;y<4;y++) for(int x=0;x<4;x++) {
        vec2 offset = (vec2(x,y)-1.5)*stepSize;
        vec3 c = max(vec3(0.),texture(uScene,vUV+offset).rgb*uLightUnits*uExposure);
        sum += c/(1.+max(c.r,max(c.g,c.b)));
      }
      sum *= 1./16.;
      vec3 linearColor=sum/max(.00001,1.-max(sum.r,max(sum.g,sum.b)));
      float lum=dot(linearColor,vec3(.30,.59,.11));
      float amount=clamp((lum*uExposure-1.974)/2.364,0.,1.);
      outputPixel=vec4(linearColor*amount*.184,1.);
    }`,uniforms);
  const grade = fullscreen(`
    precision highp float;
    precision highp sampler3D;
    in vec2 vUV;
    out vec4 outputPixel;
    uniform sampler2D uScene, uBloom;
    uniform sampler3D uLut;
    uniform float uExposure,uWhite; uniform vec3 uLightUnits;
    void main() {
      vec4 sceneColor = texture(uScene,vUV);sceneColor.rgb*=uLightUnits;
      // Dust II's specific Hable coefficients reduce algebraically to this ratio.
      // This avoids subtracting nearly equal float values in the general curve.
      vec3 x=clamp(sceneColor.rgb*uExposure*2.8,0.,uWhite);
      vec3 linearGrade=x*(1.+.0009*uWhite)/(uWhite*(1.+.0009*x));
      vec3 srgb=mix(linearGrade*12.92,1.055*pow(linearGrade,vec3(1./2.4))-.055,
                    step(vec3(.0031308),linearGrade));
      // Five equal-weight scales from the source vpost. Mip levels approximate
      // the original separable Gaussian bloom pyramid's spatial footprint.
      vec3 spread=vec3(0.);
      for(int i=0;i<5;i++) spread+=textureLod(uBloom,vUV,float(i)).rgb*.2;
      vec3 screenBloom=spread*uExposure;
      screenBloom=clamp(1.035*screenBloom/(screenBloom+.187),0.,1.);
      srgb=1.-(1.-srgb)*(1.-screenBloom);
      vec3 graded=texture(uLut,clamp(srgb,0.,1.)*(31./32.)+(.5/32.)).rgb;
      outputPixel=vec4(graded,sceneColor.a);
    }`,uniforms);
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
  const tri = new T.Mesh(geometry,extract);
  tri.frustumCulled = false;
  const screen = new T.Scene();
  screen.add(tri);
  const camera = new T.Camera();
  const size = new T.Vector2();
  function renderDraw(draw, exposure = 1) {
    const dest = renderer.getRenderTarget();
    const autoClear = renderer.autoClear;
    renderer.getDrawingBufferSize(size);
    linear.setSize(size.x,size.y);
    bloom.setSize(Math.max(1,Math.ceil(size.x/4)),Math.max(1,Math.ceil(size.y/4)));
    uniforms.uExposure.value=T.MathUtils.clamp(exposure,.925,1.1);
    try {
      renderer.setRenderTarget(linear);
      draw();
      // Both fullscreen triangles overwrite every pixel with blending disabled.
      renderer.autoClear=false;
      renderer.setRenderTarget(bloom);
      tri.material=extract;
      renderer.render(screen,camera);
      renderer.setRenderTarget(dest);
      tri.material=grade;
      renderer.render(screen,camera);
    } finally {
      renderer.autoClear=autoClear;
      renderer.setRenderTarget(dest);
    }
  }
  return {
    renderDraw,
    setLightUnits(rgb){uniforms.uLightUnits.value.fromArray(rgb);},
    render(scene,camera,exposure) { renderDraw(()=>renderer.render(scene,camera),exposure); },
    dispose() {
      geometry.dispose(); extract.dispose(); grade.dispose();
      linear.dispose(); bloom.dispose(); lut.dispose();
    },
  };
}
