import test from 'node:test';
import assert from 'node:assert/strict';
import {config,targetAt,spring,imageOffset,hudAlpha} from '../js/card-tilt.js';

test('Tilted Card reference parameters and pointer axes',()=>{
  assert.deepEqual(config,{rotateAmplitude:15,scaleOnHover:1,perspective:500,shadow:0.25,showTooltip:false,flipOnClick:false,parallax:2.5,smoothness:1,glare:0});
  const r={left:10,top:20,width:200,height:100};
  assert.deepEqual(targetAt(r,110,70),{rx:-0,ry:0});
  assert.deepEqual(targetAt(r,210,20),{rx:15,ry:15});
  assert.deepEqual(targetAt(r,-100,200),{rx:-15,ry:-15});
  const p=imageOffset(15,15);
  assert.ok(p.x<-15&&p.y>15);
});

test('Tilt springs converge and return to neutral',()=>{
  let v=0,s=0;
  for(let i=0;i<600;i++)[s,v]=spring(s,v,15,1/60);
  assert.equal(s,15);assert.equal(v,0);
  for(let i=0;i<600;i++)[s,v]=spring(s,v,0,1/60);
  assert.equal(s,0);assert.equal(v,0);
});

test('HUD extraction preserves bright green and rejects neutral background pixels',()=>{
  assert.equal(hudAlpha(10,255,40),255);
  assert.equal(hudAlpha(140,140,140),0);
  assert.equal(hudAlpha(120,130,125),0);
  assert.ok(hudAlpha(20,70,20)>0);
});
