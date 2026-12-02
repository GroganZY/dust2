import { sourceCameras } from './source-cameras.js';
import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { bindRoamGestures } from './roam-gestures.js';

const eye = 64 / 44;
const flyMinimum=new T.Vector3(-135,-9,-120),flyMaximum=new T.Vector3(118,140,120);
const mapPoint = ({x,y,z}) => new T.Vector3(x / 44 + 5.072727, z / 44, -y / 44 + 22.413636);
const sourcePoint = p => ({x:(p.x-5.072727)*44, y:(22.413636-p.z)*44,z:p.y*44});
const favorites=['a-site','b-site','long-a','mid-doors','upper-tunnel','lower-tunnel','catwalk','t-spawn','ct-spawn'];
// A walkable viewpoint looking up Long A toward Hôtel Aurore.
const streetEntrance={id:'a-ramp',position:{x:1450,y:2050,z:-6},lookAt:{x:1345,y:2650,z:72}};

export function createNavigation(canvas,camera,root,nav,player,onMode,options={}) {
  const orbit=new OrbitControls(camera,canvas);
  const wake=options.wake ?? (()=>{});
  orbit.addEventListener('change',wake);
  orbit.enableDamping=true;orbit.dampingFactor=.093;orbit.zoomSpeed=.87;orbit.rotateSpeed=.66;
  orbit.maxPolarAngle=Math.PI*.485;orbit.minDistance=6;orbit.maxDistance=410;
  orbit.maxTargetRadius=69;orbit.panSpeed=.8;
  const ray=new T.Raycaster(),point=new T.Vector2();
  const direction=new T.Vector3(),right=new T.Vector3(),up=new T.Vector3(0,1,0);
  const keys=new Set(), homeTarget=new T.Vector3(0,1,0);
  const touchDrive=new T.Vector2();
  let touchDuck=false;
  const doc=canvas.ownerDocument;
  if(options.source){homeTarget.set(-10.8,2,-.3);orbit.maxDistance=950;orbit.maxTargetRadius=120;}
  let mode='overview',yaw=0,pitch=0,landing=null,lastWalk=null;
  let hadMouseLock=false,unlockedAt=-Infinity,edgeTurn=0;
  function clearInput(){
    wake();
    keys.clear();touchDrive.set(0,0);player.clearInput();touchDuck=false;edgeTurn=0;
  }
  function rememberWalk(){
    if(mode==='walk')lastWalk={player:player.state,yaw,pitch};
  }
  function overview(){
    rememberWalk();
    clearInput();landing=null;
    if(doc.pointerLockElement===canvas)doc.exitPointerLock();
    // Consume the last drag's damping before setting the new framing.
    orbit.enableDamping=false;orbit.update();orbit.enableDamping=true;
    mode='overview';onMode(mode);orbit.enabled=true;camera.fov=31;camera.far=1650;
    camera.updateProjectionMatrix();orbit.target.copy(homeTarget);
    const view=new T.Vector3(.91,1.06,1.18).normalize();
    camera.position.copy(homeTarget).addScaledVector(view,185);camera.lookAt(homeTarget);camera.updateMatrixWorld();
    const htan=Math.tan(T.MathUtils.degToRad(camera.fov/2)), wtan=htan*camera.aspect;
    const vx=new T.Vector3().setFromMatrixColumn(camera.matrixWorld,0);
    const vy=new T.Vector3().setFromMatrixColumn(camera.matrixWorld,1);
    let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
    // Include the square display board and the district's tallest roof clusters.
    // Centre the projected silhouette to fit a wide monitor or a portrait screen.
    for (const [radiusX,radiusZ,height] of [[90,90,-8],[90,90,-5],[73,68,15],[49,53,24]]) {
      for(const x of [-radiusX,radiusX]) for(const z of [-radiusZ,radiusZ]){
        const point=new T.Vector3(x,height-homeTarget.y,z), depth=point.dot(view);
        const px=point.dot(vx),py=point.dot(vy);
        minX=Math.min(minX,px-wtan*depth);maxX=Math.max(maxX,px+wtan*depth);
        minY=Math.min(minY,py-htan*depth);maxY=Math.max(maxY,py+htan*depth);
      }
    }
    const distance=1.055*Math.max((maxX-minX)/(2*wtan),(maxY-minY)/(2*htan));
    orbit.target.copy(homeTarget).addScaledVector(vx,(minX+maxX)/2).addScaledVector(vy,(minY+maxY)/2);
    camera.position.copy(orbit.target).addScaledVector(view,distance);orbit.update();
  }
  function aim(){
    camera.rotation.order='YXZ';camera.rotation.set(pitch,yaw,0,'YXZ');
  }
  function atFoot(){
    const p=mapPoint(player.foot);p.y=player.eyeZ/44;return p;
  }
  function startWalk(targetFoot,saved){
    if(saved)player.restore(saved);
    else if(!player.spawn(targetFoot) && !player.spawn(streetEntrance.position))throw new Error('No clear player spawn');
    orbit.enabled=false;mode='walk';onMode(mode);
    camera.position.copy(atFoot());camera.far=790;camera.fov=69;camera.updateProjectionMatrix();
    landing=null;
  }
  function enter(facing,targetFoot,smooth) {
    const from=camera.position.clone(),startQ=camera.quaternion.clone(),startFov=camera.fov;
    clearInput();startWalk(targetFoot);
    camera.lookAt(facing);const angles=new T.Euler().setFromQuaternion(camera.quaternion,'YXZ');
    yaw=angles.y;pitch=T.MathUtils.clamp(angles.x,-.85,.85);aim();
    if(smooth&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
      landing={from,to:camera.position.clone(),startQ,endQ:camera.quaternion.clone(),startFov,elapsed:0};
      camera.position.copy(from);camera.quaternion.copy(startQ);camera.fov=startFov;camera.updateProjectionMatrix();
    }
  }
  function finishLanding(){
    if(!landing)return;
    camera.position.copy(landing.to);camera.quaternion.copy(landing.endQ);
    camera.fov=69;camera.updateProjectionMatrix();landing=null;
  }
  function visit(id) {
    const shot=sourceCameras[id];
    if(shot) {
      const [x,y,z]=shot.origin;
      rememberWalk();
      landing=null;clearInput();orbit.enabled=false;mode='fly';onMode(mode);
      camera.position.copy(mapPoint({x,y,z}));
      const pitchSource=T.MathUtils.degToRad(shot.angles[0]), yawSource=T.MathUtils.degToRad(shot.angles[1]);
      yaw=yawSource-Math.PI/2; pitch=-pitchSource;aim();
      camera.far=790;camera.fov=options.shotFov??73.74;camera.updateProjectionMatrix();
      return true;
    }
    const loc=id===streetEntrance.id?streetEntrance:nav.landmarks.find(item=>item.id===id);
    if(!loc)return false;
    const pos=nav.locate(loc.position)||nav.nearest(loc.position);
    enter(mapPoint(loc.lookAt),pos,false);return true;
  }
  function activateAt(x,y) {
    const rect=canvas.getBoundingClientRect();
    point.set((x-rect.left)/rect.width*2-1,-(y-rect.top)/rect.height*2+1);
    ray.setFromCamera(point,camera);
    const hit=ray.intersectObject(root,true)[0];
    if(!hit)return;
    const nearest=nav.nearest(sourcePoint(hit.point));
    if(!nearest)return;
    const destination=mapPoint(nearest);
    const forward=camera.getWorldDirection(direction);forward.y=0;forward.normalize();
    // Keep the entering view pointed down the visible street when landing on a roof edge.
    const facing=destination.clone().addScaledVector(forward,6);facing.y=destination.y+eye-.08;
    enter(facing,nearest,true);
  }
  function changeMode(){
    if(mode==='overview')return;
    finishLanding();
    if(mode==='fly'){
      const position=sourcePoint(camera.position);
      startWalk(player.groundBelow(position)??nav.groundBelow(position)??nav.nearest({...position,z:position.z-eye*44}));
      return;
    }
    rememberWalk();player.clearInput();touchDuck=false;mode='fly';
    onMode(mode);
  }
  function resumeWalk(){
    if(mode==='fly')changeMode();
    if(mode==='overview'){
      if(lastWalk){
        clearInput();startWalk(null,lastWalk.player);yaw=lastWalk.yaw;pitch=lastWalk.pitch;aim();
      }else visit(streetEntrance.id);
    }
    finishLanding();
    canvas.focus({preventScroll:true});captureLook();
  }
  function move(fwd,side,vertical=0) {
    wake();
    finishLanding();
    camera.getWorldDirection(direction);
    if(mode!=='fly')direction.y=0;
    direction.normalize();right.crossVectors(direction,up).normalize();
    const delta=direction.multiplyScalar(fwd).addScaledVector(right,side);
    if(mode==='fly'){
      camera.position.add(delta);camera.position.y+=vertical;
      camera.position.clamp(flyMinimum,flyMaximum);
    }else{
      player.nudge(delta.x*44,-delta.z*44);
      camera.position.copy(atFoot());
    }
  }
  function turn(dx,dy){
    wake();
    finishLanding();yaw-=dx*.003;pitch=T.MathUtils.clamp(pitch-dy*.003,-1.49,1.49);aim();
  }
  async function captureLook(){
    if(mode==='overview'||doc.pointerLockElement===canvas||!canvas.requestPointerLock)return;
    try { await canvas.requestPointerLock(); }
    catch { /* Embedded browsers can deny capture. Drag-to-look stays available. */ }
  }
  doc.addEventListener('mousemove',event=>{
    if(doc.pointerLockElement===canvas&&mode!=='overview'&&(event.movementX||event.movementY))turn(event.movementX,event.movementY);
  });
  doc.addEventListener('pointerlockchange',()=>{
    const locked=doc.pointerLockElement===canvas;
    if(hadMouseLock&&!locked){clearInput();unlockedAt=performance.now();}
    hadMouseLock=locked;
    if(locked&&mode==='overview')doc.exitPointerLock();
  });
  canvas.addEventListener('pointerdown',()=>canvas.focus({preventScroll:true}),{capture:true});
  bindRoamGestures(canvas,{
    isRoaming:()=>mode!=='overview',reset:overview,activateAt,
    look:turn,captureLook,toggleFlight:changeMode,
    edgeTurn:value=>{edgeTurn=value;wake();},
    jump:()=>{if(mode==='walk'){finishLanding();player.jump();wake();}},
    crouch:down=>{touchDuck=down && mode==='walk';wake();},
    drive:(forward,side)=>{touchDrive.set(side,forward);wake();if(forward||side)finishLanding();},
    pan:(dx,dy)=>move(dy*.021,-dx*.021),dolly:n=>move(-T.MathUtils.clamp(n,-300,300)*.019,0)
  });
  window.addEventListener('keydown',e=>{
    const playerKey=/^(Space|Key[WASDC]|Control(Left|Right)|Shift(Left|Right)|Arrow(Left|Right|Up|Down))$/.test(e.code);
    if(e.metaKey||e.altKey||(e.ctrlKey && !(mode==='walk' && playerKey)))return;
    if(e.code==='Enter'||e.code==='NumpadEnter'){
      e.preventDefault();if(!e.repeat)resumeWalk();return;
    }
    if(e.code==='Escape'){
      if(e.repeat)return;
      if(doc.pointerLockElement===canvas){doc.exitPointerLock();return;}
      if(performance.now()-unlockedAt>150)overview();
      return;
    }
    if(e.code==='Digit0'){e.preventDefault();overview();return;}
    const number=Number(e.code.replace(/^Digit/,''));
    if(number>=1&&number<=9){if(!e.repeat)visit((options.source?['valve-a','valve-b','valve-mid','valve-long',...favorites.slice(4)]:favorites)[number-1]);return;}
    if(mode==='overview')return;
    if(e.code==='KeyF'&&!e.repeat){changeMode();return;}
    if(e.code==='Space' && mode==='walk'){
      e.preventDefault();finishLanding();if(!e.repeat)player.jump();wake();return;
    }
    if(playerKey||e.code==='KeyQ'||e.code==='KeyE'){
      e.preventDefault();finishLanding();keys.add(e.code);wake();
    }
  });
  window.addEventListener('keyup',e=>{if(keys.delete(e.code))wake();});
  window.addEventListener('blur',clearInput);
  doc.addEventListener('visibilitychange',()=>{if(doc.hidden)clearInput();});
  function tick(dt){
    if(mode==='overview'){orbit.update();return;}
    if(landing){
      landing.elapsed+=dt;const t=Math.min(1,landing.elapsed/.48),ease=t*t*(3-2*t);
      camera.position.lerpVectors(landing.from,landing.to,ease);
      camera.quaternion.slerpQuaternions(landing.startQ,landing.endQ,ease);
      camera.fov=T.MathUtils.lerp(landing.startFov,69,ease);camera.updateProjectionMatrix();
      if(t===1)landing=null;
      return Boolean(landing);
    }
    const n=k=>Number(keys.has(k));
    const dyaw=T.MathUtils.clamp(n('ArrowLeft')-n('ArrowRight')-edgeTurn,-1,1);
    const dpitch=n('ArrowUp')-n('ArrowDown');
    if(dyaw||dpitch){yaw+=dyaw*dt*1.55;pitch=T.MathUtils.clamp(pitch+dpitch*dt*1.15,-1.49,1.49);aim();}
    const fwd=T.MathUtils.clamp(n('KeyW')-n('KeyS')+touchDrive.y,-1,1);
    const side=T.MathUtils.clamp(n('KeyD')-n('KeyA')+touchDrive.x,-1,1),v=n('KeyE')-n('KeyQ');
    const shift=keys.has('ShiftLeft')||keys.has('ShiftRight');
    if(mode==='fly'){
      const speed=dt*9*(shift?2.25:1)/Math.max(1,Math.hypot(fwd,side,v));
      if(fwd||side||v)move(fwd*speed,side*speed,v*speed);
      return Boolean(fwd||side||v||dyaw||dpitch);
    }
    const sin=Math.sin(yaw),cos=Math.cos(yaw);
    player.tick(dt,{x:side*cos-fwd*sin,y:side*sin+fwd*cos,slow:shift,
      duck:touchDuck||keys.has('KeyC')||keys.has('ControlLeft')||keys.has('ControlRight')});
    camera.position.copy(atFoot());
    return Boolean(fwd||side||dyaw||dpitch||player.moving);
  }
  overview();
  const viewFromHash=()=>{const id=location.hash.slice(1)||options.firstView;if(!id||!visit(id))overview();};
  if(location.hash||options.firstView)viewFromHash();window.addEventListener('hashchange',viewFromHash);
  return {tick,overview,visit,get mode(){return mode;},get state(){
    const body=mode==='walk'?player.state:null;
    const area=body && nav.locate(body.foot);
    return {mode,foot:body && {...area,...body.foot},player:body,pose:camera.position.toArray()};
  }};
}
