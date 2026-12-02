export async function createPlayerHud(art,nav){
  const root=document.createElement('div');
  root.className='player-hud';root.hidden=true;
  root.innerHTML=`
    <div class="radar-group"><div class="radar-face"><canvas class="radar-map"></canvas><i class="radar-player"></i></div>
      <div class="place"></div><div class="money">$800</div></div>
    <div class="match-strip" aria-label="自由练习"><img data-art="ct" alt=""><b>0</b><span aria-label="无时间限制">∞</span><b>0</b><img data-art="t" alt=""></div>
    <div class="crosshair" aria-hidden="true"></div>
    <div class="vitals"><img data-art="health" alt="生命"><strong>100</strong><img data-art="armor" alt="护甲"><small>100</small></div>
    <div class="team-mark"><img data-art="t" alt="T"></div>
    <div class="ammo"><strong>30</strong><i>/</i><small>90</small></div>
    <div class="equipped"><img data-art="rifle" alt=""><span>AK-47</span></div>`;
  for(const img of root.querySelectorAll('[data-art]'))img.src=art[img.dataset.art];
  document.body.append(root);
  const radar=root.querySelector('.radar-map'),place=root.querySelector('.place');
  const ctx=radar.getContext('2d'),map=new Image();
  map.src=art.radar;await map.decode();
  const names=new Map(nav.regions.map(r=>[r.id,r.name]));
  const {pos_x,pos_y,scale}=art.overview;
  let enabled=true,walking=false;
  return {
    show(active){walking=active;root.hidden=!(walking && enabled);},
    toggle(){enabled=!enabled;root.hidden=!(walking && enabled);},
    update(camera,foot,forward){
      if(root.hidden)return;
      const size=Math.max(1,Math.round(radar.clientWidth*Math.min(devicePixelRatio,2)));
      if(radar.width!==size || radar.height!==size){radar.width=size;radar.height=size;}
      const ratio=size/610;
      camera.getWorldDirection(forward);
      const heading=Math.atan2(forward.x,-forward.z);
      ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,size,size);
      ctx.translate(size/2,size/2);ctx.scale(ratio,ratio);ctx.rotate(-heading);
      ctx.translate(-(foot.x-pos_x)/scale,-(pos_y-foot.y)/scale);
      ctx.drawImage(map,0,0,1024,1024);
      const region=nav.locate(foot)?.region;
      const label=names.get(region) || place.textContent || 'Dust II';
      if(label!==place.textContent)place.textContent=label;
    }
  };
}
