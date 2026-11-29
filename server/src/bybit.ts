import { createHmac } from 'node:crypto'
import type { Exchange, Fill, Instrument, Order, Position, Side } from './types.ts'
import type { ClosedBy } from './registry.ts'

const RECV_WINDOW = '5000'
const TIMEOUT_MS = 8000
const MARGIN_MODE_TTL_MS = 60_000
const SYMBOLS_TTL_MS = 3_600_000
const MAX_PRIVATE_PAGES = 10
const MAX_SYMBOL_PAGES = 10 // of 1000; a cursor that never ends must not loop forever
const TESTNET_HOSTS = ['api-testnet.bybit.com', 'api-demo.bybit.com']

export function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('hex')
}

/** Money safety: testnet only, so a mainnet host stops the server. */
export function assertTestnet(base: string): void {
  const url = new URL(base)
  if (!TESTNET_HOSTS.includes(url.hostname) || url.protocol !== 'https:' || url.port || url.username || url.password) {
    throw new Error('Bybit requires an HTTPS testnet or demo endpoint on the default port without user info')
  }
}

type Params = Record<string, string | number | boolean>
type Row = Record<string, string | number | boolean>

// Bybit's own server errors leave the result unknown; every other non-zero code is a clear "no".
const UNKNOWN_CODES = [10000, 10016]
/** Codes seen on testnet (110007, 110076) or documented for the key and rate checks. */
const FRIENDLY: Record<number, string> = {
  110004: 'Not enough balance', 110007: 'Not enough balance', 110012: 'Not enough balance',
  110076: 'Add margin works on isolated margin only',
  10003: 'API key is invalid', 10005: 'API key lacks this permission', 10010: 'This IP is not allowed for the API key',
  10006: 'Too many requests, try again shortly',
}
/** The exchange said no, so nothing was written and the action is safe to offer again. */
const rejected = (message: string) => Object.assign(new Error(message), { name: 'ExchangeRejected' })

// Bybit runs nothing on a rate limit (HTTP 403 "access too frequent", 429, or retCode 10006), so a resend is safe for writes too.
// The waits stay short: a card tap must still answer within the app's 4 s request timeout.
const RATE_LIMIT_WAITS_MS = [250, 750]
const RATE_LIMITED_HTTP = [403, 429]
const RATE_LIMITED_CODE = 10006

const KLINE_PATHS = { LAST: '/v5/market/kline', MARK: '/v5/market/mark-price-kline', INDEX: '/v5/market/index-price-kline' }
const PUBLIC_GET = new Set(['/v5/market/tickers', '/v5/market/instruments-info', ...Object.values(KLINE_PATHS)])

const num = (v: unknown) => Number(v) || 0
const decimalString = (v: unknown, blank = false) => typeof v === 'string' &&
  (blank && v === '' || /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(v) && Number.isFinite(Number(v)))

function validateEnginePositions(rows: Row[]) {
  for (const r of rows) {
    if (!r || !decimalString(r.size) || Number(r.size) < 0) throw new Error('Incomplete Bybit position size')
    if (Number(r.size) === 0) continue
    if (typeof r.symbol !== 'string' || !/^[A-Z0-9]{2,32}$/.test(r.symbol) ||
      (r.side !== 'Buy' && r.side !== 'Sell') || ![0, 1, 2].includes(Number(r.positionIdx)) ||
      (typeof r.positionIdx !== 'number' && typeof r.positionIdx !== 'string') || String(r.positionIdx).trim() === '' ||
      (Number(r.positionIdx) === 1 && r.side !== 'Buy') || (Number(r.positionIdx) === 2 && r.side !== 'Sell') ||
      ![r.avgPrice, r.markPrice].every(v => decimalString(v) && Number(v) > 0) ||
      !decimalString(r.unrealisedPnl) ||
      ![r.stopLoss, r.takeProfit, r.liqPrice].every(v => decimalString(v, true) && Number(v) >= 0) ||
      !decimalString(r.positionIM) || Number(r.positionIM) < 0 ||
      !decimalString(r.leverage) || Number(r.leverage) <= 0) throw new Error('Incomplete Bybit position facts')
  }
}


/** What closed a position in this execution: a liquidation, or the full or partial stop or take profit (a trailing stop is a stop). */
function closedBy(r: Row): ClosedBy | undefined {
  if (r.execType === 'BustTrade') return 'LIQUIDATION'
  const t = String(r.stopOrderType ?? '')
  return t === 'StopLoss' || t === 'PartialStopLoss' || t === 'TrailingStop' ? 'SL' : t === 'TakeProfit' || t === 'PartialTakeProfit' ? 'TP' : undefined
}
/** Rounds to a step and prints without float noise: 0.003, 60760 */
export const toStep = (v: number, step: string, round: (x: number) => number) => {
  const decimals = (step.split('.')[1] ?? '').length
  const steps = round(Number((v / Number(step)).toFixed(9))) // toFixed(9) drops noise like 2.9999999999999996
  const out = (steps * Number(step)).toFixed(decimals)
  return decimals ? out.replace(/0+$/, '').replace(/\.$/, '') : out
}

export function createBybit(o: {
  key: string; secret: string; base: string
  fetch?: typeof fetch; now?: () => number; sleep?: (ms: number) => Promise<void>
  completePrivateReads?: boolean; readOnly?: boolean
  privateCall?: (method: 'GET' | 'POST', path: string, params: Params) => Promise<unknown>
  publicInstrument?: (symbol: string) => Promise<Instrument>
}): Exchange {
  assertTestnet(o.base)
  const doFetch = o.fetch ?? fetch
  const now = o.now ?? Date.now
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  const instruments = new Map<string, Instrument>()
  let marginMode: { value: string; at: number } | null = null
  let symbolList: { names: string[]; at: number } | null = null

  async function call<T>(method: 'GET' | 'POST', path: string, params: Params): Promise<T> {
    const publicRead = method === 'GET' && PUBLIC_GET.has(path)
    if (method === 'POST' && o.readOnly) throw rejected('Bybit writes are disabled')
    if (!publicRead && o.privateCall) return await o.privateCall(method, path, params) as T
    if (!publicRead && (!o.key || !o.secret)) throw rejected('Bybit private credentials are unavailable')
    const query = method === 'GET' ? new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString() : ''
    // Built once: a resend carries the same orderLinkId, so Bybit cannot run it twice.
    const body = method === 'POST' ? JSON.stringify(params) : undefined
    for (let attempt = 0; ; attempt++) {
      const ts = String(now())
      const res = await doFetch(`${o.base}${path}${query ? `?${query}` : ''}`, {
        redirect: 'error',
        method,
        body,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        headers: {
          'Content-Type': 'application/json',
          ...(publicRead ? {} : {
            'X-BAPI-API-KEY': o.key,
            'X-BAPI-TIMESTAMP': ts,
            'X-BAPI-RECV-WINDOW': RECV_WINDOW,
            'X-BAPI-SIGN': sign(o.secret, ts + o.key + RECV_WINDOW + (body ?? query)),
          }),
        },
      })
      const json = res.ok ? ((await res.json()) as { retCode: number; retMsg: string; result: T }) : null
      const limited = RATE_LIMITED_HTTP.includes(res.status) || json?.retCode === RATE_LIMITED_CODE
      if (limited && attempt < RATE_LIMIT_WAITS_MS.length) {
        await sleep(RATE_LIMIT_WAITS_MS[attempt])
        continue
      }
      if (!json) {
        const message = `Bybit HTTP ${res.status}`
        throw RATE_LIMITED_HTTP.includes(res.status) ? rejected(message) : new Error(message)
      }
      if (json.retCode !== 0) {
        // The lens fits ~88 characters: a known code reads as a sentence, with the Bybit code last so a cut drops it first.
        const friendly = FRIENDLY[json.retCode]
        const message = friendly ? `${friendly} (Bybit ${json.retCode})` : o.completePrivateReads ? `Bybit ${json.retCode}` : `Bybit ${json.retCode}: ${json.retMsg}`
        throw UNKNOWN_CODES.includes(json.retCode) ? new Error(message) : rejected(message)
      }
      return json.result
    }
  }

  const list = async (path: string, params: Params) =>
    (await call<{ list: Row[] }>('GET', path, { category: 'linear', ...params })).list

  async function privateList(path: string, params: Params): Promise<Row[]> {
    const rows: Row[] = []
    const seen = new Set<string>()
    let cursor = ''
    do {
      const page = await call<{ list: Row[]; nextPageCursor?: string }>('GET', path, {
        category: 'linear', ...params, ...(cursor && { cursor }),
      })
      if (!Array.isArray(page?.list) || (page.nextPageCursor !== undefined && typeof page.nextPageCursor !== 'string')) {
        throw new Error('Incomplete Bybit page')
      }
      rows.push(...page.list)
      if (!o.completePrivateReads) return rows
      cursor = page.nextPageCursor ?? ''
      if (cursor && (seen.has(cursor) || seen.size + 1 >= MAX_PRIVATE_PAGES)) throw new Error('Incomplete Bybit pagination')
      seen.add(cursor)
    } while (cursor)
    return rows
  }

  async function instrument(symbol: string): Promise<Instrument> {
    if (o.publicInstrument) return o.publicInstrument(symbol)
    const cached = instruments.get(symbol)
    if (cached) return cached
    const [row] = (await list('/v5/market/instruments-info', { symbol })) as unknown as {
      priceFilter: { tickSize: string }; lotSizeFilter: { qtyStep: string; minOrderQty: string; maxMktOrderQty: string; minNotionalValue?: string }
    }[]
    if (!row) throw rejected(`Unknown symbol ${symbol}`)
    const f = row.lotSizeFilter
    const info = { tickSize: row.priceFilter.tickSize, qtyStep: f.qtyStep, minOrderQty: num(f.minOrderQty), maxMktOrderQty: num(f.maxMktOrderQty), minNotionalValue: num(f.minNotionalValue) }
    instruments.set(symbol, info)
    return info
  }

  /** A stop or take-profit price on the tick; "0" would cancel it, so it never leaves here. */
  async function tickPrice(symbol: string, price: number, what: string) {
    const out = toStep(price, (await instrument(symbol)).tickSize, Math.round)
    if (!(Number(out) > 0)) throw rejected(`Bad ${what} price`)
    return out
  }

  async function getMarginMode() {
    if (!marginMode || now() - marginMode.at > MARGIN_MODE_TTL_MS) {
      const info = await call<{ marginMode?: string }>('GET', '/v5/account/info', {})
      marginMode = { value: info.marginMode ?? '', at: now() }
    }
    return marginMode.value
  }

  return {
    async balance() {
      const [a] = (await call<{ list: (Row & { coin?: Row[] })[] }>('GET', '/v5/account/wallet-balance', { accountType: 'UNIFIED' })).list
      const numeric = (value: unknown) => typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))
      if (o.privateCall && await getMarginMode() === 'ISOLATED_MARGIN') {
        const coin = a?.coin?.find(c => c.coin === 'USDT')
        if (!coin || ![coin.equity, coin.walletBalance, coin.totalPositionIM, coin.totalOrderIM, coin.locked, coin.bonus].every(numeric) ||
          [coin.totalPositionIM, coin.totalOrderIM, coin.locked, coin.bonus].some(v => Number(v) < 0)) {
          throw new Error('Incomplete isolated USDT balance')
        }
        return { equity: Number(coin.equity), available: Math.max(0, Number(coin.walletBalance) - Number(coin.totalPositionIM) - Number(coin.totalOrderIM) - Number(coin.locked) - Number(coin.bonus)) }
      }
      if (o.completePrivateReads && ![a?.totalEquity, a?.totalAvailableBalance].every(numeric)) throw new Error('Incomplete Bybit balance')
      return { equity: num(a?.totalEquity), available: num(a?.totalAvailableBalance) }
    },

    async positions(): Promise<Position[]> {
      const rows = await privateList('/v5/position/list', { settleCoin: 'USDT', limit: 200 })
      if (o.privateCall) validateEnginePositions(rows)
      // Unified accounts set isolated margin account-wide; tradeMode stays 0 there.
      const accountIsolated = await getMarginMode() === 'ISOLATED_MARGIN'
      return rows.filter(r => num(r.size) > 0).map(r => ({
        symbol: String(r.symbol),
        side: r.side as Side,
        size: num(r.size),
        entryPrice: num(r.avgPrice),
        markPrice: num(r.markPrice),
        liqPrice: num(r.liqPrice),
        unrealisedPnl: num(r.unrealisedPnl),
        stopLoss: num(r.stopLoss),
        takeProfit: num(r.takeProfit),
        positionIM: num(r.positionIM),
        leverage: num(r.leverage),
        isolated: accountIsolated || Number(r.tradeMode) === 1,
        positionIdx: Number(r.positionIdx),
        // Not createdTime: that belongs to the position slot and stays from the symbol's first ever trade (seen live: 16 min stale
        // on a position opened 2 s ago). updatedTime moves on every open, add and stop change, so the no-stop grace counts from it.
        openedAt: num(r.updatedTime),
      }))
    },

    async openOrders(): Promise<Order[]> {
      const rows = await privateList('/v5/order/realtime', { settleCoin: 'USDT', limit: 50 })
      return rows.map(r => ({
        orderId: String(r.orderId),
        orderLinkId: String(r.orderLinkId ?? ''),
        symbol: String(r.symbol),
        side: r.side as Side,
        orderType: String(r.orderType),
        price: num(r.price),
        qty: num(r.qty),
        leavesQty: num(r.leavesQty),
        reduceOnly: r.reduceOnly === true || r.closeOnTrigger === true, // a close-on-trigger order only reduces
        stopOrderType: String(r.stopOrderType ?? ''),
        triggerBy: String(r.triggerBy ?? ''),
        triggerPrice: num(r.triggerPrice),
        positionIdx: Number(r.positionIdx),
        status: String(r.orderStatus),
        ...(num(r.createdTime) > 0 && { createdAt: num(r.createdTime) }),
      }))
    },

    async fillsSince(ms): Promise<Fill[]> {
      const endTime = now()
      const startTime = Math.max(ms, endTime - 7 * 24 * 60 * 60 * 1000)
      if (startTime > endTime) return []
      const rows: Row[] = []
      const cursors = new Set<string>()
      let cursor: string | undefined
      do {
        const page = await call<{ list: Row[]; nextPageCursor?: string }>('GET', '/v5/execution/list', {
          category: 'linear', startTime, endTime, limit: 100, ...(cursor && { cursor }),
        })
        rows.push(...page.list)
        cursor = page.nextPageCursor
        if (cursor) {
          if (cursors.has(cursor)) throw new Error('Bybit returned a repeated execution cursor')
          cursors.add(cursor)
        }
      } while (cursor)
      // Funding payments are listed too; liquidation (BustTrade) and ADL fills stay, the trader must see those.
      return rows.filter(r => r.execType !== 'Funding').map(r => ({
        id: String(r.execId), orderId: String(r.orderId), orderLinkId: String(r.orderLinkId ?? ''), symbol: String(r.symbol), side: r.side as Side,
        qty: num(r.execQty), price: num(r.execPrice), leavesQty: num(r.leavesQty), time: num(r.execTime),
        ...(closedBy(r) && { closedBy: closedBy(r) }),
      }))
    },

    async ticker(symbol) {
      const [row] = await list('/v5/market/tickers', { symbol })
      if (!row) throw rejected(`Unknown symbol ${symbol}`)
      const fundingAt = num(row.nextFundingTime)
      return {
        last: num(row.lastPrice), mark: num(row.markPrice), index: num(row.indexPrice),
        ...(fundingAt > 0 && row.fundingRate !== '' && row.fundingRate !== undefined && { funding: { ratePct: 100 * num(row.fundingRate), at: fundingAt } }),
      }
    },

    async kline(symbol, source, limit) {
      const res = await call<{ list: string[][] }>('GET', KLINE_PATHS[source], { category: 'linear', symbol, interval: '1', limit: Math.min(limit, 1000) })
      // [startTime, open, high, low, close, volume, turnover]; mark and index candles stop at close
      return res.list.map(r => ({ start: Number(r[0]), close: Number(r[4]), ...(r[5] !== undefined && { volume: Number(r[5]) }) }))
    },

    instrument,

    async symbols() {
      if (symbolList && now() - symbolList.at < SYMBOLS_TTL_MS) return symbolList.names
      const names: string[] = []
      let cursor = ''
      for (let page = 0; page < MAX_SYMBOL_PAGES; page++) {
        const r = await call<{ list: Row[]; nextPageCursor?: string }>('GET', '/v5/market/instruments-info', { category: 'linear', limit: 1000, ...(cursor && { cursor }) })
        // linear also lists USDC perpetuals and dated futures; only USDT perpetuals that trade now
        for (const x of r.list) if (x.contractType === 'LinearPerpetual' && x.quoteCoin === 'USDT' && x.status === 'Trading') names.push(String(x.symbol))
        cursor = r.nextPageCursor ?? ''
        if (!cursor) break
      }
      symbolList = { names: names.sort(), at: now() }
      return symbolList.names
    },

    async slots(symbol) {
      // Flat slots too: leverage is set per slot, and hedge mode shows as positionIdx 1 and 2.
      const rows = await privateList('/v5/position/list', { symbol })
      return rows.map(r => ({ positionIdx: Number(r.positionIdx), leverage: num(r.leverage), size: num(r.size) }))
    },

    async apiKeyInfo() {
      const r = await call<{ readOnly?: number; permissions?: Record<string, string[]> }>('GET', '/v5/user/query-api', {})
      return { readOnly: r.readOnly === 1, permissions: r.permissions ?? {} }
    },

    async setStop(symbol, positionIdx, price) {
      const stopLoss = await tickPrice(symbol, price, 'stop')
      await call('POST', '/v5/position/trading-stop', { category: 'linear', symbol, stopLoss, tpslMode: 'Full', positionIdx })
    },

    async setTakeProfit(symbol, positionIdx, price) {
      const takeProfit = await tickPrice(symbol, price, 'take profit')
      // No stopLoss field: Bybit keeps the stop as it is.
      await call('POST', '/v5/position/trading-stop', { category: 'linear', symbol, takeProfit, tpslMode: 'Full', positionIdx })
    },

    async addMargin(symbol, positionIdx, usd) {
      await call('POST', '/v5/position/add-margin', { category: 'linear', symbol, margin: String(usd), positionIdx })
    },

    async setLeverage(symbol, leverage) {
      const lev = String(leverage)
      try {
        await call('POST', '/v5/position/set-leverage', { category: 'linear', symbol, buyLeverage: lev, sellLeverage: lev })
      } catch (e) {
        if (!/\b110043\b/.test((e as Error).message)) throw e // 110043: leverage not modified, it already is
      }
    },

    async placeOrder(r) {
      // Sent exactly as authorized: "0" with reduceOnly could close the whole position.
      if (!(Number(r.qty) > 0)) throw rejected(`Bad order qty ${r.qty}`)
      const ack = await call<{ orderId: string; orderLinkId?: string }>('POST', '/v5/order/create', {
        category: 'linear', symbol: r.symbol, side: r.side, orderType: 'Market', qty: r.qty, positionIdx: r.positionIdx, reduceOnly: r.reduceOnly,
        // A resend after a rate limit is refused as a duplicate (110072) instead of opening a second order.
        orderLinkId: r.orderLinkId,
        ...(r.stopLoss ? { stopLoss: await tickPrice(r.symbol, r.stopLoss, 'stop') } : {}),
        ...(r.takeProfit ? { takeProfit: await tickPrice(r.symbol, r.takeProfit, 'take profit') } : {}),
      })
      if (o.privateCall && (!ack || typeof ack.orderId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(ack.orderId) ||
        ack.orderLinkId !== r.orderLinkId)) throw new Error('Unverified Bybit order acknowledgement')
      return { orderId: ack.orderId }
    },

    async cancelOrder(symbol, orderId) {
      const ack = await call<{ orderId?: string }>('POST', '/v5/order/cancel', { category: 'linear', symbol, orderId })
      if (o.privateCall && ack?.orderId !== orderId) throw new Error('Unverified Bybit cancellation acknowledgement')
    },

    async order(symbol, ref) {
      // realtime also lists recently closed orders (seen on testnet); history covers older ones
      for (const path of ['/v5/order/realtime', '/v5/order/history']) {
        const [r] = await list(path, { symbol, ...ref })
        if (r) return { orderId: String(r.orderId), status: String(r.orderStatus), cumExecQty: num(r.cumExecQty), avgPrice: num(r.avgPrice) }
      }
      return null
    },
  }
}
