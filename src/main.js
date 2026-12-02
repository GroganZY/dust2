import * as T from 'three';
import { loadAuthentic } from './authentic.js';
import { createSourceView } from './source-view.js';
import { createStudio } from './studio.js';
import { createNavMesh } from './navmesh.js';
import { loadPlayer } from './player.js';
import { readResource } from './resource-pack.js';
import { createNavigation } from './navigation.js';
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
  const drawSource=createSourceView(renderer,scene,source);
  const nav=createNavMesh(navData);
  let dirty=true;
  const control=createNavigation(canvas,camera,source.map,nav,player,mode=>{
    const street=mode!=='overview';studio.setStreet(street);source.fog.setStreet(street);dirty=true;
  },{firstView:'a-ramp',source:true});
  function resize(){
    const w=canvas.clientWidth,h=canvas.clientHeight;
    renderer.setPixelRatio(Math.min(devicePixelRatio,1.6,Math.sqrt(3300000/(w*h))));
    renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();dirty=true;
  }
  resize();window.addEventListener('resize',()=>{resize();if(control.mode==='overview')control.overview();});
  renderer.shadowMap.needsUpdate=true;
  const prevPos=new T.Vector3(),prevQ=new T.Quaternion();
  let last=performance.now(),previousFov=-1,ready=false;
  function draw(now){
    requestAnimationFrame(draw);
    const dt=Math.min(.2,Math.max(0,(now-last)/1000));last=now;
    if(document.hidden)return;
    control.tick(dt);
    if(!dirty&&prevPos.distanceToSquared(camera.position)<1e-12&&prevQ.angleTo(camera.quaternion)<1e-6&&camera.fov===previousFov)return;
    drawSource(camera,control.mode!=='overview');
    prevPos.copy(camera.position);prevQ.copy(camera.quaternion);previousFov=camera.fov;dirty=false;
    if(!ready){ready=true;window.dispatchEvent(new Event('dust2-ready'));}
  }
  if(new URLSearchParams(location.search).has('inspect')){
    window.dustAtlas={scene,camera,renderer,control,nav,map:source.map,report:source.lmStats,
      adjustLight:source.post.setLightUnits,refresh:()=>{dirty=true;}};
  }
  document.addEventListener('visibilitychange',()=>{last=performance.now();dirty=true;});
  requestAnimationFrame(draw);
}
openMap().catch(error=>{
  console.error(error);
  const out=document.createElement('output');
  out.textContent='地图未能载入。请确认 index.html 与 data 文件夹在一起，并使用支持 WebGL 2 的浏览器重新打开。';
  document.body.append(out);
});
