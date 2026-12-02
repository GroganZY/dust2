import * as T from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { readResource } from './resource-pack.js';

export async function createPlayerView(source){
  const asset=await readResource('playerView');
  const {scene:model}=await new GLTFLoader().parseAsync(asset.buffer,'');
  const scene=new T.Scene(), camera=new T.PerspectiveCamera(52,1,.015,4);
  // VRF exports Source's forward axis as positive Z. The idle pose already
  // contains both hands and the weapon attachment in one coordinate system.
  model.rotation.y=Math.PI;
  scene.add(model);
  scene.environment=source.sky.environment;
  scene.environmentIntensity=1.75;
  const sun=new T.DirectionalLight(0xffedce,3.2);
  const ambient=new T.HemisphereLight(0xf3f5ff,0xd4b8a1,2.6);
  scene.add(sun,ambient);
  const skyRotation=new T.Quaternion().setFromAxisAngle(new T.Vector3(0,1,0),Math.PI/2);
  const worldSun=new T.Vector3().fromArray(source.info.towardsSunViewerYUp);
  const inverse=new T.Quaternion();
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  let previous=null,phase=0;
  return function draw(renderer,worldCamera,foot){
    const aspect=worldCamera.aspect;
    if(camera.aspect!==aspect || !previous){
      // On tall displays preserve the horizontal framing and anchor it below the reticle.
      const fit=Math.min(1,aspect/.98);
      camera.aspect=aspect;
      camera.fov=T.MathUtils.radToDeg(2*Math.atan(Math.tan(T.MathUtils.degToRad(26))/fit));
      camera.updateProjectionMatrix();
      camera.projectionMatrix.elements[9]+=1-fit;
      camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    }
    let bob=0;
    if(previous && !reduced.matches){
      const distance=Math.hypot(foot.x-previous.x,foot.y-previous.y);
      if(distance>0 && distance<80){
        phase=(phase+distance*.043)%(Math.PI*2);
        bob=Math.min(distance/2,1);
      }
    }
    previous={x:foot.x,y:foot.y};
    model.position.set(.055*Math.min(1,aspect)+.004*Math.sin(phase)*bob,
      -.055+.003*Math.cos(2*phase)*bob,-.19);
    // Keep the map sun in world space while the viewmodel follows the player.
    inverse.copy(worldCamera.quaternion).invert();
    sun.position.copy(worldSun).applyQuaternion(inverse);
    ambient.position.set(0,1,0).applyQuaternion(inverse);
    scene.environmentRotation.setFromQuaternion(inverse.multiply(skyRotation));
    renderer.clearDepth();
    renderer.render(scene,camera);
  };
}
