import {
  PERSONAL_SYMBOL, personalDecimal, validPersonalPosition, type PersonalPosition,
} from '../../shared/personal-wire.ts'
import { HttpError } from './http.ts'
import type { Execution } from './types.ts'

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

export function verifyPersonalKey(body: unknown, key: string, uid: string, now: number) {
  const info = object(body)
  const grants = object(info.permissions)
  const contract = grants.ContractTrade
  const expires = typeof info.expiredAt === 'string' ? Date.parse(info.expiredAt) : NaN
  if (info.apiKey !== key || String(info.userID) !== uid || (typeof info.userID === 'number' && !Number.isSafeInteger(info.userID)) ||
    info.readOnly !== 0 || info.type !== 1 || info.isFixApi === true || !!info.rsaPublicKey || !Number.isFinite(expires) ||
    (expires !== 0 && expires <= now) || !Array.isArray(contract) || contract.length !== 2 ||
    !contract.includes('Order') || !contract.includes('Position') ||
    Object.entries(grants).some(([kind, values]) => !Array.isArray(values) || (kind !== 'ContractTrade' && values.length > 0))) {
    throw new HttpError(422, 'Expected the pilot UID and a Testnet HMAC key with only Contract Order and Position permissions')
  }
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
