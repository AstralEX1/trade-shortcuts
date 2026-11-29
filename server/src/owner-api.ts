import { createApiHandler, HttpError } from './http.ts'
import { createNotifier } from './notify.ts'
import { STARTER_RULES, TEMPLATES, type Template } from './registry.ts'
import { createSession } from './session.ts'
import type { Store } from './store.ts'
import { personalRuleSupported } from './personal-rules.ts'
import type { Exchange } from './types.ts'
import type { HybridMarket, HybridPrivateReads } from './hybrid-reads.ts'

const paused = async (): Promise<never> => { throw new HttpError(409, 'Account monitoring is paused') }
const offline: Exchange = {
  balance: paused, positions: paused, openOrders: paused, fillsSince: paused, ticker: paused,
  kline: paused, instrument: paused, symbols: paused, slots: paused, apiKeyInfo: paused,
  setStop: paused, setTakeProfit: paused, addMargin: paused, setLeverage: paused,
  placeOrder: paused, cancelOrder: paused, order: paused,
}

const liquidation = TEMPLATES.find(template => template.id === 'tpl_6')!
const personalTemplates: Template[] = [{
  ...liquidation, sub: 'Near liquidation · full close',
  draft: { ...liquidation.draft, action: { type: 'CLOSE_POSITION', percent: '100' } },
}]

export function ownerApi(
  store: Store, clock: () => number, active: () => boolean, market?: HybridMarket, reader?: HybridPrivateReads, personal = false,
) {
  if (!personal) store.seed(STARTER_RULES)
  const notifier = createNotifier({ store, clock })
  const session = createSession({ ...offline, ...market, ...reader }, store, clock, notifier.route, !!reader)
  const handle = createApiHandler({
    session, store, notifier, token: '',
    source: reader ? 'Shared Testnet account · notification monitoring' : 'Testnet · monitoring paused',
  }, { active, ...(personal && { supports: personalRuleSupported, templates: personalTemplates }) })
  let reading: Promise<void> | undefined
  let readAt = -Infinity
  const refresh = () => {
    if (!reader || !active()) return
    if (reading) return reading
    if (clock() - readAt < 2000) return
    readAt = clock()
    const next = session.tick().finally(() => { reading = undefined })
    reading = next
    return next
  }
  return {
    store,
    async handle(req: Parameters<typeof handle>[0], res: Parameters<typeof handle>[1]) {
      if (req.method === 'GET' && /^\/api\/(?:state|notifications|positions|orders\/open)(?:\?|$)/.test(req.url ?? '')) await refresh()
      return handle(req, res)
    },
    close() {
      if (reading) void reading.then(store.close, store.close)
      else store.close()
    },
  }
}
