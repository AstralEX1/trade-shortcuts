import { PERSONAL_FRESH_MS, PERSONAL_SYMBOL, personalCloseQty, personalDecimal, validPersonalPosition, type PersonalSnapshot } from '../../shared/personal-wire.ts'
import { decide, evaluateGroup, initialTriggerState } from './engine.ts'
import { reasonText } from './proposals.ts'
import type { ShortcutRule } from './registry.ts'
import type { Store } from './store.ts'

export function personalRuleSupported(rule: ShortcutRule) {
  const { action, conditions, delivery, scope } = rule
  return action.type === 'CLOSE_POSITION' && personalDecimal(action.percent) && Number(action.percent) > 0 && Number(action.percent) <= 100 && delivery.glasses &&
    (scope.type === 'ALL_POSITIONS' || (scope.type === 'COIN_POSITIONS' && scope.symbols.includes(PERSONAL_SYMBOL))) &&
    conditions.items.length > 0 && conditions.items.every(c => c.type === 'NEAR_LIQUIDATION' || c.type === 'PROFIT' || c.type === 'LOSS')
}

export type PersonalRiskFacts = { pnl: number | null; margin: number | null }
export function personalRiskFacts(raw: Record<string, unknown> | undefined): PersonalRiskFacts {
  const pnl = raw?.unrealisedPnl
  const margin = raw?.positionIM
  return {
    pnl: typeof pnl === 'string' && personalDecimal(pnl.replace(/^-/, '')) ? Number(pnl) : null,
    margin: personalDecimal(margin) && Number(margin) > 0 ? Number(margin) : null,
  }
}

function evaluate(rule: ShortcutRule, snapshot: PersonalSnapshot, liqPrice: number | null, now: number, relaxed: boolean, risk?: PersonalRiskFacts) {
  const p = snapshot.position
  if (!p || !validPersonalPosition(p) || !personalRuleSupported(rule) || rule.action.type !== 'CLOSE_POSITION' ||
    personalCloseQty(p, rule.action.percent) === null) return
  if (rule.conditions.items.some(c => (c.type === 'PROFIT' || c.type === 'LOSS') &&
    (risk?.pnl == null || (c.unit === 'ROI_PERCENT' && risk.margin == null)))) return
  if (rule.scope.type === 'COIN_POSITIONS' && rule.scope.side !== 'ANY' &&
    rule.scope.side !== (p.side === 'Buy' ? 'LONG' : 'SHORT')) return
  return evaluateGroup(rule.conditions, { prices: {}, prev: {}, position: {
    ts: snapshot.observedAt, size: Number(p.qty), mark: Number(p.markPrice), entry: 0, liqPrice,
    side: p.side, epoch: p.epoch, unrealisedPnl: risk?.pnl ?? 0, positionIM: risk?.margin ?? null,
    stopLoss: { state: 'unknown' }, takeProfit: { state: 'unknown' },
  } }, { now, staleMs: PERSONAL_FRESH_MS, relaxed })
}

export function personalRuleMatches(rule: ShortcutRule, snapshot: PersonalSnapshot, liqPrice: number | null, now: number, risk?: PersonalRiskFacts) {
  return evaluate(rule, snapshot, liqPrice, now, false, risk)?.verdict === 'TRUE'
}

export function personalRuleTarget(store: Store, snapshot: PersonalSnapshot) {
  const slot = 'personal:' + PERSONAL_SYMBOL + ':0'
  const epoch = store.epochs()[slot]
  const side = snapshot.position?.side
  if (!side) {
    if (epoch) store.saveEpoch(slot, null)
    return null
  }
  if (epoch?.startsWith(side + ':')) return epoch
  const next = side + ':' + crypto.randomUUID()
  store.saveEpoch(slot, next)
  return next
}

export function evaluatePersonalRules(
  store: Store, snapshot: PersonalSnapshot, target: string, liqPrice: number | null, now: number,
  issue: (rule: ShortcutRule, reason: string) => void, risk?: PersonalRiskFacts,
) {
  const p = snapshot.position
  if (!p || !store.settings().notifications.glasses) return
  for (const rule of store.listShortcuts()) {
    if (!rule.enabled) continue
    const key = `personal:${rule.id}:${target}`
    const prev = store.trigger(key)
    const state = prev?.version === rule.version ? prev : initialTriggerState(rule.version)
    const evaluated = evaluate(rule, snapshot, liqPrice, now, state.phase === 'fired', risk)
    if (!evaluated) continue
    const decision = decide(rule, evaluated, state, now, { cooldownSec: store.settings().cooldownSec, pending: false })
    if (decision.fire) {
      const condition = rule.conditions.items.find(c => c.id === evaluated.reason?.id)
      issue(rule, condition ? reasonText(condition, evaluated.reason?.value) : 'Liquidation distance')
      store.saveTrigger(key, decision.next)
      return
    }
    if (JSON.stringify(prev) !== JSON.stringify(decision.next)) store.saveTrigger(key, decision.next)
  }
}
