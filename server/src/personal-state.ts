import { isIPv4 } from 'node:net'
import {
  PERSONAL_SYMBOL, personalDecimal, validPersonalPosition, type PersonalBalance, type PersonalPosition,
} from '../../shared/personal-wire.ts'
import { HttpError } from './http.ts'
import type { Execution } from './types.ts'

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

function ipProblem(value: unknown, relayIp: string | undefined): boolean {
  if (relayIp !== undefined && !isIPv4(relayIp)) return true
  if (value === undefined) return false // The successful signed read establishes reachability from this relay.
  if (!Array.isArray(value)) return true
  if (value.length === 0 || (value.length === 1 && value[0] === '*')) return false
  return !value.every(ip => typeof ip === 'string' && isIPv4(ip)) || (relayIp !== undefined && !value.includes(relayIp))
}

export function verifyPersonalKey(body: unknown, key: string, allowedUid: string | undefined, now: number, relayIp?: string, allowReadOnly = false) {
  const info = object(body)
  const uid = typeof info.userID === 'string' || Number.isSafeInteger(info.userID) ? String(info.userID) : ''
  const grants = object(info.permissions)
  const contract = grants.ContractTrade
  const ips = info.ips
  const badIp = ipProblem(ips, relayIp)
  const readOnly = info.readOnly === 1
  const contractOk = Array.isArray(contract) && (readOnly ? allowReadOnly && contract.length === 1 && contract.includes('Position') :
    contract.length === 2 && contract.includes('Order') && contract.includes('Position'))
  const expires = typeof info.expiredAt === 'string' ? Date.parse(info.expiredAt) : NaN
  if (info.apiKey !== key || !/^[1-9][0-9]{3,19}$/.test(uid) || (allowedUid !== undefined && uid !== allowedUid) ||
    (info.readOnly !== 0 && !(allowReadOnly && readOnly)) || info.type !== 1 || (info.isFixApi !== undefined && info.isFixApi !== false) || (info.rsaPublicKey !== undefined && info.rsaPublicKey !== '') ||
    badIp || !Number.isFinite(expires) ||
    (expires !== 0 && expires <= now) || !contractOk ||
    Object.entries(grants).some(([kind, values]) => !Array.isArray(values) || (kind !== 'ContractTrade' && values.length > 0))) {
    throw new HttpError(422, badIp ? 'Use a Testnet key without IP restrictions or allow the relay IPv4 address in its Bybit IP allowlist' :
      'Use a Testnet HMAC key with only Contract Order and Position permissions')
  }
  return uid
}

export function personalPosition(account: unknown, positions: unknown, instruments: unknown): PersonalPosition | null {
  const mode = object(account)
  if ((mode.unifiedMarginStatus !== 5 && mode.unifiedMarginStatus !== 6) ||
    mode.marginMode !== 'REGULAR_MARGIN' || mode.isMasterTrader !== false) {
    throw new HttpError(422, 'The pilot requires UTA 2.0 cross margin')
  }
  const page = object(positions)
  const product = object(instruments)
  if (page.category !== 'linear' || page.nextPageCursor !== '' || !Array.isArray(page.list) || page.list.length > 1 ||
    product.category !== 'linear' || product.nextPageCursor !== '' || !Array.isArray(product.list) || product.list.length !== 1) {
    throw new HttpError(422, 'Incomplete position or instrument data')
  }
  const instrument = object(product.list[0])
  const lot = object(instrument.lotSizeFilter)
  if (instrument.symbol !== PERSONAL_SYMBOL || instrument.status !== 'Trading' || instrument.contractType !== 'LinearPerpetual' ||
    instrument.settleCoin !== 'USDT') throw new HttpError(422, 'Unsupported Testnet instrument')
  if (!page.list.length) return null
  const p = object(page.list[0])
  if (p.symbol !== PERSONAL_SYMBOL || p.positionIdx !== 0 || !personalDecimal(p.size)) {
    throw new HttpError(422, 'The pilot requires a one-way BTCUSDT position')
  }
  if (Number(p.size) === 0) return null
  const seq = typeof p.seq === 'string' || Number.isSafeInteger(p.seq) ? String(p.seq) : ''
  const position = {
    symbol: p.symbol, side: p.side, positionIdx: p.positionIdx, epoch: seq, qty: p.size, markPrice: p.markPrice,
    qtyStep: lot.qtyStep, minQty: lot.minOrderQty, maxQty: lot.maxMktOrderQty, minNotional: lot.minNotionalValue,
  } as PersonalPosition
  if (!validPersonalPosition(position)) throw new HttpError(422, 'Position size or exchange limits fall outside the pilot')
  return position
}

export function personalBalance(response: unknown, observedAt: number): PersonalBalance | null {
  const { list } = object(response)
  if (!Array.isArray(list) || list.length !== 1) return null
  const row = object(list[0])
  const { totalEquity, totalAvailableBalance } = row
  const usd = (value: unknown): value is string =>
    typeof value === 'string' && personalDecimal(value.replace(/^-/, ''))
  if (row.accountType !== 'UNIFIED' || !usd(totalEquity) || !usd(totalAvailableBalance)) return null
  return { equity: Number(totalEquity), available: Number(totalAvailableBalance), observedAt }
}

function personalOrderEvidence(execution: Execution, response: unknown) {
  const page = object(response)
  const { terms } = execution
  if (terms.type !== 'order' || page.category !== 'linear' || !Array.isArray(page.list) || page.list.length !== 1) return
  const row = object(page.list[0])
  if (row.orderLinkId !== terms.orderLinkId || row.symbol !== terms.symbol || row.side !== terms.side ||
    row.positionIdx !== terms.positionIdx || row.orderType !== 'Market' || row.reduceOnly !== true ||
    !personalDecimal(row.qty) || Number(row.qty) !== Number(terms.qty) || !personalDecimal(row.cumExecQty) ||
    !validOrderId(row.orderId) || (execution.orderId && row.orderId !== execution.orderId)) return
  const qty = Number(row.cumExecQty)
  const target = Number(terms.qty)
  const avg = personalDecimal(row.avgPrice) ? Number(row.avgPrice) : 0
  if (qty < execution.filledQty || qty > target || (qty > 0 && avg <= 0)) return
  const done = row.orderStatus === 'Cancelled' || row.orderStatus === 'PartiallyFilledCanceled' ||
    row.orderStatus === 'Rejected' || row.orderStatus === 'Deactivated'
  const status: Execution['status'] | undefined = row.orderStatus === 'Filled' && qty === target ? 'FILLED'
    : (done || row.orderStatus === 'PartiallyFilled') && qty > 0 && qty < target ? 'PARTIALLY_FILLED'
    : done && qty === 0 ? 'REJECTED'
    : row.orderStatus === 'New' && qty === 0 ? 'ACKNOWLEDGED'
    : undefined
  if (!status) return
  return { status, terminal: done || status === 'FILLED', orderId: row.orderId, filledQty: qty, avgPrice: avg,
    message: status === 'REJECTED' ? 'Bybit reports no fill' : '' }
}

export function bestPersonalOrderEvidence(execution: Execution, responses: unknown[]) {
  let best: ReturnType<typeof personalOrderEvidence>
  for (const response of responses) {
    const candidate = personalOrderEvidence(execution, response)
    if (candidate && (!best || candidate.filledQty > best.filledQty ||
      (candidate.filledQty === best.filledQty && candidate.terminal && !best.terminal))) best = candidate
  }
  return best
}

export const validOrderId = (value: unknown): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value)
