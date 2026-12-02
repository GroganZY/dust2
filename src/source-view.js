import * as T from 'three';

// The scaled 3D sky has kilometres of terrain behind a room-sized playable area.
// A separate depth pass retains the street's near-plane precision and the distant skyline.
export function createSourceView(renderer,scene,source){
  const exterior=new T.Scene(), farCamera=new T.PerspectiveCamera();
  source.sky.attach(exterior,Math.PI/2);source.sky.attach(scene,Math.PI/2);
  scene.background=null;
  const fill=new T.HemisphereLight('#e3e8ed','#bcab96',1.08);
  const sun=new T.DirectionalLight();
  sun.position.fromArray(source.info.towardsSunViewerYUp);
  sun.color.fromArray(source.info.sunLinearRadiance);sun.intensity=Math.PI;
  exterior.add(fill,sun,source.skybox);
  // All transforms in these two worlds are static. The roaming and sky cameras
  // are independent, so moving through a street only has to update the cameras.
  for(const world of [scene,exterior]){
    world.updateMatrixWorld(true);
    world.matrixWorldAutoUpdate=false;
  }
  return function draw(camera,street,viewmodel,foot){
    source.post.renderDraw(()=>{
      if(!street){renderer.render(scene,camera);return;}
      farCamera.copy(camera,false);farCamera.near=.4;farCamera.far=18000;
      farCamera.updateProjectionMatrix();farCamera.updateMatrixWorld();
      const saved=renderer.autoClear;
      const updateWorldShadow=renderer.shadowMap.needsUpdate;
      try{
        renderer.autoClear=true;
        // The sky scene has no shadow casters. Preserve a requested rebuild
        // for the main sun after hiding the exhibit or entering at street level.
        renderer.shadowMap.needsUpdate=false;
        renderer.render(exterior,farCamera);
        renderer.clearDepth();
        renderer.autoClear=false;
        renderer.shadowMap.needsUpdate=updateWorldShadow;
        renderer.render(scene,camera);
        viewmodel?.(renderer,camera,foot);
      }finally{renderer.autoClear=saved;}
    });
  };
}
