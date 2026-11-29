import type { Proposal, Terms } from '../server/src/types.ts'

type Param = string | number | boolean
type Params = Record<string, Param>
export type EngineRequest = { method: 'GET' | 'POST'; path: string; params: Params }
const symbol = (v: unknown) => typeof v === 'string' && /^[A-Z0-9]{2,32}$/.test(v)
const ref = (v: unknown) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v)
const decimal = (v: unknown) => (typeof v === 'string' || typeof v === 'number') && /^(?:0|[1-9]\d{0,15})(?:\.\d{1,16})?$/.test(String(v)) && Number(v) > 0 && Number.isFinite(Number(v))
const integer = (v: unknown, max: number) => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max
const slot = (v: unknown) => v === 0 || v === 1 || v === 2
const fields = (p: Params, required: string[], optional: string[] = []) =>
  required.every(k => Object.hasOwn(p, k)) && Object.keys(p).every(k => required.includes(k) || optional.includes(k))
const linear = (p: Params) => p.category === 'linear'
const cursor = (p: Params) => p.cursor === undefined || typeof p.cursor === 'string' && p.cursor.length > 0 && p.cursor.length <= 1024
const limit = (p: Params, max: number) => p.limit === undefined || integer(p.limit, max) && Number(p.limit) > 0
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
export function validEngineRequest(value: unknown): value is EngineRequest {
  if (!isObj(value) || Object.keys(value).length !== 3 || !isObj(value.params)) return false
  const { method, path } = value
  const p = value.params as Params
  if (method === 'GET') {
    switch (path) {
      case '/v5/account/info': case '/v5/user/query-api': return fields(p, [])
      case '/v5/account/wallet-balance': return fields(p, ['accountType']) && p.accountType === 'UNIFIED'
      case '/v5/position/list': return linear(p) && fields(p, ['category'], ['symbol','settleCoin','limit','cursor']) &&
        (symbol(p.symbol) && p.settleCoin === undefined || p.symbol === undefined && p.settleCoin === 'USDT') && cursor(p) && limit(p, 200)
      case '/v5/order/realtime': case '/v5/order/history':
        if (linear(p) && fields(p, ['category','symbol'], ['orderId','orderLinkId']) && symbol(p.symbol) &&
          (ref(p.orderId) && p.orderLinkId === undefined || p.orderId === undefined && ref(p.orderLinkId))) return true
        return path === '/v5/order/realtime' && linear(p) && fields(p, ['category','settleCoin'], ['limit','cursor']) &&
          p.settleCoin === 'USDT' && cursor(p) && limit(p, 50)
      case '/v5/execution/list': return linear(p) && fields(p, ['category','startTime','endTime','limit'], ['cursor']) &&
        integer(p.startTime, Number.MAX_SAFE_INTEGER) && integer(p.endTime, Number.MAX_SAFE_INTEGER) &&
        Number(p.endTime) >= Number(p.startTime) && Number(p.endTime) - Number(p.startTime) <= 7 * 86400000 && limit(p, 100) && cursor(p)
      default: return false
    }
  }
  if (method !== 'POST' || !linear(p) || !symbol(p.symbol)) return false
  switch (path) {
    case '/v5/order/create': return fields(p, ['category','symbol','side','orderType','qty','positionIdx','reduceOnly','orderLinkId'], ['stopLoss','takeProfit']) &&
      (p.side === 'Buy' || p.side === 'Sell') && p.orderType === 'Market' && decimal(p.qty) && slot(p.positionIdx) &&
      typeof p.reduceOnly === 'boolean' && ref(p.orderLinkId) && String(p.orderLinkId).length <= 36 &&
      (p.stopLoss === undefined || !p.reduceOnly && decimal(p.stopLoss)) && (p.takeProfit === undefined || !p.reduceOnly && decimal(p.takeProfit))
    case '/v5/position/trading-stop': return fields(p, ['category','symbol','positionIdx','tpslMode'], ['stopLoss','takeProfit']) && slot(p.positionIdx) &&
      p.tpslMode === 'Full' && (decimal(p.stopLoss) && p.takeProfit === undefined || p.stopLoss === undefined && decimal(p.takeProfit))
    case '/v5/position/add-margin': return fields(p, ['category','symbol','positionIdx','margin']) && slot(p.positionIdx) && decimal(p.margin)
    case '/v5/position/set-leverage': return fields(p, ['category','symbol','buyLeverage','sellLeverage']) &&
      decimal(p.buyLeverage) && decimal(p.sellLeverage) && Number(p.buyLeverage) === Number(p.sellLeverage)
    case '/v5/order/cancel': return fields(p, ['category','symbol','orderId']) && ref(p.orderId)
    default: return false
  }
}

export function encodeEngineRequest(r: EngineRequest): { method: 'GET' | 'POST'; path: string; payload: string } {
  if (!validEngineRequest(r)) throw new Error('Invalid engine operation')
  const params = { ...r.params, ...(r.path === '/v5/order/create' && r.method === 'POST' && r.params.stopLoss === undefined && r.params.takeProfit === undefined && { slippageToleranceType: 'Percent', slippageTolerance: '0.50' }) }
  const ordered = Object.fromEntries(Object.entries(params).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0))
  return { method: r.method, path: r.path, payload: r.method === 'GET' ? new URLSearchParams(Object.entries(ordered).map(([k,v])=>[k,String(v)])).toString() : JSON.stringify(ordered) }
}
const post = (path: string, params: Params): EngineRequest => ({ method: 'POST', path, params: { category: 'linear', ...params } })
export function engineWrites(p: Pick<Proposal, 'terms' | 'targetKey' | 'picks' | 'simulated'>): EngineRequest[] {
  if (p.picks || p.simulated) return []
  const t: Terms = p.terms
  if (t.type === 'notify') return []
  const base = { symbol: t.symbol }
  switch (t.type) {
    case 'order': return [
      ...(!t.reduceOnly && p.targetKey === 'sym:' + t.symbol && t.leverage ? [post('/v5/position/set-leverage', { ...base, buyLeverage: String(t.leverage), sellLeverage: String(t.leverage) })] : []),
      post('/v5/order/create', { ...base, side: t.side, orderType: 'Market', qty: t.qty, positionIdx: t.positionIdx, reduceOnly: t.reduceOnly, orderLinkId: t.orderLinkId,
        ...(t.stopLoss !== undefined && { stopLoss: String(t.stopLoss) }), ...(t.takeProfit !== undefined && { takeProfit: String(t.takeProfit) }) }),
    ]
    case 'setStop': return [post('/v5/position/trading-stop', { ...base, positionIdx: t.positionIdx, stopLoss: String(t.price), tpslMode: 'Full' })]
    case 'setTakeProfit': return [post('/v5/position/trading-stop', { ...base, positionIdx: t.positionIdx, takeProfit: String(t.price), tpslMode: 'Full' })]
    case 'addMargin': return [post('/v5/position/add-margin', { ...base, positionIdx: t.positionIdx, margin: String(t.usd) })]
    case 'cancel': return [post('/v5/order/cancel', { ...base, orderId: t.orderId })]
  }
}
const normalizeDecimal = (v: Param) => String(v).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '')
const numeric = new Set(['qty','stopLoss','takeProfit','margin','buyLeverage','sellLeverage'])
export function sameEngineWrite(a: EngineRequest, b: EngineRequest) {
  return validEngineRequest(a) && validEngineRequest(b) && a.method === 'POST' && b.method === 'POST' && a.path === b.path &&
    Object.keys(a.params).length === Object.keys(b.params).length &&
    Object.entries(a.params).every(([k,v]) => Object.hasOwn(b.params,k) && (numeric.has(k) ? normalizeDecimal(v) === normalizeDecimal(b.params[k]) : v === b.params[k]))
}
export type EngineJob = { id: string; request: EngineRequest; issuedAt: number; expiresAt: number; proposalId?: string }
