import { encodeEngineRequest, type EngineRequest } from './engine-wire.ts'
export const PERSONAL_SYMBOL = 'BTCUSDT'
export const PERSONAL_WINDOW_MS = 3000
export const PERSONAL_SLIPPAGE = '0.50'
export const PERSONAL_MAX_QTY = '0.01'

export type PersonalSide = 'Buy' | 'Sell'
export type PersonalOperation =
  | { kind: 'engine'; request: EngineRequest }
  | { kind: 'keyInfo' | 'accountInfo' | 'instruments' | 'wallet' }
  | { kind: 'positions'; symbol: typeof PERSONAL_SYMBOL; cursor?: string }
  | { kind: 'orderByRef' | 'orderHistory'; symbol: typeof PERSONAL_SYMBOL; orderLinkId: string }
  | { kind: 'reduceOnlyMarketClose'; symbol: typeof PERSONAL_SYMBOL; side: PersonalSide; qty: string; positionIdx: 0; orderLinkId: string }

export type PersonalAuth = { apiKey: string; timestamp: number; recvWindow: number }
export type PersonalEnvelope = PersonalAuth & { payload: string; signature: string }

export const PERSONAL_PATH = {
  keyInfo: '/v5/user/query-api',
  accountInfo: '/v5/account/info',
  wallet: '/v5/account/wallet-balance',
  instruments: '/v5/market/instruments-info',
  positions: '/v5/position/list',
  orderByRef: '/v5/order/realtime',
  orderHistory: '/v5/order/history',
  reduceOnlyMarketClose: '/v5/order/create',
} as const

export function encodeOperation(op: PersonalOperation): { method: 'GET' | 'POST'; path: string; payload: string } {
  if (op.kind === 'engine') return encodeEngineRequest(op.request)
  const path = PERSONAL_PATH[op.kind]
  switch (op.kind) {
    case 'keyInfo':
    case 'accountInfo':
      return { method: 'GET', path, payload: '' }
    case 'wallet':
      return { method: 'GET', path, payload: 'accountType=UNIFIED' }
    case 'positions':
      return { method: 'GET', path, payload: new URLSearchParams({
        category: 'linear', symbol: op.symbol, limit: '50', ...(op.cursor ? { cursor: op.cursor } : {}),
      }).toString() }
    case 'instruments':
      return { method: 'GET', path, payload: 'category=linear&symbol=' + PERSONAL_SYMBOL }
    case 'orderByRef':
    case 'orderHistory':
      return { method: 'GET', path, payload: new URLSearchParams({
        category: 'linear', symbol: op.symbol, orderLinkId: op.orderLinkId,
      }).toString() }
    case 'reduceOnlyMarketClose':
      return { method: 'POST', path, payload: JSON.stringify({
        category: 'linear', symbol: op.symbol, side: op.side, orderType: 'Market', qty: op.qty,
        positionIdx: op.positionIdx, reduceOnly: true, orderLinkId: op.orderLinkId,
        slippageToleranceType: 'Percent', slippageTolerance: PERSONAL_SLIPPAGE,
      }) }
  }
}

export function signingBytes(auth: PersonalAuth, payload: string) {
  return new TextEncoder().encode(`${auth.timestamp}${auth.apiKey}${auth.recvWindow}${payload}`)
}

export const PERSONAL_REVIEW_MS = 30_000
export const PERSONAL_FRESH_MS = 5000
export const PERSONAL_BALANCE_INTERVAL_MS = 10_000
export const PERSONAL_PREFIX = '/api/v1/personal/'
export const PERSONAL_KEY_ID = /^[A-Za-z0-9_-]{8,128}$/
export const PERSONAL_ORDER_REF = /^hl-[a-f0-9]{32}$/

export type PersonalPosition = {
  symbol: typeof PERSONAL_SYMBOL; side: PersonalSide; positionIdx: 0; epoch: string; qty: string
  markPrice: string; qtyStep: string; minQty: string; maxQty: string; minNotional: string
}
export type PersonalSnapshot = {
  account: string; observedAt: number; position: PersonalPosition | null
  canTrade?: boolean; canMonitor?: boolean; canMonitorBalance?: boolean; fullEngine?: boolean
}
export type PersonalBalance = { equity: number; available: number; observedAt: number }
export type PersonalMonitorTicket = PersonalTicket & { withBalance?: true }
export type PersonalMonitorResult = { monitor: PersonalSnapshot; balance?: PersonalBalance | null; review?: PersonalReview | null }
export type PersonalReview = { id: string; orderLinkId: string; expiresAt: number; closePercent?: string; snapshot: PersonalSnapshot & { position: PersonalPosition }; rule?: { id: string; version: number; title: string; reason: string } }
export type PersonalTicket = { ticket: string; issuedAt: number }
export type PersonalReceipt = {
  id: string; proposalId: string; orderLinkId: string; requestedQty: string
  ruleTitle?: string
  status: 'DISMISSED' | 'EXPIRED' | 'SUPERSEDED' | 'AUTHORIZED' | 'VALIDATING' | 'SUBMITTING' |
    'ACKNOWLEDGED' | 'FILLED' | 'PARTIALLY_FILLED' | 'REJECTED' | 'UNKNOWN'
  terminal: boolean; filledQty: number; avgPrice: number; orderId?: string; updatedAt: number; detail: string
}

export function personalDecimal(value: unknown): value is string {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,9})(?:\.\d{1,8})?$/.test(value)
}

function decimalUnits(value: string) {
  const [whole, fraction = ''] = value.split('.')
  return BigInt(whole + fraction.padEnd(8, '0'))
}

export function validPositionSnapshot(p: PersonalPosition) {
  return !!p && p.symbol === PERSONAL_SYMBOL && p.positionIdx === 0 && (p.side === 'Buy' || p.side === 'Sell') &&
    typeof p.epoch === 'string' && /^\d{1,20}$/.test(p.epoch) &&
    [p.qty, p.markPrice, p.qtyStep, p.minQty, p.maxQty, p.minNotional].every(v => personalDecimal(v) && Number(v) > 0)
}

export function validPersonalPosition(p: PersonalPosition) {
  if (!validPositionSnapshot(p)) return false
  const qty = decimalUnits(p.qty)
  return qty <= decimalUnits(PERSONAL_MAX_QTY) && qty >= decimalUnits(p.minQty) && qty <= decimalUnits(p.maxQty) &&
    qty % decimalUnits(p.qtyStep) === 0n && qty * decimalUnits(p.markPrice) >= decimalUnits(p.minNotional) * 100_000_000n
}

export function samePersonalPosition(a: PersonalSnapshot, b: PersonalSnapshot) {
  const x = a.position
  const y = b.position
  return a.account === b.account && !!x && !!y && validPersonalPosition(x) && validPersonalPosition(y) &&
    x.symbol === y.symbol && x.positionIdx === y.positionIdx && x.epoch === y.epoch && x.side === y.side && x.qty === y.qty &&
    x.qtyStep === y.qtyStep && x.minQty === y.minQty && x.maxQty === y.maxQty && x.minNotional === y.minNotional
}

export function personalCloseQty(p: PersonalPosition, percent = '100'): string | null {
  if (!validPersonalPosition(p) || !personalDecimal(percent) || Number(percent) <= 0 || Number(percent) > 100) return null
  if (Number(percent) === 100) return p.qty
  const step = decimalUnits(p.qtyStep)
  const qty = (decimalUnits(p.qty) * decimalUnits(percent) / 10_000_000_000n / step) * step
  if (qty < decimalUnits(p.minQty) || qty > decimalUnits(p.maxQty) ||
      qty * decimalUnits(p.markPrice) < decimalUnits(p.minNotional) * 100_000_000n) return null
  const digits = qty.toString().padStart(9, '0')
  return (digits.slice(0, -8) + '.' + digits.slice(-8)).replace(/0+$/, '').replace(/\.$/, '')
}

export function validPersonalReview(review: PersonalReview) {
  return !!review?.snapshot?.position && personalCloseQty(review.snapshot.position, review.closePercent) !== null
}

export function personalClose(review: PersonalReview): PersonalOperation {
  const p = review.snapshot.position
  const qty = personalCloseQty(p, review.closePercent)
  if (qty === null) throw new Error('Invalid close quantity')
  return { kind: 'reduceOnlyMarketClose', symbol: p.symbol, positionIdx: p.positionIdx, qty,
    side: p.side === 'Buy' ? 'Sell' : 'Buy', orderLinkId: review.orderLinkId }
}

export const OWNER_API_PREFIX = '/api/v1/owner'
export type HybridMode = 'personal' | 'demo'
export type HybridLease = { token: string; resumeToken: string; generation: number; expiresAt: number; mode: HybridMode }
