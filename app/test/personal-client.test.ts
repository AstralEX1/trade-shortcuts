import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PersonalEnvelope, PersonalPosition, PersonalReceipt, PersonalReview } from '../../shared/personal-wire.ts'

const now = 1_800_000_000_012
const position: PersonalPosition = { symbol: 'BTCUSDT', positionIdx: 0, side: 'Buy', qty: '0.004', epoch: '11',
  markPrice: '50000', minQty: '0.001', maxQty: '100', qtyStep: '0.001', minNotional: '5' }
const snapshot = { account: '…2345', observedAt: now, position }
const review: PersonalReview = { id: '5329350b-f60d-4df0-bddb-1d9e44599324', orderLinkId: 'hl-' + 'a'.repeat(32),
  expiresAt: now + 30_000, snapshot }
const receipt: PersonalReceipt = { id: 'stable-execution', proposalId: review.id, orderLinkId: review.orderLinkId,
  status: 'ACKNOWLEDGED', terminal: false, updatedAt: now, detail: '', filledQty: 0, avgPrice: 0, requestedQty: '0.004' }
const secret = 'synthetic-phone-only'

for (const scenario of ['dismiss', 'size', 'side', 'slot', 'epoch', 'account', 'stale', 'hidden', 'expired', 'changed card', 'duplicate and lost reply']) {
  test('Personal local review: ' + scenario, async () => {
    const { createPersonalClient } = await import('../src/personal-client.ts')
    const { signPersonal } = await import('../src/personal-signer.ts')
    let writes = 0
    let signatures = 0
    let foreground = true
    let time = now
    let history: PersonalReceipt[] = []
    let mode = ''
    const client = createPersonalClient({
      now: () => time, foreground: () => foreground, changed: () => {},
      sign: (...args) => {
        if (args[2].kind === 'reduceOnlyMarketClose') signatures++
        return signPersonal(...args)
      },
      request: async (route, token, body) => {
        assert.ok(!JSON.stringify({ token, body }).includes(secret))
        const ticket = { ticket: 'scoped-slot', issuedAt: now }
        switch (route) {
          case 'session': return { token: 'session-bearer' }
          case 'connect-ticket': mode = 'connect'; return ticket
          case 'review-ticket': mode = 'review'; return ticket
          case 'reserve': mode = 'validate'; return { ...ticket, receipt: { ...receipt, status: 'VALIDATING' } }
          case 'abort': return {}
          case 'dismiss': return {}
          case 'history': return { history }
          case 'read': {
            if (mode === 'connect') return { connection: snapshot }
            if (mode === 'review') return { review }
            if (scenario === 'hidden') { foreground = false; client.invalidate() }
            const changed = { ...position }
            if (scenario === 'size') changed.qty = '0.005'
            if (scenario === 'side') changed.side = 'Sell'
            if (scenario === 'slot') Object.assign(changed, { positionIdx: 1 })
            if (scenario === 'epoch') changed.epoch = '12'
            return { evidence: { account: scenario === 'account' ? '…2346' : snapshot.account,
              observedAt: scenario === 'stale' ? now - 5000 : now, position: changed } }
          }
          case 'submit': {
            writes++
            const env = (body as { envelope: PersonalEnvelope }).envelope
            assert.equal(JSON.parse(env.payload).qty, '0.004')
            history = [receipt]
            throw new Error(secret)
          }
          default: assert.fail('Unexpected route')
        }
      },
    })
    await client.connect('synthetic-personal-key', secret)
    await client.requestReview()
    assert.deepEqual(client.state.review, review)
    const displayed = client.state.review!
    if (scenario === 'dismiss') await client.choose(displayed, 'dismiss')
    else if (scenario === 'expired') { time = now + 30_000; await client.choose(displayed, 'confirm') }
    else if (scenario === 'changed card') {
      await client.requestReview()
      await client.choose({ ...displayed }, 'confirm')
    } else await Promise.all([client.choose(displayed, 'confirm'), client.choose(displayed, 'confirm')])
    const expected = scenario === 'duplicate and lost reply' ? 1 : 0
    assert.equal(signatures, expected)
    assert.equal(writes, expected)
    assert.ok(!client.state.message.includes(secret))
    if (expected) assert.equal(client.state.history[0].id, 'stable-execution')
  })
}

test('automatic Personal monitoring review is accepted once and frozen', async () => {
  const { createPersonalClient } = await import('../src/personal-client.ts')
  let mode = ''
  let nowAt = now
  const automatic = { ...review, rule: { id: 'rule-1', version: 2, title: 'Near liquidation close', reason: '2.5% to liquidation' } }
  const client = createPersonalClient({
    now: () => nowAt, foreground: () => true, changed: () => {},
    request: async route => {
      if (route === 'session') return { token: 'session-bearer' }
      if (route === 'connect-ticket') { mode = 'connect'; return { ticket: 'connect', issuedAt: nowAt } }
      if (route === 'monitor-ticket') { mode = 'monitor'; return { ticket: 'monitor', issuedAt: nowAt } }
      if (route === 'history') return { history: [] }
      if (route === 'read') {
        if (mode === 'connect') return { connection: { ...snapshot, canMonitor: true } }
        return { monitor: { ...snapshot, canMonitor: true, observedAt: nowAt }, review: automatic }
      }
      assert.fail('Unexpected route: ' + route)
    },
  })
  await client.connect('synthetic-personal-key', secret)
  nowAt += 2000
  await client.pollAccount()
  assert.deepEqual(client.state.review, automatic)
  assert.ok(Object.isFrozen(client.state.review))
  assert.ok(Object.isFrozen(client.state.review!.snapshot))
  assert.ok(Object.isFrozen(client.state.review!.snapshot.position))
  const displayed = client.state.review
  nowAt += 2000
  await client.pollAccount()
  assert.equal(client.state.review, displayed, 'fresh account evidence keeps the same reviewed card')
  assert.equal(client.state.snapshot?.observedAt, nowAt)
})

for (const incomplete of ['rejected', 'missing position']) {
  test('Personal monitoring pauses on a ' + incomplete + ' observation', async () => {
    const { createPersonalClient } = await import('../src/personal-client.ts')
    let reading = 'connect'
    let nowAt = now
    let failed = false
    let reservations = 0
    const automatic = { ...review, snapshot: { ...snapshot, observedAt: now + 2000 },
      rule: { id: 'rule-1', version: 2, title: 'Near liquidation close', reason: '2.5% to liquidation' } }
    const client = createPersonalClient({
      now: () => nowAt, foreground: () => true, changed: () => {},
      request: async route => {
        if (route === 'session') return { token: 'session-bearer' }
        if (route === 'connect-ticket' || route === 'monitor-ticket') {
          reading = route
          return { ticket: reading, issuedAt: nowAt }
        }
        if (route === 'history') return { history: [] }
        if (route === 'reserve') { reservations++; return {} }
        if (route === 'read') {
          const current = { ...snapshot, observedAt: nowAt, canMonitor: true }
          if (reading === 'connect-ticket') return { connection: current }
          if (failed && incomplete === 'rejected') throw new Error('Incomplete position or instrument data')
          return { monitor: failed ? { ...current, position: undefined } : current, review: automatic }
        }
        assert.fail('Unexpected route: ' + route)
      },
    })
    await client.connect('synthetic-personal-key', secret)
    nowAt += 2000
    await client.pollAccount()
    const displayed = client.state.review
    assert.ok(displayed)
    failed = true
    nowAt += 2000
    await client.pollAccount()
    assert.equal(client.state.review, null)
    assert.equal(client.state.snapshot?.position, null)
    assert.equal(client.state.monitoringPaused, true)
    await client.choose(displayed, 'confirm')
    assert.equal(reservations, 0)
    failed = false
    nowAt += 2000
    await client.pollAccount()
    assert.equal(client.state.monitoringPaused, false)
    assert.deepEqual(client.state.review, automatic)
    assert.notEqual(client.state.review, displayed)
  })
}

test('Demo refreshes in the foreground, clears stale positions, and does not replace an active review', async () => {
  const { createPersonalClient } = await import('../src/personal-client.ts')
  let nowAt = 1000
  let visible = true
  let reads = 0
  const demoSnapshot = { account: 'Shared Testnet account', observedAt: nowAt, canTrade: true,
    position: { ...position } }
  const demoReview = { ...review, snapshot: { ...snapshot, account: 'Shared Testnet account', observedAt: nowAt, canTrade: true } }
  const client = createPersonalClient({
    now: () => nowAt, foreground: () => visible, changed: () => {},
    request: async route => {
      if (route === 'session') return { token: 'demo-bearer', mode: 'demo' }
      if (route === 'demo') { reads++; return { connection: { ...demoSnapshot, observedAt: nowAt } } }
      if (route === 'demo-review') return { review: { ...demoReview, expiresAt: nowAt + 30_000, snapshot: { ...demoReview.snapshot, observedAt: nowAt } } }
      if (route === 'history') return { history: [] }
      if (route === 'dismiss') return {}
      assert.fail('Unexpected route: ' + route)
    },
  })
  await client.tryDemo()
  assert.equal(reads, 1)
  nowAt += 2000
  await client.pollAccount()
  assert.equal(reads, 2)
  assert.equal(client.state.snapshot?.position?.qty, position.qty)
  visible = false
  client.invalidate()
  assert.equal(client.state.snapshot?.position, null)
  visible = true
  nowAt += 6000
  await client.pollAccount()
  assert.equal(reads, 3)
  await client.requestReview()
  const displayed = client.state.review
  nowAt += 2000
  await client.pollAccount()
  assert.equal(reads, 4)
  assert.equal(client.state.review, displayed)
})

for (const field of ['canTrade', 'canMonitor', 'canMonitorBalance'] as const) {
  test(`snapshot rejects non-boolean ${field}`, async () => {
    const { createPersonalClient } = await import('../src/personal-client.ts')
    let demoReviews = 0
    const client = createPersonalClient({
      now: () => now, foreground: () => true, changed: () => {},
      request: async route => {
        if (route === 'session') return { token: 'demo-bearer', mode: 'demo' }
        if (route === 'demo') return { connection: { ...snapshot, [field]: 'false' } }
        if (route === 'demo-review') { demoReviews++; return { review } }
        if (route === 'disconnect' || route === 'history') return route === 'history' ? { history: [] } : {}
        assert.fail('Unexpected route: ' + route)
      },
    })
    await client.tryDemo()
    assert.equal(client.state.mode, null)
    await client.requestReview()
    assert.equal(demoReviews, 0)
  })
}

test('malformed Personal monitoring capability cannot create a review or write', async () => {
  const { createPersonalClient } = await import('../src/personal-client.ts')
  const { signPersonal } = await import('../src/personal-signer.ts')
  let phase = 'connect'
  let nowAt = now
  let reservations = 0
  let reduceOnlySignatures = 0
  const automatic = { ...review, rule: { id: 'rule-1', version: 2, title: 'Near liquidation close', reason: '2.5% to liquidation' } }
  const client = createPersonalClient({
    now: () => nowAt, foreground: () => true, changed: () => {},
    sign: (...args) => {
      if (args[2].kind === 'reduceOnlyMarketClose') reduceOnlySignatures++
      return signPersonal(...args)
    },
    request: async route => {
      if (route === 'session') return { token: 'personal-bearer' }
      if (route === 'connect-ticket' || route === 'monitor-ticket') {
        phase = route === 'connect-ticket' ? 'connect' : 'monitor'
        return { ticket: route, issuedAt: nowAt }
      }
      if (route === 'history') return { history: [] }
      if (route === 'reserve') { reservations++; return {} }
      if (route === 'read') {
        if (phase === 'connect') return { connection: { ...snapshot, canMonitor: true, observedAt: nowAt } }
        return { monitor: { ...snapshot, canMonitor: 'false', observedAt: nowAt }, review: automatic }
      }
      assert.fail('Unexpected route: ' + route)
    },
  })
  await client.connect('synthetic-personal-key', secret)
  nowAt += 2000
  await client.pollAccount()
  assert.equal(client.state.review, null)
  assert.equal(client.state.monitoringPaused, true)
  assert.equal(client.state.snapshot?.position, null)
  assert.equal(reservations, 0)
  assert.equal(reduceOnlySignatures, 0)
})


test('Demo onboarding distinguishes foreground loss, stale data and invalid relay data', async () => {
  const { createPersonalClient } = await import('../src/personal-client.ts')
  for (const scenario of ['background', 'stale', 'invalid'] as const) {
    let visible = true
    let disconnects = 0
    const client = createPersonalClient({
      now: () => now, foreground: () => visible, changed: () => {},
      request: async route => {
        if (route === 'session') return { token: 'demo-bearer', mode: 'demo' }
        if (route === 'demo') {
          if (scenario === 'background') visible = false
          return { connection: { ...snapshot, observedAt: scenario === 'stale' ? now - 6000 : now, ...(scenario === 'invalid' && { canTrade: 'false' }) } }
        }
        if (route === 'disconnect') { disconnects++; return {} }
        assert.fail('Unexpected route: ' + route)
      },
    })
    await client.tryDemo()
    assert.equal(client.state.mode, null)
    assert.equal(disconnects, 1)
    assert.match(client.state.message, scenario === 'background' ? /Browser window active/ : scenario === 'stale' ? /data is stale/ : /invalid Testnet account data/)
  }
})
