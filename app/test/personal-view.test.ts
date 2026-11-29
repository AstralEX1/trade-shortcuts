import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PersonalReview } from '../../shared/personal-wire.ts'

test('Personal G2 displays status without an account header', async () => {
  const { personalScreen } = await import('../src/view.ts')
  const screen = personalScreen({ review: null, mode: 'personal', cursor: undefined, status: 'Private monitoring paused' })
  assert.equal(screen.text.top, '')
  assert.match(screen.text.risk, /^Private monitoring paused/)
})

test('Personal and Demo G2 cards show the close terms and start on Dismiss', async () => {
  const { personalScreen, previewText } = await import('../src/view.ts')
  const snapshot = { account: '…2345', position: { symbol: 'BTCUSDT', qty: '0.004', side: 'Buy', positionIdx: 0 } } as PersonalReview['snapshot']
  const review: PersonalReview = {
    id: 'new', orderLinkId: 'order-ref', expiresAt: 10, snapshot,
    rule: { id: 'rule', version: 1, title: 'Near liquidation', reason: 'Liquidation distance 3.2%' },
  }
  for (const scenario of [
    { mode: 'personal', review, reason: '3.2% to liquidation', icon: 'warn' },
    { mode: 'demo', review: { ...review, rule: undefined }, reason: 'Market close', icon: 'exit' },
  ] as const) {
    const card = { mode: scenario.mode, review: scenario.review, status: '' }
    const screen = personalScreen({ ...card, cursor: { key: 'personal:previous', at: 1 } })
    assert.equal(screen.layout, 'alert')
    assert.equal(screen.icon, scenario.icon)
    assert.equal(previewText(screen), `BTC long\n${scenario.reason}\n\n> Dismiss\n   Close 100% · 0.004 BTC\n\nswipe: choose · tap: dismiss`)
    assert.deepEqual(screen.choices, ['dismiss', 'confirm'])
    assert.equal(screen.at, 0)
    const selected = personalScreen({ ...card, cursor: { key: screen.key, at: 1 } })
    assert.equal(selected.text.opt2, '> Close 100% · 0.004 BTC')
    assert.equal(selected.text.hint, 'tap: confirm · market · max 0.50% worse price')
  }
})

test('Demo on G2 offers no trade from the read-only screen', async () => {
  const { personalScreen } = await import('../src/view.ts')
  const screen = personalScreen({ review: null, mode: 'demo', cursor: undefined, status: '' })
  assert.equal(screen.text.top, 'Demo')
  assert.equal(screen.choices.length, 0)
  assert.equal(screen.text.risk, 'Read-only preview')
})

test('Personal G2 shows the actual rounded partial-close quantity before confirmation', async () => {
  const { personalScreen } = await import('../src/view.ts')
  const review: PersonalReview = {
    id: 'partial', orderLinkId: 'hl-' + 'a'.repeat(32), expiresAt: 10, closePercent: '50',
    snapshot: { account: '…2345', observedAt: 1, position: { symbol: 'BTCUSDT', side: 'Buy', positionIdx: 0,
      epoch: '1', qty: '0.005', markPrice: '50000', qtyStep: '0.001', minQty: '0.001', maxQty: '100', minNotional: '5' } },
  }
  const screen = personalScreen({ review, cursor: undefined, mode: 'personal', status: '' })
  assert.match(screen.text.opt2, /Close 50% · 0.002 BTC/)
  assert.equal(screen.at, 0)
})
