import { createApiHandler, HttpError, type Transcribe } from './http.ts'
import { createNotifier } from './notify.ts'
import { STARTER_RULES, TEMPLATES, VOICE_SEEDS, CLOSE_SEED, type Template } from './registry.ts'
import { createSession } from './session.ts'
import type { Store } from './store.ts'
import { personalRuleSupported } from './personal-rules.ts'
import type { createEngineBroker } from './engine-broker.ts'
import type { Exchange } from './types.ts'
import type { HybridMarket, HybridPrivateReads } from './hybrid-reads.ts'

const paused = async (): Promise<never> => { throw new HttpError(409, 'Account monitoring is paused') }
const offline: Exchange = {
  balance: paused, positions: paused, openOrders: paused, fillsSince: paused, ticker: paused,
  kline: paused, instrument: paused, symbols: paused, slots: paused, apiKeyInfo: paused,
  setStop: paused, setTakeProfit: paused, addMargin: paused, setLeverage: paused,
  placeOrder: paused, cancelOrder: paused, order: paused,
}

const personalTemplates: Template[] = TEMPLATES.filter(t => t.draft.action.type === 'CLOSE_POSITION' &&
  t.draft.conditions.items.every(c => c.type === 'NEAR_LIQUIDATION' || c.type === 'PROFIT' || c.type === 'LOSS'))

export function ownerApi(
  store: Store, clock: () => number, active: () => boolean, market?: HybridMarket, reader?: HybridPrivateReads, personal = false, full?: { exchange: Exchange; broker: ReturnType<typeof createEngineBroker> }, transcribe?: Transcribe,
) {
  if (!personal || full) store.seed(STARTER_RULES)
  if (full) {
    store.seed(VOICE_SEEDS, 'seeded:manual')
    store.seed([CLOSE_SEED], 'seeded:close')
  }
  const notifier = createNotifier({ store, clock })
  const session = createSession(full?.exchange ?? { ...offline, ...market, ...reader }, store, clock, notifier.route, !!reader && !full, !!full)
  const handle = createApiHandler({
    session, store, notifier, token: '', transcribe,
    source: full ? 'Personal Testnet' : reader ? 'Shared Testnet account · notification monitoring' : 'Testnet · monitoring paused',
  }, { active, ...(full ? { fullEngine: true, confirm: (p, run) => p.status !== 'PENDING' || p.simulated ? run() : full.broker.confirm(p, run) } : personal ? { supports: personalRuleSupported, templates: personalTemplates } : {}) })
  let reading: Promise<void> | undefined
  let readAt = -Infinity
  const refresh = () => {
    if ((!reader && !full) || !active()) return
    if (reading) return reading
    if (clock() - readAt < 2000) return
    readAt = clock()
    const next = session.tick().finally(() => { reading = undefined })
    reading = next
    return next
  }
  const pending = new Set<Promise<void>>()
  let closing: Promise<void> | undefined
  return {
    store, broker: full?.broker,
    async handle(req: Parameters<typeof handle>[0], res: Parameters<typeof handle>[1]) {
      if (closing || !active()) throw new HttpError(404, 'Session ended')
      const task = (async () => {
        if (req.method === 'GET' && /^\/api\/(?:state|notifications|positions|orders\/open)(?:\?|$)/.test(req.url ?? '')) await refresh()
        await handle(req,res)
      })()
      pending.add(task)
      try { await task } finally { pending.delete(task) }
    },
    close() {
      if (closing) return closing
      full?.broker.close()
      closing = Promise.allSettled([...pending, ...(reading ? [reading] : [])]).then(() => { store.close() })
      return closing
    },
  }
}
