import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PersonalReview } from '../../shared/personal-wire.ts'

test('a new Personal G2 review displays exact quantity, side, account, slot and slippage with Dismiss selected', async () => {
  const { personalScreen } = await import('../src/view.ts')
  const review = { id: 'new', snapshot: { account: '…2345', position: { symbol: 'BTCUSDT', qty: '0.004', side: 'Buy', positionIdx: 0 } } } as PersonalReview
  const screen = personalScreen({ review, cursor: { key: 'personal:previous', at: 1 }, account: '…2345', status: '' })
  assert.match(screen.text.ask, /Close 0\.004 BTCUSDT long/)
  assert.match(screen.text.terms, /2345.*slot 0/)
  assert.match(screen.text.terms, /Market.*reduce-only.*0\.50%/)
  assert.deepEqual(screen.choices, ['dismiss', 'confirm'])
  assert.equal(screen.at, 0)
  assert.equal(screen.text.opt1, '> Dismiss')
  assert.match(screen.text.opt2, /Sell 0\.004 BTC/)
})

test('the shared Demo account on G2 offers no Personal review', async () => {
  const { personalScreen } = await import('../src/view.ts')
  const screen = personalScreen({ review: null, mode: 'demo', cursor: undefined, account: 'Shared Testnet account', status: '' })
  assert.equal(screen.text.top, 'Shared Testnet account')
  assert.equal(screen.choices.length, 0)
  assert.equal(screen.text.risk, 'Read-only preview')
})
