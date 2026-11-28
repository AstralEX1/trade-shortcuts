import { createApiHandler, HttpError } from './http.ts'
import { createNotifier } from './notify.ts'
import { STARTER_RULES } from './registry.ts'
import { createSession } from './session.ts'
import type { Store } from './store.ts'
import type { Exchange } from './types.ts'

// Phase 2 exposes owner records and the editor. Exchange monitoring and confirmed
// submissions get their own account-scoped adapter in phase 3.
const paused = async (): Promise<never> => { throw new HttpError(409, 'Account monitoring is paused') }
const offline: Exchange = {
  balance: paused, positions: paused, openOrders: paused, fillsSince: paused, ticker: paused,
  kline: paused, instrument: paused, symbols: paused, slots: paused, apiKeyInfo: paused,
  setStop: paused, setTakeProfit: paused, addMargin: paused, setLeverage: paused,
  placeOrder: paused, cancelOrder: paused, order: paused,
}

export function ownerApi(store: Store, clock: () => number, active: () => boolean) {
  store.seed(STARTER_RULES)
  const notifier = createNotifier({ store, clock })
  const session = createSession(offline, store, clock, notifier.route)
  const handle = createApiHandler({ session, store, notifier, token: '', source: 'Testnet · monitoring paused' }, { active })
  return { handle, close: () => store.close() }
}
