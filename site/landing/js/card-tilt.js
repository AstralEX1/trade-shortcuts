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

function mount(card){
  const body=card.querySelector('.tilt-body');
  const image=card.querySelector('.tilt-face img');
  const reduce=matchMedia('(prefers-reduced-motion: reduce)');
  let target={rx:0,ry:0},rx=0,ry=0,vx=0,vy=0,raf=0,last=0,active=false;
  function draw(){
    const p=imageOffset(rx,ry);
    const w=body.clientWidth||1,h=body.clientHeight||1;
    const scale=1+Math.max(2*Math.abs(p.x)/w,2*Math.abs(p.y)/h);
    body.style.transform='rotateX('+rx.toFixed(3)+'deg) rotateY('+ry.toFixed(3)+'deg) scale('+config.scaleOnHover+')';
    image.style.transform='translate3d('+p.x.toFixed(2)+'px,'+p.y.toFixed(2)+'px,0) scale('+scale.toFixed(4)+')';
    body.style.boxShadow=(-Math.sin(ry*Math.PI/180)*22).toFixed(2)+'px '+(12+(active?16:0)+Math.sin(rx*Math.PI/180)*18).toFixed(2)+'px 38px rgba(26,22,18,'+(config.shadow*(active?1:0.6))+')';
  }
  function reset(){
    cancelAnimationFrame(raf);raf=0;target={rx:0,ry:0};rx=ry=vx=vy=0;active=false;
    card.classList.remove('is-tilting');body.style.transform='';image.style.transform='';body.style.boxShadow='';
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
