import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test } from 'node:test'
import { verifyPersonalKey } from '../src/personal-state.ts'
import { createDemoSnapshot } from '../src/demo-snapshot.ts'
import type { PersonalRequest } from '../src/personal-bybit.ts'
import { PERSONAL_FRESH_MS } from '../../shared/personal-wire.ts'

const apiKey = 'synthetic-demo-key'
const secret = 'synthetic-demo-secret'
const uid = 12345
const permissions = { ContractTrade: ['Order', 'Position'], Wallet: [] as string[] }
const account = { unifiedMarginStatus: 5, marginMode: 'REGULAR_MARGIN', isMasterTrader: false }
const position = { symbol: 'BTCUSDT', positionIdx: 0, side: 'Buy', size: '0.004', seq: 11, markPrice: '50000' }
const instrument = {
  symbol: 'BTCUSDT', status: 'Trading', contractType: 'LinearPerpetual', settleCoin: 'USDT',
  lotSizeFilter: { qtyStep: '0.001', minOrderQty: '0.001', maxMktOrderQty: '100', minNotionalValue: '5' },
}
const result = (value: unknown) => ({ retCode: 0, retMsg: '', result: value })

const validKeyInfo = (overrides: Record<string, unknown> = {}) => ({
  apiKey, readOnly: 0, type: 1, userID: uid, expiredAt: '1970-01-01T00:00:00Z',
  permissions, ips: [], isFixApi: false, rsaPublicKey: '', ...overrides,
})

test('Personal onboarding checks permission grants, relay IP restrictions and expiry', () => {
  assert.equal(verifyPersonalKey(validKeyInfo(), apiKey, undefined, 1_800_000_000_000), String(uid))
  assert.equal(verifyPersonalKey(validKeyInfo({ ips: ['*'] }), apiKey, undefined, 1_800_000_000_000), String(uid))
  assert.equal(verifyPersonalKey(validKeyInfo({ ips: ['203.0.113.10'] }), apiKey, undefined, 1_800_000_000_000, '203.0.113.10'), String(uid))
  assert.throws(() => verifyPersonalKey(validKeyInfo({ ips: ['203.0.113.10'] }), apiKey, undefined, 1_800_000_000_000, '203.0.113.11'), /relay IPv4/)
  assert.equal(verifyPersonalKey(validKeyInfo({ permissions: { ...permissions, Unknown: [] } }), apiKey, undefined, 1_800_000_000_000), String(uid))
  for (const overrides of [
    { userID: [12345] }, { isFixApi: 'true' }, { rsaPublicKey: 0 },
    { permissions: { ...permissions, Unknown: ['NewGrant'] } },
    { ips: ['not-an-ip'] },
    { expiredAt: '2020-01-01T00:00:00.000Z' },
  ]) {
    assert.throws(() => verifyPersonalKey(validKeyInfo(overrides), apiKey, undefined, 1_800_000_000_000), /Testnet HMAC key|relay IPv4/)
  }
})

test('Demo key validation accepts a read-only Position-only key but Personal does not', () => {
  const readOnly = validKeyInfo({ readOnly: 1, permissions: { ContractTrade: ['Position'], Wallet: [] } })
  assert.throws(() => verifyPersonalKey(readOnly, apiKey, undefined, 1_800_000_000_000), /Testnet HMAC key/)
  assert.equal(verifyPersonalKey(readOnly, apiKey, undefined, 1_800_000_000_000, undefined, true), String(uid))
})

test('Demo snapshot signs only fixed Testnet GET reads after key metadata passes', async () => {
  const now = 1_800_000_000_000
  const calls: PersonalRequest[] = []
  const transmit = async (request: PersonalRequest) => {
    calls.push(request)
    const url = request.url
    const payload = url.search.slice(1)
    assert.equal(url.origin, 'https://api-testnet.bybit.com')
    assert.equal(request.method, 'GET')
    assert.equal(request.body, undefined)
    const timestamp = request.headers['X-BAPI-TIMESTAMP']
    const window = request.headers['X-BAPI-RECV-WINDOW']
    if (url.pathname === '/v5/market/instruments-info') assert.deepEqual(request.headers, {})
    else {
      assert.equal(request.headers['X-BAPI-API-KEY'], apiKey)
      assert.equal(request.headers['X-BAPI-SIGN'], createHmac('sha256', secret).update(timestamp + apiKey + window + payload).digest('hex'))
    }
    const body = url.pathname === '/v5/user/query-api' ? validKeyInfo()
      : url.pathname === '/v5/account/info' ? account
      : url.pathname === '/v5/position/list' ? { category: 'linear', list: [position], nextPageCursor: '' }
      : url.pathname === '/v5/market/instruments-info' ? { category: 'linear', list: [instrument], nextPageCursor: '' }
      : assert.fail('unexpected Demo path ' + url.pathname)
    return Response.json(result(body))
  }
  const snapshot = await createDemoSnapshot(apiKey, secret, { transmit, now: () => now })()
  assert.deepEqual(snapshot, {
    account: 'Shared Testnet account', observedAt: now,
    position: {
      symbol: 'BTCUSDT', side: 'Buy', positionIdx: 0, epoch: '11', qty: '0.004', markPrice: '50000',
      qtyStep: '0.001', minQty: '0.001', maxQty: '100', minNotional: '5',
    },
  })
  assert.equal(calls[0].url.toString().split('?')[0], 'https://api-testnet.bybit.com/v5/user/query-api')
  assert.deepEqual(calls.map(call => call.url.pathname).sort(), [
    '/v5/account/info', '/v5/market/instruments-info', '/v5/position/list', '/v5/user/query-api',
  ])
})

test('Demo snapshot stops after a rejected key and never reaches account reads', async () => {
  const paths: string[] = []
  const snapshot = createDemoSnapshot(apiKey, secret, {
    transmit: async request => {
      const path = request.url.pathname
      paths.push(path)
      return Response.json(result(validKeyInfo({ permissions: { ...permissions, Wallet: ['Withdraw'] } })))
    },
  })
  await assert.rejects(snapshot(), /Contract Order and Position permissions/)
  assert.deepEqual(paths, ['/v5/user/query-api'])
})

test('Demo snapshot also accepts a read-only Position-only HMAC key', async () => {
  const paths: string[] = []
  const transmit = async (request: PersonalRequest) => {
    assert.equal(request.method, 'GET')
    paths.push(request.url.pathname)
    const body = request.url.pathname === '/v5/user/query-api' ? validKeyInfo({ readOnly: 1, permissions: { ContractTrade: ['Position'], Wallet: [] } })
      : request.url.pathname === '/v5/account/info' ? account
      : request.url.pathname === '/v5/position/list' ? { category: 'linear', list: [position], nextPageCursor: '' }
      : { category: 'linear', list: [instrument], nextPageCursor: '' }
    return Response.json(result(body))
  }
  const snapshot = await createDemoSnapshot(apiKey, secret, { transmit, now: () => 1_800_000_000_000 })()
  assert.equal(snapshot.account, 'Shared Testnet account')
  assert.equal(snapshot.position?.qty, '0.004')
  assert.deepEqual(paths.sort(), ['/v5/account/info', '/v5/market/instruments-info', '/v5/position/list', '/v5/user/query-api'])
})

test('Demo snapshots preserve the read start and reject a slow cycle', async () => {
  let now = 1_800_000_000_000
  let advanced = false
  const transmit = async (request: PersonalRequest) => {
    const path = request.url.pathname
    if (path !== '/v5/user/query-api' && !advanced) {
      now += PERSONAL_FRESH_MS - 1
      advanced = true
    }
    const body = path === '/v5/user/query-api' ? validKeyInfo()
      : path === '/v5/account/info' ? account
      : path === '/v5/position/list' ? { category: 'linear', list: [position], nextPageCursor: '' }
      : { category: 'linear', list: [instrument], nextPageCursor: '' }
    return Response.json(result(body))
  }
  const snapshot = await createDemoSnapshot(apiKey, secret, { transmit, now: () => now })()
  assert.equal(snapshot.observedAt, 1_800_000_000_000)

  let staleNow = 1_800_000_000_000
  const slow = createDemoSnapshot(apiKey, secret, {
    transmit: async request => {
      if (request.url.pathname !== '/v5/user/query-api') staleNow += PERSONAL_FRESH_MS
      return Response.json(result(request.url.pathname === '/v5/user/query-api' ? validKeyInfo()
        : request.url.pathname === '/v5/account/info' ? account
        : request.url.pathname === '/v5/position/list' ? { category: 'linear', list: [position], nextPageCursor: '' }
        : { category: 'linear', list: [instrument], nextPageCursor: '' }))
    },
    now: () => staleNow,
  })
  await assert.rejects(slow(), /snapshot is stale/)
})

test('Demo signer pins the operator account UID across reads', async () => {
  let currentUid = uid
  const transmit = async (request: PersonalRequest) => {
    const path = request.url.pathname
    const body = path === '/v5/user/query-api' ? validKeyInfo({ userID: currentUid })
      : path === '/v5/account/info' ? account
      : path === '/v5/position/list' ? { category: 'linear', list: [position], nextPageCursor: '' }
      : { category: 'linear', list: [instrument], nextPageCursor: '' }
    return Response.json(result(body))
  }
  const snapshot = createDemoSnapshot(apiKey, secret, { transmit, now: () => 1_800_000_000_000 })
  await snapshot()
  currentUid = 54321
  await assert.rejects(snapshot(), /Testnet HMAC key/)
})
