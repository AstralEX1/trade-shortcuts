export const config = Object.freeze({rotateAmplitude:15,scaleOnHover:1,perspective:500,shadow:0.25,showTooltip:false,flipOnClick:false,parallax:2.5,smoothness:1,glare:0});
const clamp=(n,min,max)=>Math.min(max,Math.max(min,n));

export function targetAt(rect,x,y){
  if(!rect.width||!rect.height)return {rx:0,ry:0};
  const nx=clamp((x-rect.left-rect.width/2)/(rect.width/2),-1,1);
  const ny=clamp((y-rect.top-rect.height/2)/(rect.height/2),-1,1);
  return {rx:-ny*config.rotateAmplitude,ry:nx*config.rotateAmplitude};
}

export function spring(value,velocity,target,dt){
  const omega=20*Math.pow(0.2,config.smoothness);
  const damping=1-0.3*config.smoothness;
  const steps=Math.max(1,Math.ceil(dt*240));
  const h=dt/steps;
  for(let i=0;i<steps;i++){
    velocity+=(omega*omega*(target-value)-2*damping*omega*velocity)*h;
    value+=velocity*h;
  }
  if(Math.abs(target-value)<0.001&&Math.abs(velocity)<0.01)return [target,0];
  return [value,velocity];
}

export function imageOffset(rx,ry){
  return {x:-24*config.parallax*Math.sin(ry*Math.PI/180),y:24*config.parallax*Math.sin(rx*Math.PI/180)};
}

export function hudAlpha(r,g,b){
  const excess=g-Math.max(r,b);
  return Math.max(0,Math.min(255,Math.round((excess-20)*3)));
}

function prepareLayers(card){
  const face=card.querySelector('.tilt-face');
  const original=face.querySelector('.tilt-original');
  const hud=face.querySelector('.tilt-hud');
  const reveal=()=>{if(hud.naturalWidth&&hud.naturalHeight)face.setAttribute('data-layered','')};
  if(hud.dataset.hudFrom){
    const extract=()=>{
      if(!original.naturalWidth||!original.naturalHeight)return;
      try{
        const canvas=document.createElement('canvas');
        canvas.width=original.naturalWidth;canvas.height=original.naturalHeight;
        const ctx=canvas.getContext('2d',{willReadFrequently:true});
        if(!ctx)return;
        ctx.drawImage(original,0,0);
        const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
        const a=pixels.data;
        let visible=0;
        for(let i=0;i<a.length;i+=4){
          const alpha=hudAlpha(a[i],a[i+1],a[i+2]);
          if(alpha>64)visible++;
          a[i+3]=alpha;
        }
        if(visible<canvas.width*canvas.height*0.001||visible>canvas.width*canvas.height*0.35)return;
        ctx.putImageData(pixels,0,0);
        hud.src=canvas.toDataURL('image/png');
      }catch{}
    };
    if(original.complete)extract();
    else original.addEventListener('load',extract,{once:true});
  }
  if(hud.complete)reveal();
  hud.addEventListener('load',reveal);
  return {face,original,hud,bg:face.querySelector('.tilt-bg')};
}

function mount(card){
  const body=card.querySelector('.tilt-body');
  const {face,original,hud,bg}=prepareLayers(card);
  const reduce=matchMedia('(prefers-reduced-motion: reduce)');
  let target={rx:0,ry:0},rx=0,ry=0,vx=0,vy=0,raf=0,last=0,active=false;
  function draw(){
    const p=imageOffset(rx,ry);
    body.style.transform='rotateX('+rx.toFixed(3)+'deg) rotateY('+ry.toFixed(3)+'deg) scale('+config.scaleOnHover+')';
    if(face.hasAttribute('data-layered')){
      bg.style.transform='translate3d('+p.x.toFixed(2)+'px,'+p.y.toFixed(2)+'px,0)';
      hud.style.transform='translate3d('+(-p.x*0.75).toFixed(2)+'px,'+(-p.y*0.75).toFixed(2)+'px,0)';
    }else{
      original.style.transform='';
    }
    body.style.boxShadow=(-Math.sin(ry*Math.PI/180)*22).toFixed(2)+'px '+(12+(active?16:0)+Math.sin(rx*Math.PI/180)*18).toFixed(2)+'px 38px rgba(26,22,18,'+(config.shadow*(active?1:0.6))+')';
  }
  function reset(){
    cancelAnimationFrame(raf);raf=0;target={rx:0,ry:0};rx=ry=vx=vy=0;active=false;
    card.classList.remove('is-tilting');body.style.transform='';original.style.transform='';hud.style.transform='';bg.style.transform='';body.style.boxShadow='';
  }
  function tick(now){
    raf=0;
    const dt=clamp((now-last)/1000,0,0.05);last=now;
    [rx,vx]=spring(rx,vx,target.rx,dt);
    [ry,vy]=spring(ry,vy,target.ry,dt);
    draw();
    if(rx!==target.rx||ry!==target.ry||vx!==0||vy!==0)raf=requestAnimationFrame(tick);
    else if(!active)reset();
  }
  function wake(){if(!raf){last=performance.now();raf=requestAnimationFrame(tick)}}
  function move(e){
    if(reduce.matches||e.pointerType==='touch')return;
    target=targetAt(card.getBoundingClientRect(),e.clientX,e.clientY);active=true;
    card.classList.add('is-tilting');wake();
  }
  function leave(){active=false;target={rx:0,ry:0};wake()}
  card.addEventListener('pointerenter',move);
  card.addEventListener('pointermove',move);
  card.addEventListener('pointerleave',leave);
  card.addEventListener('pointercancel',reset);
  window.addEventListener('blur',reset);
  reduce.addEventListener?.('change',reset);
}

if(typeof document!=='undefined')document.querySelectorAll('.cards .tilt-card').forEach(mount);
