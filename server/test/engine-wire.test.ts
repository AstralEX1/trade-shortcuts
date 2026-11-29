import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encodeEngineRequest, engineWrites, sameEngineWrite, validEngineRequest } from '../../shared/engine-wire.ts'
import { createEngineBroker } from '../src/engine-broker.ts'
import type { Proposal, Terms } from '../src/types.ts'
const proposal = (terms: Terms, targetKey = 'pos:ETHUSDT:0:1') => ({ id:'p', status:'PENDING', expiresAt:100000, terms, targetKey, simulated:false } as Proposal)
const order = {type:'order',symbol:'ETHUSDT',positionIdx:0,side:'Buy',qty:'0.02',reduceOnly:false,orderLinkId:'ref',leverage:5,stopLoss:1000,takeProfit:2000} as const
test('legacy operations have typed payloads for all exchange writes and cannot target arbitrary endpoints',()=>{
  const terms: Terms[] = [order,{...order,side:'Sell',reduceOnly:true,stopLoss:undefined,takeProfit:undefined},{type:'setStop',symbol:'ETHUSDT',positionIdx:0,price:1200},{type:'setTakeProfit',symbol:'ETHUSDT',positionIdx:1,price:2000},{type:'addMargin',symbol:'ETHUSDT',positionIdx:2,usd:10},{type:'cancel',symbol:'ETHUSDT',orderId:'order-1'}]
  for(const t of terms) for(const r of engineWrites(proposal(t))) assert.ok(validEngineRequest(r))
  const open = engineWrites(proposal(order,'sym:ETHUSDT'))
  assert.equal(open.length,2)
  assert.equal(open[0].path,'/v5/position/set-leverage')
  const attached = JSON.parse(encodeEngineRequest(open[1]).payload)
  assert.equal(attached.stopLoss, '1000')
  assert.equal(attached.takeProfit, '2000')
  assert.equal(Object.hasOwn(attached, 'slippageToleranceType'), false)
  assert.equal(Object.hasOwn(attached, 'slippageTolerance'), false)
  const plain = engineWrites(proposal({...order,stopLoss:undefined,takeProfit:undefined},'sym:ETHUSDT'))[1]
  assert.match(encodeEngineRequest(plain).payload,/"slippageTolerance":"0.50"/)
  assert.equal(sameEngineWrite(open[1],{...open[1],params:{...open[1].params,qty:'0.2'}}),false)
  assert.equal(validEngineRequest({...open[1],path:'/v5/asset/transfer/inter-transfer'}),false)
  assert.equal(validEngineRequest({...open[1],params:{...open[1].params,qty:'0'}}),false)
  assert.equal(validEngineRequest({...open[1],params:{...open[1].params,unexpected:1}}),false)
  assert.equal(validEngineRequest({method:'GET',path:'/v5/order/realtime',params:{category:'linear',settleCoin:'USDT',limit:50}}),true)
})
test('broker never requests a write without an exact active grant, and never offers it twice',async()=>{
  let sends=0
  const b=createEngineBroker({clock:()=>100,active:()=>true,async dispatch(job,_,active){assert.ok(active());sends++;return job.request}})
  const p=proposal(order)
  const r=engineWrites(p)[0]
  await assert.rejects(b.request(r))
  const pending=b.confirm(p,async()=>{
    await assert.rejects(b.request({...r,params:{...r.params,qty:'0.2'}}))
    return b.request(r)
  })
  let job = b.take()[0]
  for(let i=0; !job && i<20; i++){ await new Promise<void>(resolve=>setImmediate(resolve)); job=b.take()[0] }
  assert.ok(job)
  assert.equal(job.proposalId,p.id)
  assert.deepEqual(b.take(),[])
  await b.reply(job.id,{})
  assert.deepEqual(await pending,r)
  assert.equal(sends,1)
  await assert.rejects(b.request(r))
  b.close()
})
