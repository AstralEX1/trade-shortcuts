import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPersonalClient } from '../src/personal-client.ts'
import { signPersonal } from '../src/personal-signer.ts'

test('Try Demo joins through its own lease without private-key input or a confirm path', async () => {
  const routes: string[] = []
  const client = createPersonalClient({
    foreground: () => true, changed: () => {}, now: () => 1000,
    async request(route, _token, body) {
      routes.push(route)
      if (route === 'session') {
        assert.deepEqual(body, { mode: 'demo' })
        return { token: 'demo-fixture-token', resumeToken: 'demo-fixture-resume', generation: 1, expiresAt: 50_000 }
      }
      if (route === 'demo') return { connection: { account: 'Shared Testnet account', observedAt: 1000, position: null } }
      if (route === 'history') return { history: [] }
      if (route === 'disconnect') return {}
      assert.fail('Unexpected onboarding route: ' + route)
    },
    sign: async () => assert.fail('Try Demo must not access the local signer'),
  })
  await client.tryDemo()
  assert.equal(client.state.mode, 'demo')
  assert.equal(client.state.snapshot?.account, 'Shared Testnet account')
  await client.requestReview()
  assert.deepEqual(routes, ['session', 'demo', 'history'])
  await client.disconnect()
  assert.equal(client.state.mode, null)
  assert.deepEqual(routes, ['session', 'demo', 'history', 'disconnect'])
})

test('cold launch starts empty and a rotated in-memory capability requires a new Personal key proof', async () => {
  const calls: string[] = []
  let rotated = false
  let rejectNextRead = false
  const client = createPersonalClient({
    foreground: () => true, changed: () => {}, now: () => 1000,
    async request(route, bearer) {
      calls.push(route)
      switch (route) {
        case 'session': return { token: 'active', resumeToken: 'fixture-resume', mode: 'personal' }
        case 'resume':
          assert.equal(bearer, 'fixture-resume')
          rotated = true
          return { token: 'rotated', resumeToken: 'replacement', generation: 2, mode: 'personal' }
        case 'connect-ticket':
          assert.equal(bearer, rotated ? 'rotated' : 'active')
          return { ticket: 'fixture-ticket', issuedAt: 1000 }
        case 'read':
          if (rejectNextRead) { rejectNextRead = false; throw new Error('Wrong key') }
          return { connection: { account: '…1234', observedAt: 1000, position: null } }
        case 'history': return { history: [] }
        default: assert.fail('Unexpected lease route: ' + route)
      }
    },
  })
  assert.equal(client.state.snapshot, null)
  await client.connect('fixture-key', 'fixture-secret')
  await client.resume()
  assert.equal(client.state.snapshot, null)
  assert.deepEqual(client.state.history, [])
  rejectNextRead = true
  await client.connect('fixture-key', 'wrong-fixture')
  await client.connect('fixture-key', 'fixture-secret')
  assert.deepEqual(client.state.snapshot, { account: '…1234', observedAt: 1000, position: null })
  assert.deepEqual(calls, ['session', 'connect-ticket', 'read', 'history', 'resume', 'connect-ticket', 'read', 'connect-ticket', 'read', 'history'])
})

test('a writable Demo review needs a lens choice and never uses the phone HMAC signer', async () => {
  const now = 2000
  let writes = 0
  let visible = true
  const snapshot = { account: 'Shared Testnet account', observedAt: now, canTrade: true,
    position: { symbol: 'BTCUSDT', side: 'Buy', positionIdx: 0, epoch: '17', qty: '0.004', markPrice: '50000',
      qtyStep: '0.001', minQty: '0.001', maxQty: '1', minNotional: '5' } }
  const review = { id: 'e988ee09-b5b2-4c01-a1ee-e25898a0f8d0', orderLinkId: 'hl-' + 'a'.repeat(32), expiresAt: now + 30_000, snapshot }
  const client = createPersonalClient({
    now: () => now, foreground: () => visible, changed: () => {},
    sign: async () => assert.fail('Demo must use its own server signer'),
    async request(route, _token, body) {
      switch (route) {
        case 'session': return { token: 'fixture', mode: 'demo' }
        case 'demo': return { connection: snapshot }
        case 'history': return { history: [] }
        case 'demo-review': return { review }
        case 'dismiss': return {}
        case 'demo-confirm':
          assert.deepEqual(body, { proposalId: review.id })
          writes++
          return { receipt: { status: 'ACKNOWLEDGED' } }
        default: assert.fail('Unexpected Demo request: ' + route)
      }
    },
  })
  await client.tryDemo()
  await client.requestReview()
  assert.ok(client.state.review)
  await client.choose(client.state.review, 'dismiss')
  assert.equal(writes, 0)
  await client.requestReview()
  assert.ok(client.state.review)
  visible = false
  await client.choose(client.state.review, 'confirm')
  assert.equal(writes, 0)
  visible = true
  const displayed = client.state.review
  await Promise.all([client.choose(displayed, 'confirm'), client.choose(displayed, 'confirm')])
  assert.equal(writes, 1)
})

test('Personal monitoring refreshes only in foreground and hides an expired snapshot after read failure', async () => {
  let now = 1000
  let visible = true
  let offline = false
  let monitoring = false
  const requests: string[] = []
  const account = '…1234'
  const position = { symbol: 'BTCUSDT', side: 'Buy', positionIdx: 0, epoch: '17', qty: '0.004', markPrice: '50000',
    qtyStep: '0.001', minQty: '0.001', maxQty: '1', minNotional: '5' }
  const client = createPersonalClient({
    now: () => now, foreground: () => visible, changed: () => {},
    async request(route) {
      requests.push(route)
      if (route === 'session') return { token: 'fixture', mode: 'personal' }
      if (route === 'connect-ticket' || route === 'monitor-ticket') {
        monitoring = route === 'monitor-ticket'
        return { ticket: 'fixture', issuedAt: now }
      }
      if (route === 'history') return { history: [] }
      if (route === 'read') {
        if (offline) throw new Error('fixture connection lost')
        const snapshot = { account, position, observedAt: now, canMonitor: true }
        return monitoring ? { monitor: snapshot } : { connection: snapshot }
      }
      assert.fail('Monitoring invoked an unexpected route ' + route)
    },
  })
  const quantity = () => client.state.snapshot?.position?.qty
  await client.connect('fixture-api-key', 'fixture-api-secret')
  now += 2000
  await client.pollAccount()
  assert.equal(client.state.snapshot?.observedAt, now)
  assert.equal(client.state.monitoringPaused, false)
  assert.equal(requests.filter(route => route === 'monitor-ticket').length, 1)
  visible = false
  client.invalidate()
  await client.pollAccount()
  assert.equal(requests.filter(route => route === 'monitor-ticket').length, 1)
  assert.equal(client.state.monitoringPaused, true)
  assert.equal(client.state.snapshot?.position, null)
  visible = true
  now += 5000
  offline = true
  await client.pollAccount()
  assert.equal(client.state.snapshot?.position, null)
  assert.equal(client.state.monitoringPaused, true)
  now += 2000
  offline = false
  await client.pollAccount()
  assert.equal(quantity(), '0.004')
  assert.equal(client.state.monitoringPaused, false)
})

test('Personal balance uses an opt-in signed read, expires independently, and clears when hidden', async () => {
  let now = 1000
  let visible = true
  let wallet = true
  let hideBeforeRead = false
  let requestCount = 0
  let monitorReads = 0
  const snapshot = () => ({ account: '…1234', observedAt: now, position: null, canMonitor: true, canMonitorBalance: true })
  const client = createPersonalClient({
    now: () => now, foreground: () => visible, changed: () => {},
    async sign(key, auth, operation) {
      const envelope = await signPersonal(key, auth, operation)
      if (operation.kind === 'wallet' && hideBeforeRead) visible = false
      return envelope
    },
    async request(route, _token, body) {
      if (route === 'session') return { token: 'fixture', mode: 'personal' }
      if (route === 'connect-ticket') return { ticket: 'connect', issuedAt: now }
      if (route === 'history') return { history: [] }
      if (route === 'monitor-ticket') {
        assert.deepEqual(body, { balance: true })
        requestCount++
        return { ticket: 'monitor', issuedAt: now, ...(wallet && { withBalance: true }) }
      }
      if (route === 'read') {
        const read = body as { ticket: string; envelopes: { payload: string }[] }
        if (read.ticket === 'connect') return { connection: snapshot() }
        monitorReads++
        if (!wallet) {
          assert.equal(read.envelopes.length, 2)
          return { monitor: snapshot() }
        }
        assert.equal(read.envelopes.length, 3)
        assert.equal(read.envelopes[2].payload, 'accountType=UNIFIED')
        return { monitor: snapshot(), balance: { equity: 120, available: 100, observedAt: now } }
      }
      assert.fail('Unexpected route')
    },
  })
  await client.connect('fixture-api-key', 'fixture-api-secret')
  await client.pollAccount()
  assert.equal(client.state.balance?.available, 100)
  wallet = false
  now += 2000
  await client.pollAccount()
  assert.equal(client.state.balance?.available, 100)
  now += 10_000
  await client.pollAccount()
  assert.equal(client.state.balance, null)
  wallet = true
  await client.pollAccount()
  assert.deepEqual(client.state.balance, { equity: 120, available: 100, observedAt: now })
  visible = false
  client.invalidate()
  await client.pollAccount()
  assert.equal(client.state.balance, null)
  assert.equal(requestCount, 4)
  visible = true
  hideBeforeRead = true
  await client.pollAccount()
  assert.equal(requestCount, 5)
  assert.equal(monitorReads, 4)
  assert.equal(client.state.balance, null)
})
