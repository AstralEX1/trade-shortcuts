import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createBybit } from '../src/bybit.ts'

const testnet = 'https://api-testnet.bybit.com'
const ok = (result: unknown) => Response.json({ retCode: 0, result })

test('market data reaches Bybit without an API-key or signature', async () => {
  const seen: string[] = []
  const bybit = createBybit({ key: 'test-api-key', secret: 'test-api-secret', base: testnet,
    fetch: async (url, init) => {
      assert.equal(new URL(String(url)).origin, testnet)
      const headers = new Headers(init?.headers)
      assert.equal(headers.get('X-BAPI-API-KEY'), null)
      assert.equal(headers.get('X-BAPI-SIGN'), null)
      const path = new URL(String(url)).pathname
      seen.push(path)
      if (path === '/v5/market/tickers') return ok({ list: [{ lastPrice: '50000', markPrice: '50005', indexPrice: '50009' }] })
      return ok({ list: [['1000', '1', '2', '1', '2', '1']] })
    },
  })
  assert.equal((await bybit.ticker('BTCUSDT')).last, 50000)
  await bybit.kline('BTCUSDT', 'LAST', 60)
  assert.deepEqual(seen, ['/v5/market/tickers', '/v5/market/kline'])
})

test('Hybrid private positions reject a failed page and start a fresh complete cycle on retry', async () => {
  const cursors: string[] = []
  let failPage = true
  const row = { symbol: 'BTCUSDT', side: 'Buy', size: '0.004', positionIdx: 0, markPrice: '50000' }
  const bybit = createBybit({ key: 'test-api-key', secret: 'test-api-secret', base: testnet, completePrivateReads: true,
    fetch: async (url) => {
      const u = new URL(String(url))
      if (u.pathname === '/v5/account/info') return ok({ marginMode: 'REGULAR_MARGIN' })
      const cursor = u.searchParams.get('cursor') ?? ''
      cursors.push(cursor)
      if (!cursor) return ok({ list: [row], nextPageCursor: 'second-page' })
      if (failPage) return Response.json({ retCode: 10001, retMsg: 'invalid page' })
      return ok({ list: [{ ...row, symbol: 'ETHUSDT' }], nextPageCursor: '' })
    },
  })
  await assert.rejects(bybit.positions())
  failPage = false
  assert.deepEqual((await bybit.positions()).map(p => p.symbol), ['BTCUSDT', 'ETHUSDT'])
  assert.deepEqual(cursors, ['', 'second-page', '', 'second-page'])
})

test('Hybrid balance does not convert missing funds data into zero', async () => {
  const bybit = createBybit({ key: 'test-api-key', secret: 'test-api-secret', base: testnet,
    completePrivateReads: true, fetch: async () => ok({ list: [{ totalEquity: '100' }] }) })
  await assert.rejects(bybit.balance(), /incomplete/i)
})

test('owners share market reads but balances remain private and stale results expire', async () => {
  const { createHybridReads } = await import('../src/hybrid-reads.ts')
  const { FakeExchange } = await import('../src/fake-exchange.ts')
  let now = 100
  const reads = createHybridReads(() => now)
  const a = new FakeExchange()
  const b = new FakeExchange()
  a.equity = 123
  b.equity = 456
  let tickers = 0
  let down = false
  const marketRead = async () => {
    tickers++
    if (down) throw new Error('Unavailable')
    return { last: 10, mark: 10, index: 10 }
  }
  const market = reads.market({ ticker: marketRead, kline: a.kline.bind(a), instrument: a.instrument.bind(a), symbols: a.symbols.bind(a) })
  assert.deepEqual(await Promise.all([market.ticker('BTCUSDT'), market.ticker('BTCUSDT')]), [
    { last: 10, mark: 10, index: 10 }, { last: 10, mark: 10, index: 10 },
  ])
  assert.equal(tickers, 1)
  const accountA = reads.account('testnet:a', a)
  const accountB = reads.account('testnet:b', b)
  assert.equal((await accountA.balance()).equity, 123)
  assert.equal((await accountB.balance()).equity, 456)
  now += 2000
  down = true
  await assert.rejects(market.ticker('BTCUSDT'), /Unavailable/)
  down = false
  await market.ticker('BTCUSDT')
  assert.equal(tickers, 3)
})
