import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evaluatePersonalRules, personalRuleTarget } from '../src/personal-rules.ts'
import { createStore } from '../src/store.ts'
import type { PersonalSnapshot } from '../../shared/personal-wire.ts'

test('a flat observation rearms the first alert for a later position on the same side', () => {
  const store = createStore(':memory:')
  try {
    const created = store.createShortcut({ scope: { type: 'ALL_POSITIONS' },
      conditions: { logic: 'ALL', items: [{ id: 'c1', type: 'NEAR_LIQUIDATION', distancePct: '3' }] },
      action: { type: 'CLOSE_POSITION', percent: '100' }, trigger: { mode: 'ON_ENTRY' },
      delivery: { glasses: true, phone: true } })
    assert.ok(created.ok)
    store.setEnabled(created.shortcut.id, true)
    let reviews = 0
    const sample = (observedAt: number, epoch?: string) => {
      const snapshot: PersonalSnapshot = { account: '…1234', observedAt, position: epoch ? {
        symbol: 'BTCUSDT', side: 'Buy', positionIdx: 0, qty: '0.004', epoch, markPrice: '50000',
        qtyStep: '0.001', minQty: '0.001', maxQty: '10', minNotional: '5',
      } : null }
      const target = personalRuleTarget(store, snapshot)
      if (target) evaluatePersonalRules(store, snapshot, target, 49000, observedAt, () => { reviews++ })
    }
    sample(1000, '1')
    sample(3000, '2')
    assert.equal(reviews, 1, 'a sequence update does not reopen the position')
    sample(5000)
    sample(8000, '3')
    assert.equal(reviews, 2)
  } finally { store.close() }
})
