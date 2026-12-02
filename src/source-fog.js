import * as T from 'three';

// de_dust2's env_cubemap_fog, evaluated in the shared viewer world (44 Hammer units per unit).
// Both the main map and the aligned 16:1 sky scene use this coordinate system.
const fogTerms = `
  float distanceHU = length(dustFogFromEye) * 44.0;
  float heightHU = (cameraPosition.y + dustFogFromEye.y) * 44.0;
  if (distanceHU > 512.0 && heightHU < 21054.800781) {
    float distanceTerm = pow(max((distanceHU - 512.0) / (9000.0 - 512.0), 0.0001), 1.3);
    float heightTerm = clamp(1.0 - heightHU / 21054.800781, 0.0001, 1.0);
    float blend = min(distanceTerm, 1.0) * heightTerm;
    float opacity = blend * 0.5 * dustFogAmount;`;

const composeFog = `
    vec3 direction = dustFogSkyRotation * normalize(dustFogFromEye);
    float mip = (1.0 - blend) * dustFogBlurMip;
    vec3 fogColor = textureLod(dustFogSky, direction, mip).rgb * dustFogExposure;
    outgoingLight = mix(outgoingLight, fogColor, opacity);
  }`;

/** Attaches the map's directional, height-dependent cubemap fog after existing material hooks. */
export function createSourceFog(renderer, sky, skyInfo, mapYaw) {
  // Reconstruct ordinary HDR cube mips from the source sky. The scene's PMREM
  // uses a specular BRDF filter, whereas this effect samples a regular mip LOD.
  const panorama = sky.panorama.clone();
  panorama.generateMipmaps = true;
  panorama.minFilter = T.LinearMipmapLinearFilter;
  panorama.needsUpdate = true;
  const cube = new T.WebGLCubeRenderTarget(skyInfo.sourceFaceSize, { depthBuffer: false });
  try {
    cube.fromEquirectangularTexture(renderer, panorama);
  } finally {
    panorama.dispose();
  }
  const rotation = new T.Matrix4().makeRotationY(-mapYaw);
  const uniforms = {
    dustFogSky: { value: cube.texture },
    dustFogSkyRotation: { value: new T.Matrix3().setFromMatrix4(rotation) },
    dustFogExposure: { value: skyInfo.brightnessScale * 2 ** skyInfo.brightnessEV },
    dustFogBlurMip: { value: Math.log2(skyInfo.sourceFaceSize) - 3 },
  };
  const applied = new WeakSet();
  const amount={value:1};
  function wrap(material) {
    if (applied.has(material) || !(material.isMeshStandardMaterial || material.isMeshBasicMaterial)) return;
    // The packed glTF drops VMAT extras. These are the native map's two
    // explicitly fog-disabled materials, the distant cloud and the sun disk.
    const name = material.name.replace(/\.\d+$/, '');
    if (material.userData.vmat?.IntParams?.g_bFogEnabled === 0 ||
        name === 'nuke_clouds_002' || name === 'sun_disc_glow_001') return;
    const additive = material.blending === T.AdditiveBlending;
    const previous = material.onBeforeCompile.bind(material);
    const baseKey = material.customProgramCacheKey();
    material.onBeforeCompile = (shader, renderer) => {
      previous(shader, renderer);
      Object.assign(shader.uniforms, uniforms);
      shader.uniforms.dustFogAmount=amount;
      shader.vertexShader = 'varying vec3 dustFogFromEye;\n' + shader.vertexShader.replace(
        '#include <project_vertex>',
        '#include <project_vertex>\ndustFogFromEye = (vec4(mvPosition.xyz, 0.0) * viewMatrix).xyz;'
      );
      shader.fragmentShader = `varying vec3 dustFogFromEye;
        uniform samplerCube dustFogSky;
        uniform mat3 dustFogSkyRotation;
        uniform float dustFogExposure, dustFogBlurMip, dustFogAmount;
        ` + shader.fragmentShader.replace('#include <opaque_fragment>',
          fogTerms + (additive ? 'outgoingLight *= 1.0 - opacity; }' : composeFog) + '\n#include <opaque_fragment>');
    };
    material.customProgramCacheKey = () => baseKey + '|dust-cube-fog:' + Number(additive);
    material.needsUpdate = true;
    applied.add(material);
  }
  return {
    setStreet(active){amount.value=Number(active);},
    apply(root) {
      root.traverse(mesh => {
        if (!mesh.isMesh) return;
        if (Array.isArray(mesh.material)) mesh.material.forEach(wrap);
        else wrap(mesh.material);
      });
    },
    dispose: () => cube.dispose(),
  };
}
