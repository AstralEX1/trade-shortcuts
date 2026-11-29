import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBybit } from '../src/bybit.ts'

const row = { symbol: 'ETHUSDT', side: 'Buy', size: '1', avgPrice: '100', markPrice: '120', unrealisedPnl: '20', stopLoss: '', takeProfit: '', liqPrice: '', positionIM: '10', leverage: '10', positionIdx: 0, updatedTime: '1800000000000' }
const adapter = (rows: unknown[]) => createBybit({
  base: 'https://api-testnet.bybit.com', key: '', secret: '', completePrivateReads: true,
  privateCall: async (_method,path) => {
    if (path === '/v5/position/list') return { category: 'linear', list: rows, nextPageCursor: '' }
    if (path === '/v5/account/info') return { marginMode: 'REGULAR_MARGIN' }
    throw new Error('Unexpected endpoint')
  },
})

test('full Personal engine rejects incomplete position snapshots instead of inventing zero PnL or prices', async () => {
  assert.equal((await adapter([row]).positions())[0].unrealisedPnl,20)
  for (const bad of [{...row,unrealisedPnl:''},{...row,markPrice:'NaN'},{...row,size:'invalid'},{...row,side:'invalid'},{...row,positionIdx:3},{...row,stopLoss:undefined}]) {
    await assert.rejects(adapter([bad]).positions(),/Incomplete Bybit position/)
  }
  assert.equal((await adapter([{...row,liquidationPrice:'',liqPrice:''}]).positions())[0].liqPrice,0)
})
test('full Personal engine does not acknowledge an order without a valid matching exchange receipt', async () => {
  const request={symbol:'ETHUSDT',side:'Buy' as const,qty:'1',positionIdx:0,reduceOnly:false,orderLinkId:'expected-ref'}
  for (const receipt of [{},{orderId:'order-1',orderLinkId:'different-ref'},{orderId:'',orderLinkId:'expected-ref'}]) {
    const ex=createBybit({base:'https://api-testnet.bybit.com',key:'',secret:'',privateCall:async()=>receipt})
    await assert.rejects(ex.placeOrder(request),/Unverified Bybit order acknowledgement/)
  }
  const ex=createBybit({base:'https://api-testnet.bybit.com',key:'',secret:'',privateCall:async()=>({orderId:'order-1',orderLinkId:'expected-ref'})})
  assert.deepEqual(await ex.placeOrder(request),{orderId:'order-1'})
})
