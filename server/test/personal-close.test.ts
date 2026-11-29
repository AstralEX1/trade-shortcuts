import assert from 'node:assert/strict'
import { test } from 'node:test'
import { personalCloseQty, personalClose, validPersonalReview, type PersonalPosition, type PersonalReview } from '../../shared/personal-wire.ts'
import { personalRiskFacts, personalRuleMatches, personalRuleSupported } from '../src/personal-rules.ts'
import { TEMPLATES, type ShortcutRule } from '../src/registry.ts'

const position: PersonalPosition = { symbol: 'BTCUSDT', side: 'Buy', positionIdx: 0, epoch: '11', qty: '0.005', markPrice: '50000', qtyStep: '0.001', minQty: '0.001', maxQty: '100', minNotional: '5' }
const snapshot = { account: '…1234', observedAt: 1000, position }
const review: PersonalReview = { id: 'review', orderLinkId: 'hl-' + 'a'.repeat(32), expiresAt: 2000, snapshot, closePercent: '50' }

test('percentage close rounds down by exchange quantity step and signs the displayed amount', () => {
  assert.equal(personalCloseQty(position, '50'), '0.002')
  assert.equal(personalCloseQty(position, '100'), '0.005')
  for (const percent of ['0', '101', '1', '-10', 'NaN']) assert.equal(personalCloseQty(position, percent), null)
  assert.equal(personalCloseQty({...position, minNotional: '101'}, '50'), null)
  assert.equal(validPersonalReview(review), true)
  assert.equal(validPersonalReview({...review, closePercent: '101'}), false)
  assert.equal((personalClose(review) as {qty: string}).qty, '0.002')
  assert.throws(() => personalClose({...review, closePercent: '101'}))
})

test('original profit half-close template uses real signed PnL and margin, never invented zero data', () => {
  const draft = TEMPLATES.find(t => t.id === 'tpl_2')!.draft
  const rule = {...draft, id: 'r', enabled: true, version: 1} as ShortcutRule
  assert.equal(personalRuleSupported(rule), true)
  assert.equal(personalRuleMatches(rule, snapshot, 49000, 1000, personalRiskFacts({unrealisedPnl: '60', positionIM: '100'})), true)
  assert.equal(personalRuleMatches(rule, snapshot, 49000, 1000, personalRiskFacts({unrealisedPnl: '30', positionIM: '100'})), false)
  assert.equal(personalRuleMatches(rule, snapshot, 49000, 1000, personalRiskFacts({unrealisedPnl: '60', positionIM: ''})), false)
  assert.equal(personalRuleMatches(rule, snapshot, 49000, 1000, personalRiskFacts({positionIM: '100'})), false)
})
