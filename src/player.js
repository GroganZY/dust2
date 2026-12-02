// Movement is expressed in Source units, with Z up. Rapier performs hull sweeps in metres.
import R from '@dimforge/rapier3d-compat';
import { gunzipSync } from 'three/addons/libs/fflate.module.js';

const M = .0254;
const WIDTH = 32, STAND = 72, DUCK = 54;
const TICK = 1/128, GRAVITY = 800, JUMP = 301;
const ROTATION = {x:0,y:0,z:0,w:1};
const DOWN = {x:0,y:0,z:-1};
const skin = .12*M;
const init = R.init();

function center(foot, height) {
  return {x:foot.x*M,y:foot.y*M,z:(foot.z+height/2)*M};
}

export async function loadPlayer(bytes) {
  await init;
  const data = gunzipSync(bytes);
  const header = new DataView(data.buffer,data.byteOffset,data.byteLength);
  const vertices = header.getUint32(4,true), faces = header.getUint32(8,true);
  if (header.getUint32(0,false)!==0x44504331 || data.byteLength!==12+(vertices+faces)*12) {
    throw new Error('Invalid Dust II collision mesh');
  }
  const positions = new Float32Array(data.buffer,data.byteOffset+12,vertices*3);
  for (let i=0;i<positions.length;i++) positions[i]*=M;
  const indices = new Uint32Array(data.buffer,data.byteOffset+12+vertices*12,faces*3);
  const world = new R.World({x:0,y:0,z:0});
  world.createCollider(R.ColliderDesc.trimesh(positions,indices,R.TriMeshFlags.FIX_INTERNAL_EDGES));
  return createPlayer(world);
}

export function createPlayer(world) {
  const controller = world.createCharacterController(skin);
  controller.setUp({x:0,y:0,z:1});
  controller.setMaxSlopeClimbAngle(Math.PI/4);
  controller.setMinSlopeSlideAngle(Math.PI/4);
  const shape = h => new R.Cuboid((WIDTH/2)*M,(WIDTH/2)*M,h/2*M);
  const shapes = new Map([[STAND,shape(STAND)],[DUCK,shape(DUCK)]]);
  const sole = new R.Cuboid((WIDTH/2-.25)*M,(WIDTH/2-.25)*M,M);
  const body = world.createCollider(new R.ColliderDesc(shapes.get(STAND)).setSensor(true));
  world.timestep=TICK;
  world.step();
  let foot={x:0,y:0,z:0},height=STAND,eyeZ=64,grounded=false;
  let vx=0,vy=0,vz=0,remaining=0,jumpQueued=false;
  let spawnPoint=null;

  function fits(p,h) {
    return !world.intersectionWithShape(center(p,h),ROTATION,shapes.get(h),
      R.QueryFilterFlags.EXCLUDE_SENSORS);
  }
  function supported() {
    const origin={x:foot.x*M,y:foot.y*M,z:(foot.z+1.5)*M};
    const hit=world.castShape(origin,ROTATION,DOWN,sole,0,1.25*M,false,R.QueryFilterFlags.EXCLUDE_SENSORS);
    return hit !== null && hit.normal1.z >= .65;
  }
  function place(p,h) {
    foot={...p};
    if(h!==height){height=h;body.setShape(shapes.get(h));}
    body.setTranslation(center(foot,height));
  }
  function spawn(target) {
    // NAV places feet near the floor. Use a hull sweep so a sloped floor also
    // supports the outside edges of the body. Search locally at tight doorways.
    for(const radius of [0,12,24,40]){
      const count=radius?8:1;
      for(let i=0;i<count;i++){
        const x=target.x+radius*Math.cos(i*2*Math.PI/count);
        const y=target.y+radius*Math.sin(i*2*Math.PI/count);
        for(const h of [STAND,DUCK]){
          for(const lift of [8,20,1]){
            const p={x,y,z:target.z+lift};
            if(!fits(p,h))continue;
            const hit=world.castShape(center(p,h),ROTATION,DOWN,shapes.get(h),skin,
              (lift+52)*M,false,R.QueryFilterFlags.EXCLUDE_SENSORS);
            if(!hit || hit.normal1.z<.65)continue;
            p.z-=hit.time_of_impact/M;
            place(p,h);spawnPoint={...p};vx=vy=vz=remaining=0;jumpQueued=false;grounded=true;
            eyeZ=p.z+(h===STAND?64:46);
            return true;
          }
        }
      }
    }
    return false;
  }
  function posture(duck) {
    const next=duck?DUCK:STAND;
    if(height===next)return;
    // In air, tucking raises the feet and keeps the head at the same height.
    // Against a crate, stand from the supporting surface if extending down is blocked.
    const at={...foot};
    if(!grounded)at.z+=height-next;
    if(fits(at,next))place(at,next);
    else if(!grounded && fits(foot,next))place(foot,next);
  }
  function step(input) {
    const jumping=jumpQueued && grounded;
    jumpQueued=false;
    if(jumping){vz=JUMP;grounded=false;}
    posture(input.duck);
    const speed=height===DUCK?85:input.slow?130:250;
    const magnitude=Math.hypot(input.x,input.y);
    const wishSpeed=Math.min(magnitude,1)*speed;
    if(grounded){
      const speedNow=Math.hypot(vx,vy);
      if(speedNow>0){
        const friction=Math.max(speedNow,80)*5.2*TICK;
        const keep=Math.max(0,1-friction/speedNow);
        vx*=keep;vy*=keep;
      }
    }
    if(magnitude>0){
      const dx=input.x/magnitude,dy=input.y/magnitude;
      const cap=grounded?wishSpeed:Math.min(wishSpeed,30);
      const acceleration=grounded ? 5.5*Math.max(speed,130) : 12*wishSpeed;
      const gain=Math.max(0,Math.min(cap-vx*dx-vy*dy,acceleration*TICK));
      vx+=gain*dx;vy+=gain*dy;
    }
    const targetEye=height===STAND?64:46;
    if(!grounded || vx!==0 || vy!==0){
      const wasGrounded=grounded;
      if(grounded){
        controller.enableAutostep(18*M,4*M,false);
        controller.enableSnapToGround(3*M);
      }else{controller.disableAutostep();controller.disableSnapToGround();}
      const dz=grounded?-1:(vz-.5*GRAVITY*TICK)*TICK;
      controller.computeColliderMovement(body,{x:vx*TICK*M,y:vy*TICK*M,z:dz*M},R.QueryFilterFlags.EXCLUDE_SENSORS);
      const delta=controller.computedMovement();
      foot.x+=delta.x/M;foot.y+=delta.y/M;foot.z+=delta.z/M;
      body.setTranslation(center(foot,height));
      // A wall seam at the apex must not grant a second jump or an autostep.
      grounded=dz<=0 && supported();
      vz=grounded?0:vz-GRAVITY*TICK;
      for(let i=0;i<controller.numComputedCollisions();i++){
        const n=controller.computedCollision(i).normal1;
        if(n.z<-.6 && vz>0)vz=0;
        if(Math.abs(n.z)<.65){
          const into=vx*n.x+vy*n.y;
          if(into<0){vx-=into*n.x;vy-=into*n.y;}
        }
      }
      // Follow ballistics without camera lag; ease discrete stairs on the ground.
      if(!wasGrounded || !grounded)eyeZ+=delta.z/M;
    }
    eyeZ+=(foot.z+targetEye-eyeZ)*(-Math.expm1(-20*TICK));
    if(Math.abs(foot.z+targetEye-eyeZ)<.001)eyeZ=foot.z+targetEye;
    if(foot.z < -1800 && spawnPoint)spawn(spawnPoint);
  }
  function tick(dt,input) {
    remaining+=dt;
    while(remaining+1e-10>=TICK){
      remaining-=TICK;step(input);
    }
  }
  function nudge(dx,dy) {
    // A wheel or touch pan is still a body movement, swept through the same walls.
    controller.computeColliderMovement(body,{x:dx*M,y:dy*M,z:0},R.QueryFilterFlags.EXCLUDE_SENSORS);
    const delta=controller.computedMovement();
    foot.x+=delta.x/M;foot.y+=delta.y/M;foot.z+=delta.z/M;
    body.setTranslation(center(foot,height));
    if(grounded){grounded=false;vz=0;}
  }
  function restore(s) {
    place(s.foot,s.height);eyeZ=s.eyeZ;grounded=s.grounded;
    vx=s.vx;vy=s.vy;vz=s.vz;remaining=0;jumpQueued=false;
  }
  function groundBelow(p) {
    const ray=new R.Ray(center(p,0),DOWN);
    const hit=world.castRayAndGetNormal(ray,220,true,R.QueryFilterFlags.EXCLUDE_SENSORS);
    return hit && hit.normal.z>=.65 ? {x:p.x,y:p.y,z:p.z-hit.timeOfImpact/M} : null;
  }
  return {
    spawn,tick,nudge,restore,groundBelow,
    jump(){if(grounded)jumpQueued=true;},
    clearInput(){jumpQueued=false;vx=vy=0;},
    get moving(){return !grounded || vx!==0 || vy!==0 || jumpQueued || eyeZ!==foot.z+(height===STAND?64:46);},
    get foot(){return foot;},get eyeZ(){return eyeZ;},
    get state(){return {foot:{...foot},height,eyeZ,grounded,vx,vy,vz};},
  };
}
