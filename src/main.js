import * as T from 'three';
import { loadAuthentic } from './authentic.js';
import { createSourceView } from './source-view.js';
import { createStudio } from './studio.js';
import { createNavMesh } from './navmesh.js';
import { loadPlayer } from './player.js';
import { readResource } from './resource-pack.js';
import { createNavigation } from './navigation.js';
import { createPlayerView } from './player-view.js';
import { createPlayerHud } from './player-hud.js';
import navData from '../assets/nav-data.json';

async function openMap(){
  const canvas=document.querySelector('canvas');
  const renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:true,powerPreference:'high-performance'});
  renderer.outputColorSpace=T.SRGBColorSpace;renderer.setClearColor(0x000000,0);
  renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;renderer.shadowMap.autoUpdate=false;
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(31,innerWidth/innerHeight,.055,790);
  const [source,player]=await Promise.all([loadAuthentic(renderer),readResource('playerCollision').then(loadPlayer)]);
  scene.add(source.map);source.map.updateMatrixWorld(true);
  const studio=createStudio(scene,renderer,source.info);
  const nav=createNavMesh(navData);
  const equipped=Boolean(window.dustResources.playerView && window.dustPlayerArt);
  const [viewmodel,hud]=equipped ? await Promise.all([
    createPlayerView(source),createPlayerHud(window.dustPlayerArt,nav)
  ]) : [];
  const forward=new T.Vector3();
  const drawSource=createSourceView(renderer,scene,source);
  let dirty=true,scheduled=false,last=performance.now(),settleUntil=last;
  function schedule(){
    if(scheduled || document.hidden)return;
    scheduled=true;
    requestAnimationFrame(draw);
  }
  function wake(){
    const now=performance.now();
    if(!scheduled)last=now;
    // Allow damping and fixed-step input transitions to settle before sleeping.
    settleUntil=now+500;
    schedule();
  }
  function refresh(){dirty=true;wake();}
  const control=createNavigation(canvas,camera,source.map,nav,player,mode=>{
    hud?.show(mode==='walk');
    const street=mode!=='overview';studio.setStreet(street);source.fog.setStreet(street);refresh();
  },{firstView:'a-ramp',source:true,wake});
  window.addEventListener('keydown',event=>{
    if(control.mode==='walk' && event.code==='KeyH' && !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey){
      hud?.toggle();refresh();
    }
  });
  function resize(){
    const w=canvas.clientWidth,h=canvas.clientHeight;
    renderer.setPixelRatio(Math.min(devicePixelRatio,1.6,Math.sqrt(3300000/(w*h))));
    renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();refresh();
  }
  resize();window.addEventListener('resize',()=>{resize();if(control.mode==='overview')control.overview();});
  renderer.shadowMap.needsUpdate=true;
  const prevPos=new T.Vector3(),prevQ=new T.Quaternion();
  let previousFov=-1,ready=false;
  function draw(now){
    const dt=Math.min(.2,Math.max(0,(now-last)/1000));last=now;
    if(document.hidden){scheduled=false;return;}
    const moving=control.tick(dt);
    scheduled=false;
    const changed=dirty || prevPos.distanceToSquared(camera.position)>=1e-12 ||
      prevQ.angleTo(camera.quaternion)>=1e-6 || camera.fov!==previousFov;
    if(changed)settleUntil=now+500;
    if(moving || now<settleUntil)schedule();
    if(!changed)return;
    const walking=control.mode==='walk';
    drawSource(camera,control.mode!=='overview',walking ? viewmodel : null,player.foot);
    if(walking)hud?.update(camera,player.foot,forward);
    prevPos.copy(camera.position);prevQ.copy(camera.quaternion);previousFov=camera.fov;dirty=false;
    if(!ready){ready=true;window.dispatchEvent(new Event('dust2-ready'));}
  }
  if(new URLSearchParams(location.search).has('inspect')){
    window.dustAtlas={scene,camera,renderer,control,nav,map:source.map,report:source.lmStats,
      adjustLight:source.post.setLightUnits,refresh};
  }
  document.addEventListener('visibilitychange',()=>{last=performance.now();refresh();});
  wake();
}
openMap().catch(error=>{
  console.error(error);
  const out=document.createElement('output');
  out.textContent='地图未能载入。请确认 index.html 与 data 文件夹在一起，并使用支持 WebGL 2 的浏览器重新打开。';
  document.body.append(out);
});
