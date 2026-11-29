import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { encodeOperation, type PersonalOperation } from '../../shared/personal-wire.ts'
import type { PersonalRequest } from '../src/personal-bybit.ts'

const syntheticSecret = 'synthetic-secret-for-redaction'
const apiKey = 'synthetic-personal-key'
const uid = '12345'
const position = { symbol: 'BTCUSDT', positionIdx: 0, side: 'Buy', size: '0.004', seq: 11, markPrice: '50000', liqPrice: '49000' }
const permissions = { ContractTrade: ['Order', 'Position'], Wallet: [] as string[] }
const account = { unifiedMarginStatus: 5, marginMode: 'REGULAR_MARGIN', isMasterTrader: false }
const instrument = { symbol: 'BTCUSDT', status: 'Trading', contractType: 'LinearPerpetual', settleCoin: 'USDT',
  lotSizeFilter: { qtyStep: '0.001', minOrderQty: '0.001', maxMktOrderQty: '100', minNotionalValue: '5' } }
const result = (value: unknown) => ({ retCode: 0, retMsg: '', result: value })

test('Personal HTTP relay isolates owners and journals a single uncertain write, then verifies partial cancellation after restoring a journal backup', async t => {
  const { createPersonalServer } = await import('../src/personal-http.ts')
  const { createStore } = await import('../src/store.ts')
  const dir = mkdtempSync(join(tmpdir(), 'trade-shortcuts-personal-test-'))
  const path = join(dir, 'test.db')
  t.after(() => rmSync(dir, { recursive: true, force: true }))

  let now = 1_800_000_000_012
  let writes = 0
  let expectedQty = '0.002'
  let reads = 0
  let ref = ''
  let orderObserved = false
  let lastWriteDeadline: number | undefined
  let livePosition = { ...position }
  let pageCursor = ''
  let walletAvailable = '0'
  let recovery = false
  let mode = 'normal'
  let store = createStore(path, () => now)
  const requests: PersonalRequest[] = []
  const transmit = async (request: PersonalRequest) => {
    requests.push(request)
    assert.equal(request.url.origin, 'https://api-testnet.bybit.com')
    const payload = request.body ?? request.url.search.slice(1)
    const headers = request.headers
    if (headers['X-BAPI-SIGN']) {
      const text = headers['X-BAPI-TIMESTAMP'] + apiKey + '3000' + payload
      assert.equal(headers['X-BAPI-SIGN'], createHmac('sha256', syntheticSecret).update(text).digest('hex'))
    }
    switch (request.url.pathname) {
      case '/v5/user/query-api': reads++; return Response.json(result({
        apiKey, readOnly: 0, type: 1, secret: syntheticSecret, expiredAt: '1970-01-01T00:00:00Z', userID: Number(uid),
        permissions: mode === 'wallet' ? { ...permissions, Wallet: ['Withdraw'] } : permissions,
      }))
      case '/v5/account/info': reads++; return Response.json(result(account))
      case '/v5/account/wallet-balance':
        reads++
        assert.equal(request.method, 'GET')
        assert.equal(request.url.search, '?accountType=UNIFIED')
        return Response.json(result({ list: [{ accountType: 'UNIFIED', totalEquity: '1000.25',
          totalAvailableBalance: walletAvailable, coin: [{ coin: 'USDT', equity: '123.45' }] }] }))
      case '/v5/position/list': reads++; return Response.json(result({ category: 'linear', list: [livePosition], nextPageCursor: pageCursor }))
      case '/v5/market/instruments-info': return Response.json(result({ category: 'linear', list: [instrument], nextPageCursor: '' }))
      case '/v5/order/create': {
        writes++
        const body = JSON.parse(request.body ?? '')
        assert.deepEqual(body, { category: 'linear', symbol: 'BTCUSDT', side: 'Sell', orderType: 'Market', qty: expectedQty,
          positionIdx: 0, reduceOnly: true, orderLinkId: ref, slippageToleranceType: 'Percent', slippageTolerance: '0.50' })
        assert.ok(store.openExecutions().some(e => e.status === 'SUBMITTING'))
        lastWriteDeadline = request.expiresAt
        throw new Error(syntheticSecret)
      }
      case '/v5/order/realtime': return Response.json(result({ category: 'linear', list: [], nextPageCursor: '' }))
      case '/v5/order/history': return Response.json(result({ category: 'linear', list: orderObserved ? [{
        orderLinkId: ref, orderId: 'order-one', symbol: 'BTCUSDT', side: 'Sell', positionIdx: 0,
        qty: expectedQty, orderType: 'Market', reduceOnly: true, orderStatus: recovery ? 'Filled' : 'Cancelled', cumExecQty: recovery ? expectedQty : '0.001', avgPrice: '49800',
      }] : [], nextPageCursor: '' }))
      default: assert.fail('Unexpected relay endpoint')
    }
  }

  const { FakeExchange } = await import('../src/fake-exchange.ts')
  const market = new FakeExchange()
  let server = createPersonalServer({ store, uid, transmit, market, clock: () => now, ownerStore: () => createStore(':memory:') })
  const listen = async () => {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    return 'http://127.0.0.1:' + address.port
  }
  let url = await listen()
  t.after(() => { server.close(); store.close() })
  const call = async (route: string, data?: unknown, token = '', expected = 200) => {
    const res = await fetch(url + '/api/v1/personal/' + route, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
      body: data === undefined ? undefined : JSON.stringify(data),
    })
    const body = await res.text()
    assert.ok(!body.includes(syntheticSecret))
    assert.equal(res.status, expected, body)
    return JSON.parse(body)
  }
  const sign = (op: PersonalOperation, timestamp = ++now) => {
    const { payload } = encodeOperation(op)
    return { apiKey, timestamp, recvWindow: 3000, payload,
      signature: createHmac('sha256', syntheticSecret).update(timestamp + apiKey + '3000' + payload).digest('hex') }
  }
  const signedPosition = () => sign({ kind: 'positions', symbol: 'BTCUSDT' })
  const signedAccount = () => sign({ kind: 'accountInfo' })
  const { token } = await call('session', {})
  const { token: stranger } = await call('session', {})
  const connect = async (expected = 200, ownerToken = token) => {
    const { ticket } = await call('connect-ticket', { apiKey }, ownerToken)
    return call('read', { ticket, envelopes: [sign({ kind: 'keyInfo' }), signedAccount(), signedPosition()] }, ownerToken, expected)
  }
  mode = 'wallet'
  const beforeRejectedConnection = reads
  await connect(422)
  assert.equal(reads - beforeRejectedConnection, 1, 'Check key identity and permissions before forwarding any account or position read')
  mode = 'normal'
  livePosition = { ...position, size: '0.02' }
  const connection = await connect()
  assert.equal(connection.connection.position.qty, '0.02')
  const oversized = await call('review-ticket', {}, token)
  await call('read', { ticket: oversized.ticket, envelopes: [signedAccount(), signedPosition()] }, token, 422)
  livePosition = position
  assert.equal(connection.connection.canMonitor, true)
  const { ticket: monitorTicket } = await call('monitor-ticket', {}, token)
  await call('monitor-ticket', {}, token, 429)
  await call('read', { ticket: monitorTicket, envelopes: [] }, stranger, 404)
  const monitored = await call('read', { ticket: monitorTicket, envelopes: [signedAccount(), signedPosition()] }, token)
  assert.equal(monitored.monitor.position.qty, '0.004')
  assert.equal(monitored.monitor.canMonitor, true)
  assert.equal(connection.connection.canMonitorBalance, true)
  const signedWallet = (timestamp = ++now) => {
    const payload = 'accountType=UNIFIED'
    return { apiKey, timestamp, recvWindow: 3000, payload,
      signature: createHmac('sha256', syntheticSecret).update(timestamp + apiKey + '3000' + payload).digest('hex') }
  }
  now += 2000
  const walletTicket = await call('monitor-ticket', { balance: true }, token)
  assert.equal(walletTicket.withBalance, true)
  const readsBeforeWallet = requests.length
  await call('read', { ticket: walletTicket.ticket, envelopes: [signedAccount(), signedPosition(), signedWallet()] }, stranger, 404)
  await call('read', { ticket: walletTicket.ticket, envelopes: [signedAccount(), signedPosition(), { ...signedWallet(), payload: 'accountType=FUND' }] }, token, 400)
  assert.equal(requests.length, readsBeforeWallet)
  const walletEnvelopes = [signedAccount(), signedPosition(), signedWallet()]
  const wallet = await call('read', { ticket: walletTicket.ticket, envelopes: walletEnvelopes }, token)
  assert.deepEqual(wallet.balance, { equity: 1000.25, available: 0, observedAt: now })
  await call('read', { ticket: walletTicket.ticket, envelopes: walletEnvelopes }, token, 409)
  assert.equal(requests.filter(r => r.url.pathname.endsWith('/wallet-balance')).length, 1)
  now += 2000
  const throttled = await call('monitor-ticket', { balance: true }, token)
  assert.equal(throttled.withBalance, undefined)
  assert.equal((await call('read', { ticket: throttled.ticket, envelopes: [signedAccount(), signedPosition()] }, token)).balance, undefined)
  now += 10_000
  walletAvailable = ''
  const nextWallet = await call('monitor-ticket', { balance: true }, token)
  const incomplete = await call('read', { ticket: nextWallet.ticket, envelopes: [signedAccount(), signedPosition(), signedWallet()] }, token)
  assert.equal(incomplete.balance, null)
  assert.equal(incomplete.monitor.position.qty, '0.004')
  assert.equal(writes, 0)
  assert.deepEqual((await call('history', undefined, token)).history, [])
  assert.ok(!JSON.stringify(connection).includes(apiKey))

  const templates = await fetch(url.replace('/api/v1/personal/', '') + '/api/v1/owner/templates', {
    headers: { authorization: 'Bearer ' + token },
  }).then(res => res.json())
  assert.equal(templates.length, 2)
  assert.deepEqual(templates[0].draft.action, { type: 'CLOSE_POSITION', percent: '50' })
  const created = await fetch(url.replace('/api/v1/personal/', '') + '/api/v1/owner/shortcuts', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify({ name: 'Risk close', scope: { type: 'ALL_POSITIONS' },
      conditions: { logic: 'ALL', items: [{ id: 'c1', type: 'NEAR_LIQUIDATION', distancePct: '3' }] },
      action: { type: 'CLOSE_POSITION', percent: '50' },
      trigger: { mode: 'ON_ENTRY' }, delivery: { glasses: true, phone: true } }),
  })
  assert.equal(created.status, 201)
  const rule = await created.json()
  const enabled = await fetch(url.replace('/api/v1/personal/', '') + '/api/v1/owner/shortcuts/' + rule.id + '/enable', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
    body: JSON.stringify({ version: rule.version }),
  })
  assert.equal(enabled.status, 200)
  now += 2000
  const { ticket: autoTicket } = await call('monitor-ticket', {}, token)
  const automatic = await call('read', { ticket: autoTicket, envelopes: [signedAccount(), signedPosition()] }, token)
  assert.equal(automatic.review?.rule?.title, 'Risk close')
  assert.equal(automatic.review.snapshot.position.qty, '0.004')
  assert.equal(automatic.review.closePercent, '50')
  assert.equal(writes, 0)
  const reservedAuto = await call('reserve', { proposalId: automatic.review.id }, token)
  livePosition = { ...position, liqPrice: '40000' }
  await call('read', { ticket: reservedAuto.ticket, envelopes: [signedAccount(), signedPosition()] }, token, 409)
  assert.equal(writes, 0)
  livePosition = position

  for (let i = 0; i < 181; i++) await call('history', undefined, '', 404)
  for (let i = 0; i < 140; i++) await call('monitor-ticket', {}, token, 429)
  assert.equal((await call('history', undefined, token)).history.length, 1)

  const startReview = async (expected = 200) => {
    const { ticket } = await call('review-ticket', {}, token)
    const res = await call('read', { ticket, envelopes: [signedAccount(), signedPosition()] }, token, expected)
    return res.review
  }
  pageCursor = 'next-page'
  await startReview(422)
  pageCursor = ''
  let review = await startReview()
  await call('reserve', { proposalId: review.id }, stranger, 404)
  await call('dismiss', { proposalId: review.id }, token)
  await call('reserve', { proposalId: review.id }, token, 409)
  assert.equal(writes, 0)

  review = await startReview()
  let reservation = await call('reserve', { proposalId: review.id }, token)
  livePosition = { ...position, seq: 12 }
  await call('read', { ticket: reservation.ticket, envelopes: [signedAccount(), signedPosition()] }, token, 409)
  assert.equal(writes, 0)
  livePosition = position

  // A false observation rearms the existing ON_ENTRY policy for the next match.
  livePosition = { ...position, liqPrice: '40000' }
  now += 60_001
  const reset = await call('monitor-ticket', {}, token)
  assert.equal((await call('read', { ticket: reset.ticket, envelopes: [signedAccount(), signedPosition()] }, token)).review, null)
  livePosition = position
  now += 60_001
  const nextAuto = await call('monitor-ticket', {}, token)
  review = (await call('read', { ticket: nextAuto.ticket, envelopes: [signedAccount(), signedPosition()] }, token)).review
  assert.equal(review.rule.title, 'Risk close')
  ref = review.orderLinkId
  reservation = await call('reserve', { proposalId: review.id }, token)
  const duplicate = await call('reserve', { proposalId: review.id }, token)
  assert.equal(duplicate.receipt.id, reservation.receipt.id)
  assert.equal(duplicate.ticket, undefined)
  const envelope1 = signedAccount()
  const envelope2 = signedPosition()
  const untilRead = reads
  await call('read', { ticket: '00000000-0000-0000-0000-000000000000', envelopes: [envelope1, envelope2] }, token, 404)
  await call('read', { ticket: reservation.ticket, envelopes: [envelope1, { ...envelope2, signature: 'malformed' }] }, token, 400)
  await call('read', { ticket: reservation.ticket, envelopes: [envelope1, { ...envelope2, url: 'https://api.bybit.com' }] }, token, 400)
  assert.equal(reads, untilRead)
  await call('read', { ticket: reservation.ticket, envelopes: [envelope1, envelope2] }, token)
  await call('read', { ticket: reservation.ticket, envelopes: [envelope1, envelope2] }, token, 409)
  const envelope = sign({ kind: 'reduceOnlyMarketClose', symbol: 'BTCUSDT', side: 'Sell', qty: '0.002', positionIdx: 0, orderLinkId: ref })
  for (const payload of [envelope.payload.replace('"qty":"0.002"', '"qty":"0.004"'), envelope.payload.replace('"reduceOnly":true', '"reduceOnly":false,"reduceOnly":true')]) {
    await call('submit', { proposalId: review.id, envelope: { ...envelope, payload } }, token, 400)
  }
  await call('submit', { proposalId: review.id, envelope: { ...envelope, timestamp: now - 3000 } }, token, 409)
  assert.equal(writes, 0)
  const submitted = await call('submit', { proposalId: review.id, envelope }, token)
  assert.equal(submitted.receipt.status, 'UNKNOWN')
  assert.equal(submitted.receipt.ruleTitle, 'Risk close')
  assert.equal(lastWriteDeadline, envelope.timestamp + 3000)
  assert.equal((await call('submit', { proposalId: review.id, envelope }, token)).receipt.id, submitted.receipt.id)
  // A retry may recover an execution, but its submitted bytes still have to match the reserved close.
  await call('submit', { proposalId: review.id, envelope: { ...envelope, payload: envelope.payload.replace('"qty":"0.002"', '"qty":"0.004"') } }, token, 400)
  assert.equal(writes, 1)
  assert.deepEqual((await call('history', undefined, stranger, 404)).history, undefined)
  assert.equal((await call('history', undefined, token)).history[0].status, 'UNKNOWN')

  await new Promise<void>(resolve => server.close(() => resolve()))
  const restoredPath = join(dir, 'restored.db')
  const source = new DatabaseSync(path, { readOnly: true })
  try { await backup(source, restoredPath) } finally { source.close() }
  store.close()
  store = createStore(restoredPath, () => now)
  server = createPersonalServer({ store, uid, transmit, clock: () => now })
  url = await listen()
  const retryAfterRestore = (await call('submit', { proposalId: review.id, envelope }, token)).receipt
  assert.equal(retryAfterRestore.id, submitted.receipt.id)
  assert.equal(retryAfterRestore.status, 'UNKNOWN')
  assert.equal((await call('history', undefined, token)).history[0].status, 'UNKNOWN')
  await startReview(409)
  assert.equal(writes, 1)
  const reconcile = async () => {
    const { ticket } = await call('reconcile-ticket', { proposalId: review.id }, token)
    return call('read', { ticket, envelopes: [sign({ kind: 'orderByRef', symbol: 'BTCUSDT', orderLinkId: ref }),
      sign({ kind: 'orderHistory', symbol: 'BTCUSDT', orderLinkId: ref })] }, token)
  }
  assert.equal((await reconcile()).receipt.status, 'UNKNOWN')
  orderObserved = true
  now += 10_000
  const filled = (await reconcile()).receipt
  assert.equal(filled.status, 'PARTIALLY_FILLED')
  assert.equal(filled.terminal, true)
  assert.equal(filled.filledQty, 0.001)
  assert.equal(filled.avgPrice, 49800)
  assert.equal(filled.orderId, 'order-one')
  assert.equal((await call('history', undefined, token)).history[0].id, submitted.receipt.id)
  assert.equal(writes, 1)
  assert.ok(!JSON.stringify(store.openExecutions()).includes(syntheticSecret))
  assert.ok(requests.every(req => req.url.hostname === 'api-testnet.bybit.com'))

  recovery = true
  expectedQty = '0.004'
  orderObserved = false
  review = await startReview()
  ref = review.orderLinkId
  now = review.expiresAt - 100
  reservation = await call('reserve', { proposalId: review.id }, token)
  const { evidence } = await call('read', { ticket: reservation.ticket, envelopes: [signedAccount(), signedPosition()] }, token)
  const waiting = sign({ kind: 'reduceOnlyMarketClose', symbol: 'BTCUSDT', side: 'Sell', qty: '0.004', positionIdx: 0, orderLinkId: ref })
  const expectedDeadline = Math.min(review.expiresAt, evidence.observedAt + 5000, waiting.timestamp + 3000)
  assert.equal((await call('submit', { proposalId: review.id, envelope: waiting }, token)).receipt.status, 'UNKNOWN')
  assert.equal(lastWriteDeadline, expectedDeadline)
  assert.equal(writes, 2)
  now += 2 * 60 * 60_000 + 1
  await call('history', undefined, token, 404)
  const { token: recoveredOwner } = await call('session', {})
  await connect(200, recoveredOwner)
  assert.deepEqual((await call('history', undefined, recoveredOwner)).history, [])
  await call('recover-ticket', { orderLinkId: 'hl-' + 'b'.repeat(32) }, recoveredOwner, 404)
  const recover = async () => {
    const { ticket } = await call('recover-ticket', { orderLinkId: ref }, recoveredOwner)
    return call('read', { ticket, envelopes: [sign({ kind: 'orderByRef', symbol: 'BTCUSDT', orderLinkId: ref }),
      sign({ kind: 'orderHistory', symbol: 'BTCUSDT', orderLinkId: ref })] }, recoveredOwner)
  }
  assert.deepEqual(await recover(), { recovered: false })
  orderObserved = true
  assert.deepEqual(await recover(), { recovered: true })
  assert.deepEqual((await call('history', undefined, recoveredOwner)).history, [])
  assert.equal(writes, 2)
  const { ticket: newReviewTicket } = await call('review-ticket', {}, recoveredOwner)
  const next = await call('read', { ticket: newReviewTicket, envelopes: [signedAccount(), signedPosition()] }, recoveredOwner)
  assert.notEqual(next.review.id, review.id)
})

test('fixed Bybit adapter never follows redirects and propagates no response text on failure', async () => {
  const { createPersonalBybit } = await import('../src/personal-bybit.ts')
  const calls: PersonalRequest[] = []
  const reply = createPersonalBybit(async r => {
    calls.push(r)
    return new Response(syntheticSecret, { status: 302, headers: { Location: 'https://api.bybit.com' } })
  })
  await assert.rejects(reply({ kind: 'positions', symbol: 'BTCUSDT' }, {
    apiKey, timestamp: 1_800_000_000_012, recvWindow: 3000, signature: 'a'.repeat(64),
    payload: 'category=linear&symbol=BTCUSDT&limit=50',
  }), { message: 'Bybit Testnet unavailable' })
  assert.equal(calls.length, 1)
})

test('reconciliation keeps the strongest order evidence across realtime and history', async () => {
  const { bestPersonalOrderEvidence } = await import('../src/personal-state.ts')
  const ref = 'hl-' + 'a'.repeat(32)
  const order = { orderId: 'order-one', orderLinkId: ref, symbol: 'BTCUSDT', positionIdx: 0, side: 'Sell',
    orderType: 'Market', reduceOnly: true, qty: '0.004', avgPrice: '49800' }
  const page = (status: string, qty: string) => ({ category: 'linear', list: [{ ...order, orderStatus: status, cumExecQty: qty }] })
  const execution = { id: 'id', proposalId: 'proposal', idempotencyKey: 'confirm', status: 'UNKNOWN', message: '',
    createdAt: 0, updatedAt: 0, filledQty: 0, avgPrice: 0,
    terms: { type: 'order', symbol: 'BTCUSDT', positionIdx: 0, side: 'Sell', qty: '0.004', reduceOnly: true, orderLinkId: ref } } as const
  for (const evidence of [[page('Cancelled', '0.002'), page('Filled', '0.004')], [page('Filled', '0.004'), page('Cancelled', '0.002')]]) {
    const decision = bestPersonalOrderEvidence(execution, evidence)
    assert.equal(decision?.status, 'FILLED')
    assert.equal(decision?.filledQty, 0.004)
  }
  assert.equal(bestPersonalOrderEvidence(execution, [page('PartiallyFilled', '0.002'), page('Cancelled', '0.002')])?.terminal, true)
  assert.equal(bestPersonalOrderEvidence({ ...execution, filledQty: 0.002 }, [page('Cancelled', '0.001')]), undefined)
})

test('a TLS connection that becomes ready at the dispatch deadline sends zero bytes', async () => {
  const { endPersonalRequest } = await import('../src/personal-bybit.ts')
  let bytes = 0
  let closed = 0
  const socket = { end: (body?: string) => { bytes += body?.length ?? 0 }, destroy: () => { closed++ } }
  const signal = new AbortController()
  endPersonalRequest(socket, 'signed order', 100, signal.signal, () => 100)
  assert.equal(bytes, 0)
  assert.equal(closed, 1)
  endPersonalRequest(socket, 'signed order', 100, signal.signal, () => 99)
  assert.equal(bytes, 'signed order'.length)
})

test('rotating the signer lease before TLS dispatch prevents the signed write', async () => {
  const { endPersonalRequest } = await import('../src/personal-bybit.ts')
  let bytesSent = false
  let reason: Error | undefined
  const req = { end() { bytesSent = true }, destroy(error: Error) { reason = error } }
  endPersonalRequest(req, 'fixture', 200, new AbortController().signal, () => 100, () => false)
  assert.equal(bytesSent, false)
  assert.equal(reason?.name, 'PersonalRequestNotSent')
})

test('Personal reconnect re-proves the same UID, fences an old review and keeps another UID independent', async t => {
  const { createPersonalServer } = await import('../src/personal-http.ts')
  const { createStore } = await import('../src/store.ts')
  const { FakeExchange } = await import('../src/fake-exchange.ts')
  let now = 1_800_000_000_000
  const store = createStore(':memory:', () => now)
  const keys = ['fixture-first', 'fixture-second', 'fixture-rotated']
  const { endPersonalRequest } = await import('../src/personal-bybit.ts')
  let onPending!: () => void
  let onReady!: () => void
  const tlsPending = new Promise<void>(resolve => { onPending = resolve })
  const allowTls = new Promise<void>(resolve => { onReady = resolve })
  let writes = 0
  let instrumentReads = 0
  const server = createPersonalServer({ store, clock: () => now, market: new FakeExchange(),
    ownerStore: () => createStore(':memory:'), transmit: async r => {
    const key = r.headers['X-BAPI-API-KEY']
    if (r.method === 'POST') {
      onPending()
      await allowTls
      endPersonalRequest({ end() { writes++ }, destroy(error) { throw error } },
        r.body, r.expiresAt, new AbortController().signal, () => now, r.canSend)
      throw new Error('Lost exchange reply')
    }
    if (r.url.pathname.endsWith('/query-api')) return Response.json(result({
      apiKey: key, userID: key === keys[1] ? 23456 : 12345, type: 1, readOnly: 0, permissions,
      expiredAt: '1970-01-01T00:00:00Z', isFixApi: false, ips: ['203.0.113.10'],
    }))
    if (r.url.pathname.endsWith('/account/info')) return Response.json(result(account))
    if (r.url.pathname.endsWith('/position/list')) return Response.json(result({ category: 'linear', list: [position], nextPageCursor: '' }))
    assert.equal(r.url.pathname, '/v5/market/instruments-info')
    assert.equal(r.headers['X-BAPI-SIGN'], undefined)
    instrumentReads++
    return Response.json(result({ category: 'linear', list: [instrument], nextPageCursor: '' }))
  } })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.close(); store.close() })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const base = 'http://127.0.0.1:' + address.port + '/api/v1/personal/'
  const call = async (route: string, data: unknown, bearer = '', expected = 200) => {
    const res = await fetch(base + route, { method: data === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + bearer }, body: JSON.stringify(data) })
    assert.equal(res.status, expected, route)
    return res.json()
  }
  const read = async (ticket: string, token: string, key: string, connect: boolean, status = 200) => {
    const ops: PersonalOperation[] = [{ kind: 'accountInfo' }, { kind: 'positions', symbol: 'BTCUSDT' }]
    if (connect) ops.unshift({ kind: 'keyInfo' })
    const envelopes = ops.map(op => {
      const { payload } = encodeOperation(op)
      const timestamp = ++now
      return { apiKey: key, timestamp, recvWindow: 3000, payload,
        signature: createHmac('sha256', syntheticSecret).update(timestamp + key + '3000' + payload).digest('hex') }
    })
    return call('read', { ticket, envelopes }, token, status)
  }
  const connect = async (token: string, key: string, status = 200) => {
    const t = await call('connect-ticket', { apiKey: key }, token)
    return read(t.ticket, token, key, true, status)
  }
  const review = async (token: string, key: string) => {
    const t = await call('review-ticket', {}, token)
    return (await read(t.ticket, token, key, false)).review
  }
  const a = await call('session', { mode: 'personal' })
  const b = await call('session', { mode: 'personal' })
  await connect(a.token, keys[0])
  await connect(b.token, keys[2], 409)
  await connect(b.token, keys[1])
  const beforeMonitor = instrumentReads
  const monitors = await Promise.all([a.token, b.token].map(token => call('monitor-ticket', {}, token)))
  const snapshots = await Promise.all([
    read(monitors[0].ticket, a.token, keys[0], false),
    read(monitors[1].ticket, b.token, keys[1], false),
  ])
  assert.deepEqual(snapshots.map(r => r.monitor.account), ['…2345', '…3456'])
  assert.equal(instrumentReads - beforeMonitor, 1)
  const old = await review(a.token, keys[0])
  assert.equal(instrumentReads - beforeMonitor, 2, 'Review obtains fresh instrument constraints')
  const validating = await call('reserve', { proposalId: old.id }, a.token)
  const other = await review(b.token, keys[1])
  await call('reserve', { proposalId: other.id }, b.token)
  const renewed = await call('resume', {}, a.resumeToken)
  assert.equal(renewed.generation, 2)
  await call('history', undefined, renewed.token, 404)
  await connect(renewed.token, keys[1], 409)
  await connect(renewed.token, keys[2])
  await read(validating.ticket, a.token, keys[0], false, 404)
  await read(validating.ticket, renewed.token, keys[2], false, 404)
  assert.equal((await call('history', undefined, renewed.token)).history[0].status, 'REJECTED')
  await call('dismiss', { proposalId: other.id }, renewed.token, 404)
  const cold = await call('session', { mode: 'personal' })
  const replacement = await call('connect-ticket', { apiKey: keys[0], replace: true }, cold.token)
  await read(replacement.ticket, cold.token, keys[0], true)
  await call('history', undefined, renewed.token, 404)
  await call('resume', {}, renewed.resumeToken, 404)
  assert.deepEqual((await call('history', undefined, cold.token)).history, [])
  const last = await review(cold.token, keys[0])
  const { ticket } = await call('reserve', { proposalId: last.id }, cold.token)
  await read(ticket, cold.token, keys[0], false)
  const op = { kind: 'reduceOnlyMarketClose', symbol: 'BTCUSDT', side: 'Sell', qty: '0.004',
    positionIdx: 0, orderLinkId: last.orderLinkId } as const
  const { payload } = encodeOperation(op)
  const timestamp = ++now
  const envelope = { apiKey: keys[0], timestamp, recvWindow: 3000, payload,
    signature: createHmac('sha256', syntheticSecret).update(timestamp + keys[0] + '3000' + payload).digest('hex') }
  const pending = call('submit', { proposalId: last.id, envelope }, cold.token)
  await tlsPending
  await call('resume', {}, cold.resumeToken)
  onReady()
  assert.equal((await pending).receipt.status, 'REJECTED')
  assert.equal(writes, 0)
})
