import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request as upstreamRequest, type Server as HttpServer } from 'node:http'
import { Agent, createServer, request } from 'node:https'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createDemoSigner } from '../server/src/demo-snapshot.ts'
import { createPersonalServer } from '../server/src/personal-http.ts'
import { createStore } from '../server/src/store.ts'
import type { PersonalReceipt, PersonalReview, PersonalSnapshot } from '../shared/personal-wire.ts'

const prefix = '/api/v1/personal/'
const routes = new Set(['session', 'demo', 'history', 'demo-review', 'dismiss', 'demo-confirm', 'demo-reconcile']
  .map(route => prefix + route))
const testKey = 'fixture-demo-https'
const testSecret = 'synthetic-demo-https-canary'
const testOrderId = 'loopback-fixture-order'
const reply = (result: unknown) => Response.json({ retCode: 0, result })
const rows = (list: object[]) => reply({ category: 'linear', list, nextPageCursor: '' })

async function listen(server: HttpServer) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  return (server.address() as AddressInfo).port
}

test('Try Demo over loopback HTTPS retains confirmation and reconciliation under polling pressure', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trade-shortcuts-demo-tls-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const keyFile = join(dir, 'key.pem')
  const certFile = join(dir, 'cert.pem')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1',
    '-keyout', keyFile, '-out', certFile], { stdio: 'ignore' })
  const cert = readFileSync(certFile)
  let now = Date.now()
  const store = createStore(':memory:', () => now)
  let writes = 0
  let demoWritesEnabled = true
  let pauseAtIdentityCheck = false
  let reference = ''
  let visibleFill = false
  const signer = createDemoSigner(testKey, testSecret, {
    now: () => now,
    async transmit(req) {
      assert.equal(req.url.origin, 'https://api-testnet.bybit.com')
      const payload = req.body ?? req.url.search.slice(1)
      const headers = req.headers
      if (req.url.pathname !== '/v5/market/instruments-info') {
        assert.equal(headers['X-BAPI-API-KEY'], testKey)
        const signedBytes = headers['X-BAPI-TIMESTAMP'] + testKey + headers['X-BAPI-RECV-WINDOW'] + payload
        assert.equal(headers['X-BAPI-SIGN'], createHmac('sha256', testSecret).update(signedBytes).digest('hex'))
      } else assert.equal(headers['X-BAPI-SIGN'], undefined)
      switch (req.url.pathname) {
        case '/v5/user/query-api': {
          if (pauseAtIdentityCheck) {
            pauseAtIdentityCheck = false
            demoWritesEnabled = false
          }
          return reply({ apiKey: testKey, userID: 12345, readOnly: 0, type: 1, expiredAt: '1970-01-01T00:00:00Z',
            permissions: { ContractTrade: ['Order', 'Position'] } })
        }
        case '/v5/account/info': return reply({ unifiedMarginStatus: 5, marginMode: 'REGULAR_MARGIN', isMasterTrader: false })
        case '/v5/position/list': return rows([
          { symbol: 'BTCUSDT', positionIdx: 0, size: '0.004', seq: 17, side: 'Buy', markPrice: '50000' },
        ])
        case '/v5/market/instruments-info': return rows([{
          symbol: 'BTCUSDT', status: 'Trading', contractType: 'LinearPerpetual', settleCoin: 'USDT',
          lotSizeFilter: { qtyStep: '0.001', minOrderQty: '0.001', maxMktOrderQty: '1', minNotionalValue: '5' },
        }])
        case '/v5/order/create': {
          assert.equal(req.canSend?.(), true)
          assert.equal(store.openExecutions()[0]?.status, 'SUBMITTING')
          const order = JSON.parse(payload)
          assert.equal(order.qty, '0.004')
          assert.equal(order.reduceOnly, true)
          assert.equal(order.side, 'Sell')
          reference = order.orderLinkId
          writes++
          throw new Error('Fixture acknowledgement was lost')
        }
        case '/v5/order/realtime': return rows([])
        case '/v5/order/history': return rows(visibleFill ? [{
          symbol: 'BTCUSDT', positionIdx: 0, orderType: 'Market', side: 'Sell', reduceOnly: true,
          orderId: testOrderId, orderLinkId: reference, orderStatus: 'Filled', qty: '0.004', cumExecQty: '0.004', avgPrice: '49900',
        }] : [])
        default: assert.fail('Unexpected fixture exchange route')
      }
    },
  })
  const relay = createPersonalServer({ store, clock: () => now, demoSigner: signer, demoWritesEnabled: () => demoWritesEnabled })
  t.after(() => { relay.closeAllConnections(); relay.close(); store.close() })
  const relayPort = await listen(relay)
  const access: { method?: string; route: string; status: number; elapsed: number }[] = []
  const edge = createServer({ key: readFileSync(keyFile), cert }, (req, res) => {
    const route = req.url ?? ''
    if (!routes.has(route)) {
      res.writeHead(404).end()
      return
    }
    const started = performance.now()
    const { authorization, 'content-type': contentType, 'content-length': contentLength } = req.headers
    const forward = upstreamRequest({
      hostname: '127.0.0.1', port: relayPort, path: route, method: req.method,
      headers: { ...(authorization && { authorization }), ...(contentType && { 'content-type': contentType }),
        ...(contentLength && { 'content-length': contentLength }) },
    }, response => {
      res.writeHead(response.statusCode ?? 502, response.headers)
      response.pipe(res)
    })
    forward.on('error', () => res.writeHead(502).end())
    res.on('finish', () => access.push({ method: req.method, route, status: res.statusCode, elapsed: performance.now() - started }))
    req.pipe(forward)
  })
  t.after(() => { edge.closeAllConnections(); edge.close() })
  const port = await listen(edge)
  const agent = new Agent({ ca: cert, keepAlive: true, maxSockets: 8 })
  t.after(() => agent.destroy())

  function call<T>(route: string, token = '', data?: object, trustFixtureCa = true): Promise<{ status: number; body: T }> {
    const body = data && JSON.stringify(data)
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port, path: prefix + route, method: body ? 'POST' : 'GET',
        agent: trustFixtureCa ? agent : false,
        headers: { ...(token && { Authorization: 'Bearer ' + token }),
          ...(body && { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }) },
      }, res => {
        const chunks: Buffer[] = []
        res.on('data', chunk => chunks.push(chunk))
        res.on('error', reject)
        res.on('end', () => {
          try { resolve({ status: res.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }) }
          catch (e) { reject(e) }
        })
      })
      req.setTimeout(5000, () => req.destroy(new Error('Loopback request timed out')))
      req.on('error', reject)
      req.end(body)
    })
  }

  await assert.rejects(call('history', '', undefined, false), { code: 'DEPTH_ZERO_SELF_SIGNED_CERT' })
  assert.equal(access.length, 0)
  const { body: a } = await call<{ token: string; resumeToken: string }>('session', '', { mode: 'demo' })
  const { body: b } = await call<{ token: string; resumeToken: string }>('session', '', { mode: 'demo' })
  for (const guest of [a, b]) {
    const joined = await call<{ connection: PersonalSnapshot }>('demo', guest.token, {})
    assert.equal(joined.body.connection.canTrade, true)
    assert.equal((await call<{ history: PersonalReceipt[] }>('history', guest.token)).body.history.length, 0)
  }
  for (let i = 0; i < 200; i++) assert.equal((await call('history')).status, 404)
  const poll = await Promise.all(Array.from({ length: 88 }, () => call('demo', a.token, {})))
  assert.ok(poll.some(row => row.status === 429))
  assert.ok(poll.every(row => row.status === 200 || row.status === 429))

  const review = async () => {
    const result = await call<{ review: PersonalReview }>('demo-review', a.token, {})
    assert.equal(result.status, 200)
    return { proposalId: result.body.review.id }
  }
  const dismissed = await review()
  assert.equal((await call('dismiss', a.token, dismissed)).status, 200)
  assert.equal(writes, 0)
  const pausedReview = await review()
  demoWritesEnabled = false
  assert.equal((await call('demo-confirm', a.token, pausedReview)).status, 409)
  assert.equal((await call('demo-review', a.token, {})).status, 409)
  assert.equal(writes, 0)
  demoWritesEnabled = true
  assert.equal((await call('demo-confirm', a.token, pausedReview)).status, 409)
  const interruptedReview = await review()
  pauseAtIdentityCheck = true
  const interrupted = await call<{ receipt: PersonalReceipt }>('demo-confirm', a.token, interruptedReview)
  assert.equal(interrupted.body.receipt.status, 'REJECTED')
  assert.equal(writes, 0)
  demoWritesEnabled = true
  const proposal = await review()
  assert.equal((await call('demo-confirm', b.token, proposal)).status, 404)
  const [first, duplicate] = await Promise.all([
    call<{ receipt: PersonalReceipt }>('demo-confirm', a.token, proposal),
    call<{ receipt: PersonalReceipt }>('demo-confirm', a.token, proposal),
  ])
  assert.equal(first.body.receipt.id, duplicate.body.receipt.id)
  assert.equal(writes, 1)
  demoWritesEnabled = false
  now += 5001
  assert.equal((await call<{ connection: PersonalSnapshot }>('demo', a.token, {})).body.connection.canTrade, false)
  assert.equal((await call<{ receipt: PersonalReceipt }>('demo-reconcile', a.token, proposal)).body.receipt.status, 'UNKNOWN')
  visibleFill = true
  const result = await call<{ receipt: PersonalReceipt }>('demo-reconcile', a.token, proposal)
  assert.equal(result.body.receipt.status, 'FILLED')
  assert.equal(result.body.receipt.filledQty, 0.004)
  assert.deepEqual((await call<{ history: PersonalReceipt[] }>('history', a.token)).body.history.map(row => row.status), ['FILLED', 'REJECTED', 'SUPERSEDED', 'DISMISSED'])
  assert.deepEqual((await call<{ history: PersonalReceipt[] }>('history', b.token)).body.history, [])
  const serialized = JSON.stringify(access)
  for (const value of [testKey, testSecret, a.token, b.token, a.resumeToken, b.resumeToken, reference, testOrderId]) {
    assert.ok(!serialized.includes(value))
  }
  const durations = access.filter(row => row.route === prefix + 'demo-confirm' || row.route === prefix + 'demo-reconcile')
    .map(row => row.elapsed).sort((x, y) => x - y)
  console.log(JSON.stringify({
    tls: 'loopback with a trusted fixture certificate', anonymousRejected: 200,
    polling429: poll.filter(row => row.status === 429).length, writes, final: result.body.receipt.status, reconciledWhilePaused: true,
    confirmationAndReconciliation: { samples: durations.length, maxMs: Math.round(durations.at(-1) ?? 0) },
  }))
})
