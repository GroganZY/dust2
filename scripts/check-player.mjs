import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import R from '@dimforge/rapier3d-compat';
import { loadPlayer, createPlayer } from '../src/player.js';

const read = path => readFileSync(new URL('../'+path,import.meta.url),'utf8');
const manifest = JSON.parse(read('data/manifest.js').slice('window.dustResources = '.length).trim().slice(0,-1));
const packed = Buffer.concat(manifest.playerCollision.parts.map(part => Buffer.from(read(part.file).slice(18,-4),'base64')));
const player = await loadPlayer(packed);
const idle = {x:0,y:0};
function advance(p,ticks,input=idle) {
  for(let i=0;i<ticks;i++)p.tick(1/128,input);
}
function spawn(p,x,y,z) {
  assert.ok(p.spawn({x,y,z}), 'Player needs an unobstructed spawn');
}
for(const {id,position} of JSON.parse(read('assets/nav-data.json')).landmarks) {
  assert.ok(player.spawn(position),id);
  assert.ok(Math.abs(player.foot.z-position.z)<18,id+' floor level');
}
spawn(player,1450,2050,-6);
const ground=player.foot.z;
player.jump();
let apex=ground;
for(let i=0;i<120;i++){
  advance(player,1);
  apex=Math.max(apex,player.foot.z);
  if(i===32)player.jump(); // A second press in mid-air must not grant another impulse.
}
assert.ok(Math.abs(apex-ground-56.63)<.15);
assert.ok(player.state.grounded && Math.abs(player.foot.z-ground)<1.1);

spawn(player,375,1595,7);
advance(player,180,{x:0,y:1});
assert.ok(player.foot.z>80 && player.foot.y>1720,'Climb the real short stairs');
spawn(player,640,360,4);
advance(player,150,{x:1,y:0});
assert.ok(player.foot.x>720 && Math.abs(player.foot.z)<5,'Walk inside Long Doors');
assert.ok(player.groundBelow({x:382,y:2069,z:0}).z < -100);
assert.ok(player.groundBelow({x:382,y:2069,z:210}).z > 90);

function approachCrate(jump,crouch) {
  spawn(player,1158,2460,96);
  for(let i=0;i<165;i++){
    if(jump && i===24)player.jump();
    advance(player,1,{x:-1,y:0,duck:crouch && i>=30});
  }
  return player.state;
}
assert.ok(approachCrate(false,false).foot.x>1085,'Crate stops a running hull');
assert.ok(approachCrate(true,false).foot.z<101,'Standing jump does not clear the tall crate');
const onCrate=approachCrate(true,true);
assert.ok(onCrate.grounded && onCrate.foot.z>169 && onCrate.foot.x<1080,'Crouch-jump lands on the real A-site crate');
advance(player,256,{x:0,y:1});
assert.ok(player.state.grounded && player.foot.z<120,'Walk off the crate and fall to the street');

// Isolated dimensions make overhead clearance and framerate regressions reproducible.
const world=new R.World({x:0,y:0,z:0});
const m=.0254;
function box(x,y,z,w,d,h) {
  world.createCollider(R.ColliderDesc.cuboid(w*m/2,d*m/2,h*m/2).setTranslation(x*m,y*m,z*m));
}
box(0,0,-5,1200,1600,10);
box(100,0,72,30,400,144);
box(-140,0,70,140,150,20);
const test=createPlayer(world);
spawn(test,0,0,1);
advance(test,200,{x:1,y:0});
assert.ok(Math.abs(test.foot.x-69)<.5,'Wall stops the body 16 units from its surface');
advance(test,100,{x:1,y:1});
assert.ok(test.foot.y>60 && test.foot.x<69.5,'Slide along a wall');
spawn(test,-30,0,1);
advance(test,145,{x:-1,y:0,duck:true});
advance(test,70);
assert.ok(test.foot.x < -75 && test.state.height===54,'Low ceiling prevents standing up');
const under=test.foot.z;
test.jump();
let highest=under;
for(let i=0;i<120;i++){advance(test,1,{...idle,duck:true});highest=Math.max(highest,test.foot.z);}
assert.ok(highest-under<6.5 && highest-under>4 && test.state.grounded,'Stop at the ceiling and land');
advance(test,230,{x:1,y:0,duck:true});advance(test,35);
assert.equal(test.state.height,72);
function motionAt(fps) {
  spawn(test,0,-440,1);
  const input={x:0,y:1};
  for(let i=0;i<fps/2;i++)test.tick(1/fps,input);
  test.jump();
  for(let i=0;i<fps;i++)test.tick(1/fps,input);
  return test.state;
}
assert.deepEqual(motionAt(30),motionAt(144));
console.log('Verified 15 map spawns, short stairs, Long Doors, stacked floors, A-site crouch-jump, ledge fall, wall slide, headroom, gravity and fixed-step movement.');
