import type { Exchange } from './types.ts'

export type HybridMarket = Pick<Exchange, 'ticker' | 'kline' | 'instrument' | 'symbols'>
export type HybridPrivateReads = Pick<Exchange, 'positions' | 'openOrders' | 'balance' | 'fillsSince'>
const FAST_MS = 2000
const BALANCE_MS = 10_000
const CANDLES_MS = 60_000
const INSTRUMENTS_MS = 30 * CANDLES_MS
const MAX_ENTRIES = 512

/** Share only within one transport and only key private results by a verified exchange account. */
export function createHybridReads(clock: () => number = Date.now) {
  type Entry = { value: Promise<unknown>; expiresAt: number; pending: boolean }
  const entries = new Map<string, Entry>()

  function read<T>(parts: readonly unknown[], ttl: number, fetch: () => Promise<T>): Promise<T> {
    const key = JSON.stringify(parts)
    const now = clock()
    const current = entries.get(key)
    if (current && (current.pending || current.expiresAt > now)) {
      return (current.value as Promise<T>).then(value => structuredClone(value))
    }
    if (entries.size >= MAX_ENTRIES) {
      for (const [id, entry] of entries) if (!entry.pending && entry.expiresAt <= now) entries.delete(id)
      if (entries.size >= MAX_ENTRIES) return Promise.reject(new Error('Hybrid read capacity exhausted'))
    }
    const entry: Entry = { value: Promise.resolve().then(fetch), expiresAt: now + ttl, pending: true }
    entries.set(key, entry)
    void entry.value.then(() => { entry.pending = false }, () => {
      if (entries.get(key) === entry) entries.delete(key)
    })
    return (entry.value as Promise<T>).then(value => structuredClone(value))
  }

  return {
    market(reader: HybridMarket): HybridMarket {
      return {
        ticker: symbol => read(['market', 'ticker', symbol], FAST_MS, () => reader.ticker(symbol)),
        kline: (symbol, source, limit) => read(['market', 'kline', symbol, source, limit], CANDLES_MS, () => reader.kline(symbol, source, limit)),
        instrument: symbol => read(['market', 'instrument', symbol], INSTRUMENTS_MS, () => reader.instrument(symbol)),
        symbols: () => read(['market', 'symbols'], INSTRUMENTS_MS, () => reader.symbols()),
      }
    },
    personalInstrument(fetch: () => Promise<unknown>): Promise<unknown> {
      return read(['market', 'personal-instrument'], FAST_MS, fetch)
    },
    account(accountId: string, reader: HybridPrivateReads): HybridPrivateReads {
      return {
        positions: () => read(['account', accountId, 'positions'], FAST_MS, () => reader.positions()),
        openOrders: () => read(['account', accountId, 'orders'], FAST_MS, () => reader.openOrders()),
        balance: () => read(['account', accountId, 'balance'], BALANCE_MS, () => reader.balance()),
        fillsSince: since => read(['account', accountId, 'fills', since], FAST_MS, () => reader.fillsSince(since)),
      }
    },
  }
}
