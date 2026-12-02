import * as T from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { createExhibitSupport } from './exhibit-support.js';
import { addBoardOcclusion } from './exhibit-light.js';

function createStudioFloor(backdrop, towardsSun) {
  const material = new T.ShaderMaterial({
    uniforms: {
      backdrop: {value:backdrop},
      fill: {value:new T.Color('#798487')},
      shadowOffset: {value:new T.Vector2(-towardsSun[0],-towardsSun[2]).multiplyScalar(2.55/towardsSun[1])}
    },
    vertexShader: `
      varying vec2 floorPosition;
      void main() {
        floorPosition=vec2(position.x,-position.y);
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader: `
      uniform vec3 backdrop, fill;
      uniform vec2 shadowOffset;
      varying vec2 floorPosition;
      float boxDistance(vec2 p) {
        vec2 edge=abs(p)-vec2(89.50);
        return length(max(edge,0.))+min(max(edge.x,edge.y),0.);
      }
      void main() {
        float dist=boxDistance(floorPosition);
        float contact=1.-smoothstep(-.45,1.8,dist);
        float penumbra=1.-smoothstep(-1.5,3.2,boxDistance(floorPosition-shadowOffset));
        float ambient=exp(-max(0.,dist)*.14);
        vec2 lightFalloff=(floorPosition-vec2(-15.,-20.))/vec2(186.,158.);
        vec3 color=mix(backdrop,fill,exp(-dot(lightFalloff,lightFalloff)*1.7));
        color*=1.-.42*contact;
        color*=1.-.26*penumbra;
        color*=1.-.22*ambient;
        gl_FragColor=vec4(color,1.);
      }`,
    toneMapped:false
  });
  const floor = new T.Mesh(new T.PlaneGeometry(1000,1000), material);
  floor.name = 'Studio floor and pedestal contact shadow';
  floor.rotation.x = -Math.PI/2;
  floor.position.y = -7.41;
  return floor;
}

// The display base is visible only in the overview. Its footprint encloses
// the main VPK mesh bounds, including the buildings outside the walkable streets.
export function createStudio(scene, renderer, info) {
  const stand=new T.Group();
  stand.position.set(-10.8,-.09,-.3);
  let board;
  for(const [width,height,y,radius,color] of [
    [179.0,1.18,-6.69,.27,'#535658'],
    [179.26,.22,-6.03,.08,'#a49c8c'],
    [178.88,1.18,-5.43,.18,'#8d9498']
  ]) {
    const lip=new T.Mesh(new RoundedBoxGeometry(width,height,width,2,radius),new T.MeshLambertMaterial({color}));
    lip.position.y=y;lip.receiveShadow=true;stand.add(lip);
    board=lip;
  }
  const backdrop=new T.Color('#516063');
  stand.add(createStudioFloor(backdrop,info.towardsSunViewerYUp));
  const terrainSection=createExhibitSupport(T);
  board.onBeforeRender=()=>{
    addBoardOcclusion(board,terrainSection,stand);
    board.onBeforeRender=T.Object3D.prototype.onBeforeRender;
  };
  // Keep its measured vertices aligned with the map while the pedestal is offset.
  terrainSection.position.copy(stand.position).multiplyScalar(-1);
  terrainSection.castShadow=true;
  stand.add(terrainSection);
  scene.add(stand);

  const fill=new T.HemisphereLight('#dde6ec','#a79783',1.12);
  const sun=new T.DirectionalLight();
  sun.position.fromArray(info.towardsSunViewerYUp).multiplyScalar(130);
  sun.color.fromArray(info.sunLinearRadiance);sun.intensity=Math.PI;sun.castShadow=true;
  Object.assign(sun.shadow.camera,{left:-98,right:98,top:92,bottom:-90,near:14,far:268});
  const size=Math.min(renderer.capabilities.maxTextureSize,matchMedia('(pointer:coarse)').matches?2048:4096);
  sun.shadow.mapSize.set(size,size);sun.shadow.bias=-.00014;sun.shadow.normalBias=.022;
  scene.add(fill,sun,sun.target);
  return {
    setStreet(active) {
      const showPedestal=!active;
      if(stand.visible!==showPedestal) renderer.shadowMap.needsUpdate=true;
      stand.visible=showPedestal;
      sun.shadow.intensity=active?1:.8;
      scene.background=active?null:backdrop;
    }
  };
}
