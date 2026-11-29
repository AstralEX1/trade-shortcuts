import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AddressInfo } from 'node:net'
import { createPersonalServer } from '../src/personal-http.ts'
import { createStore } from '../src/store.ts'
import type { PersonalPosition } from '../../shared/personal-wire.ts'

test('Demo closes only a confirmed fresh capped position and keeps the cooldown across guest sessions', async t => {
  let now = 1_800_000_000_000
  let writes = 0
  let loseAcknowledgement = false
  let evidenceAvailable = true
  let evidenceReads = 0
  let orderLinkId = ''
  let position: PersonalPosition | null = { symbol: 'BTCUSDT', side: 'Buy', qty: '0.004', positionIdx: 0, epoch: '17',
    markPrice: '50000', qtyStep: '0.001', minQty: '0.001', maxQty: '1', minNotional: '5' }
  const path = ':memory:'
  const store = createStore(path, () => now)
  const server = createPersonalServer({
    store, clock: () => now,
    demoSigner: {
      async read() { return { accountId: 'testnet:12345', writable: true,
        snapshot: { account: 'Shared Testnet account', observedAt: now, position } } },
      async close(review, _deadline, active) {
        assert.equal(active(), true)
        assert.equal(review.snapshot.position.qty, '0.004')
        orderLinkId = review.orderLinkId
        writes++
        if (loseAcknowledgement) throw new Error('Fixture: response lost after dispatch')
        return { orderId: 'fixture-order', orderLinkId }
      },
      async orderEvidence(accountId, reference) {
        assert.equal(accountId, 'testnet:12345')
        assert.equal(reference, orderLinkId)
        evidenceReads++
        if (!evidenceAvailable) return []
        return [{ category: 'linear', list: [{ orderId: 'fixture-order', orderLinkId, symbol: 'BTCUSDT', side: 'Sell',
          positionIdx: 0, qty: '0.004', orderType: 'Market', reduceOnly: true, orderStatus: 'Filled', cumExecQty: '0.004', avgPrice: '49900' }] }]
      },
    },
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.close(); store.close() })
  const endpoint = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/v1/personal/'
  const request = async (route: string, body?: object, token = '', expected = 200) => {
    const res = await fetch(endpoint + route, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const json = await res.json()
    assert.equal(res.status, expected, json.error)
    return json
  }
  const enter = async () => {
    const { token } = await request('session', { mode: 'demo' })
    const { connection } = await request('demo', {}, token)
    assert.equal(connection.canTrade, true)
    return token
  }
  const a = await enter()
  const b = await enter()
  assert.equal(writes, 0)
  let { review } = await request('demo-review', {}, a)
  await request('demo-confirm', { proposalId: review.id }, b, 404)
  await request('dismiss', { proposalId: review.id }, a)
  await request('demo-confirm', { proposalId: review.id }, a, 409)
  assert.equal(writes, 0)
  ;({ review } = await request('demo-review', {}, a))
  position = { ...position, epoch: '18' }
  assert.equal((await request('demo-confirm', { proposalId: review.id }, a)).receipt.status, 'REJECTED')
  assert.equal(writes, 0)
  ;({ review } = await request('demo-review', {}, a))
  const submitted = await Promise.all([
    request('demo-confirm', { proposalId: review.id }, a),
    request('demo-confirm', { proposalId: review.id }, a),
  ])
  assert.equal(submitted[0].receipt.id, submitted[1].receipt.id)
  assert.equal(writes, 1)
  assert.equal((await request('demo-reconcile', { proposalId: review.id }, a)).receipt.status, 'FILLED')
  assert.deepEqual((await request('history', undefined, b)).history, [])
  await request('disconnect', {}, a)
  const next = (await request('demo-review', {}, b)).review
  assert.equal((await request('demo-confirm', { proposalId: next.id }, b)).receipt.status, 'REJECTED')
  assert.equal(writes, 1)
  now += 90_000
  position = { ...position, qty: '0.02' }
  await request('demo-review', {}, b, 422)
  assert.equal(writes, 1)

  position = { ...position, qty: '0.004', epoch: '19' }
  loseAcknowledgement = true
  evidenceAvailable = false
  const interrupted = (await request('demo-review', {}, b)).review
  assert.equal((await request('demo-confirm', { proposalId: interrupted.id }, b)).receipt.status, 'UNKNOWN')
  const c = await enter()
  const earlierReads = evidenceReads
  await request('demo-review', {}, c, 409)
  assert.equal(evidenceReads, earlierReads)
  await request('disconnect', {}, b)
  await request('demo-review', {}, c, 409)
  await request('demo-review', {}, c, 409)
  assert.equal(evidenceReads, earlierReads + 1)
  assert.equal(writes, 2)
  assert.deepEqual((await request('history', undefined, c)).history, [])
  await request('demo-reconcile', { proposalId: interrupted.id }, c, 404)
  now += 60_000
  evidenceAvailable = true
  position = { ...position, epoch: '20' }
  const recovered = (await request('demo-review', {}, c)).review
  assert.notEqual(recovered.orderLinkId, interrupted.orderLinkId)
  assert.equal(recovered.snapshot.position.epoch, '20')
  assert.deepEqual((await request('history', undefined, c)).history, [])
  assert.equal(store.executionByProposal(interrupted.id)?.status, 'FILLED')
  assert.equal(writes, 2)

  const preparedPosition = { ...position, epoch: '21' }
  position = null
  const nextGuest = await enter()
  await request('demo-review', {}, nextGuest, 422)
  assert.equal(writes, 2)
  position = preparedPosition
  loseAcknowledgement = false
  const nextReview = (await request('demo-review', {}, nextGuest)).review
  assert.equal(nextReview.snapshot.position.epoch, '21')
  assert.equal((await request('demo-confirm', { proposalId: nextReview.id }, nextGuest)).receipt.status, 'ACKNOWLEDGED')
  assert.equal(writes, 3)
  assert.deepEqual((await request('history', undefined, c)).history, [])
  assert.equal((await request('demo-reconcile', { proposalId: nextReview.id }, nextGuest)).receipt.status, 'FILLED')
  assert.deepEqual((await request('history', undefined, nextGuest)).history.map((row: { status: string }) => row.status), ['FILLED'])
})

test('two Demo owners read one account cycle and a partial read pauses their private state', async t => {
  let now = 1_800_000_000_000
  let positionReads = 0
  let ordersUnavailable = false
  let balanceUnavailable = false
  const account = new (await import('../src/fake-exchange.ts')).FakeExchange()
  account.list = [{ symbol: 'BTCUSDT', side: 'Buy', size: 0.004, entryPrice: 49000, markPrice: 50000, liqPrice: 35000,
    unrealisedPnl: 4, stopLoss: 0, takeProfit: 0, positionIM: 10, leverage: 10, isolated: false, positionIdx: 0, openedAt: now }]
  account.prices.BTCUSDT = 50000
  const state = createStore(':memory:', () => now)
  const server = createPersonalServer({
    store: state, clock: () => now, ownerStore: () => createStore(':memory:', () => now),
    demoSnapshot: async () => ({ account: 'Shared Testnet account', observedAt: now, position: null }),
    market: account,
    demoReader: {
      positions: () => { positionReads++; return account.positions() },
      openOrders: async () => { if (ordersUnavailable) throw new Error('Could not read last order page'); return [] },
      fillsSince: async () => [],
      balance: async () => { if (balanceUnavailable) throw new Error('Wallet unavailable'); return { equity: 1000, available: 220 } },
    },
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.close(); state.close() })
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/api/v1/'
  const post = async (path: string, body: object, token?: string) => {
    const response = await fetch(base + 'personal/' + path, { method: 'POST', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) } })
    assert.equal(response.status, 200)
    return await response.json()
  }
  const a = (await post('session', { mode: 'demo' })).token
  const b = (await post('session', { mode: 'demo' })).token
  await post('demo', {}, a)
  await post('demo', {}, b)
  const fetchState = async (token: string) => {
    const res = await fetch(base + 'owner/state?client=lens', { headers: { Authorization: 'Bearer ' + token } })
    assert.equal(res.status, 200)
    return await res.json()
  }
  const initial = await Promise.all([fetchState(a), fetchState(b)])
  assert.ok(initial.every(r => r.positions[0]?.symbol === 'BTCUSDT' && r.balance?.available === 220))
  assert.equal(positionReads, 1)
  now += 10_000
  balanceUnavailable = true
  const missingBalance = await fetchState(a)
  assert.equal(missingBalance.positions.length, 1)
  assert.equal(missingBalance.balance, null)
  now += 2000
  ordersUnavailable = true
  const incomplete = await fetchState(a)
  assert.deepEqual(incomplete.positions, [])
  assert.equal(incomplete.balance, null)
  assert.match(incomplete.error, /incomplete|paused/i)
})

test('Demo cooldown survives closing and reopening the journal', async t => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'hybrid-demo-cooldown-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let now = 100_000
  const db = join(dir, 'sessions.db')
  let store = createStore(db, () => now)
  const account = 'testnet:12345'
  assert.equal(store.openPersonalJournal().claimDemoWrite(account, 60_000), true)
  store.close()
  store = createStore(db, () => now)
  t.after(() => store.close())
  const journal = store.openPersonalJournal()
  now += 59_999
  assert.equal(journal.claimDemoWrite(account, 60_000), false)
  assert.equal(journal.claimDemoWrite('testnet:98765', 60_000), true)
  now++
  assert.equal(journal.claimDemoWrite(account, 60_000), true)
})
