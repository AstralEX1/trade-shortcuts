import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHybridReads } from '../src/hybrid-reads.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

test('market ticker reads coalesce across owners and refresh after two seconds', async () => {
  let now = 1_000
  const reads = createHybridReads(() => now)
  const firstResult = deferred<{ last: number; mark: number; index: number }>()
  let firstCalls = 0
  let secondCalls = 0
  const firstReader = {
    ticker: async () => { firstCalls++; return firstResult.promise },
  }
  const secondReader = {
    ticker: async () => { secondCalls++; return { last: 2, mark: 2, index: 2 } },
  }
  const firstOwner = reads.market(firstReader as never)
  const secondOwner = reads.market(secondReader as never)

  const a = firstOwner.ticker('BTCUSDT')
  const b = secondOwner.ticker('BTCUSDT')
  await Promise.resolve()
  assert.equal(firstCalls, 1)
  assert.equal(secondCalls, 0)
  firstResult.resolve({ last: 1, mark: 1, index: 1 })
  const [aValue, bValue] = await Promise.all([a, b])
  assert.deepEqual(aValue, { last: 1, mark: 1, index: 1 })
  assert.deepEqual(bValue, { last: 1, mark: 1, index: 1 })
  assert.notStrictEqual(aValue, bValue)
  aValue.last = 99
  assert.equal(bValue.last, 1)

  assert.deepEqual(await secondOwner.ticker('BTCUSDT'), { last: 1, mark: 1, index: 1 })
  now += 1_999
  assert.deepEqual(await firstOwner.ticker('BTCUSDT'), { last: 1, mark: 1, index: 1 })
  assert.equal(secondCalls, 0)

  now += 1
  assert.deepEqual(await secondOwner.ticker('BTCUSDT'), { last: 2, mark: 2, index: 2 })
  assert.equal(firstCalls, 1)
  assert.equal(secondCalls, 1)
})

test('account reads share by exchange account, isolate other accounts, and use the specified freshness windows', async () => {
  let now = 10_000
  const reads = createHybridReads(() => now)
  const firstCounts = { positions: 0, openOrders: 0, balance: 0 }
  const secondCounts = { positions: 0, openOrders: 0, balance: 0 }
  const firstReader = {
    positions: async () => { firstCounts.positions++; return [{ symbol: 'BTCUSDT', size: 1 }] },
    openOrders: async () => { firstCounts.openOrders++; return [{ orderId: 'first' }] },
    balance: async () => { firstCounts.balance++; return { equity: 100, available: 90 } },
  }
  const secondReader = {
    positions: async () => { secondCounts.positions++; return [{ symbol: 'BTCUSDT', size: 2 }] },
    openOrders: async () => { secondCounts.openOrders++; return [{ orderId: 'second' }] },
    balance: async () => { secondCounts.balance++; return { equity: 200, available: 180 } },
  }
  const accountA = reads.account('testnet:account-a', firstReader as never)
  const sameAccountOtherOwner = reads.account('testnet:account-a', secondReader as never)
  const accountB = reads.account('testnet:account-b', secondReader as never)

  assert.deepEqual(await accountA.positions(), [{ symbol: 'BTCUSDT', size: 1 }])
  assert.deepEqual(await sameAccountOtherOwner.positions(), [{ symbol: 'BTCUSDT', size: 1 }])
  assert.deepEqual(await accountB.positions(), [{ symbol: 'BTCUSDT', size: 2 }])
  assert.deepEqual(firstCounts.positions, 1)
  assert.deepEqual(secondCounts.positions, 1)

  assert.deepEqual(await accountA.openOrders(), [{ orderId: 'first' }])
  now += 1_999
  assert.deepEqual(await sameAccountOtherOwner.openOrders(), [{ orderId: 'first' }])
  assert.equal(firstCounts.openOrders, 1)
  now += 1
  assert.deepEqual(await sameAccountOtherOwner.openOrders(), [{ orderId: 'second' }])
  assert.equal(secondCounts.openOrders, 1)

  assert.deepEqual(await accountA.balance(), { equity: 100, available: 90 })
  now += 9_999
  assert.deepEqual(await sameAccountOtherOwner.balance(), { equity: 100, available: 90 })
  assert.equal(firstCounts.balance, 1)
  now += 1
  assert.deepEqual(await sameAccountOtherOwner.balance(), { equity: 200, available: 180 })
  assert.equal(secondCounts.balance, 1)
})

test('kline candle reads stay cached for sixty seconds', async () => {
  let now = 20_000
  const reads = createHybridReads(() => now)
  let calls = 0
  const reader = {
    kline: async () => { calls++; return [{ start: calls, close: calls * 10 }] },
  }
  const market = reads.market(reader as never)

  assert.deepEqual(await market.kline('BTCUSDT', 'LAST', 60), [{ start: 1, close: 10 }])
  now += 59_999
  assert.deepEqual(await market.kline('BTCUSDT', 'LAST', 60), [{ start: 1, close: 10 }])
  now += 1
  assert.deepEqual(await market.kline('BTCUSDT', 'LAST', 60), [{ start: 2, close: 20 }])
  assert.equal(calls, 2)
})

test('fill reads keep different since values separate', async () => {
  const reads = createHybridReads(() => 40_000)
  const requestedSince: number[] = []
  const reader = {
    fillsSince: async (since: number) => {
      requestedSince.push(since)
      return [{ id: `fill-${since}`, time: since }]
    },
  }
  const account = reads.account('testnet:account-a', reader as never)

  const [early, late] = await Promise.all([account.fillsSince(100), account.fillsSince(200)])
  assert.deepEqual(early, [{ id: 'fill-100', time: 100 }])
  assert.deepEqual(late, [{ id: 'fill-200', time: 200 }])
  assert.deepEqual(requestedSince, [100, 200])
})

test('an expired ticker failure is coalesced but never serves stale data or poisons the next retry', async () => {
  let now = 30_000
  const reads = createHybridReads(() => now)
  const failedFetch = deferred<{ last: number; mark: number; index: number }>()
  let firstCalls = 0
  let secondCalls = 0
  const firstReader = {
    ticker: async () => {
      firstCalls++
      if (firstCalls === 1) return { last: 1, mark: 1, index: 1 }
      return failedFetch.promise
    },
  }
  const secondReader = {
    ticker: async () => { secondCalls++; return { last: 3, mark: 3, index: 3 } },
  }
  const firstOwner = reads.market(firstReader as never)
  const secondOwner = reads.market(secondReader as never)

  assert.deepEqual(await firstOwner.ticker('BTCUSDT'), { last: 1, mark: 1, index: 1 })
  now += 2_000
  const a = firstOwner.ticker('BTCUSDT')
  const b = secondOwner.ticker('BTCUSDT')
  await Promise.resolve()
  assert.equal(firstCalls, 2)
  assert.equal(secondCalls, 0)
  failedFetch.reject(new Error('temporary fixture failure'))
  await Promise.all([
    assert.rejects(a, /temporary fixture failure/),
    assert.rejects(b, /temporary fixture failure/),
  ])

  assert.deepEqual(await secondOwner.ticker('BTCUSDT'), { last: 3, mark: 3, index: 3 })
  assert.equal(firstCalls, 2)
  assert.equal(secondCalls, 1)
})
