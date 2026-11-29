import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import {
  PERSONAL_BALANCE_INTERVAL_MS, PERSONAL_FRESH_MS, personalDecimal, PERSONAL_KEY_ID, PERSONAL_ORDER_REF, PERSONAL_PREFIX, PERSONAL_REVIEW_MS, PERSONAL_SYMBOL, PERSONAL_WINDOW_MS,
  encodeOperation, personalClose, personalCloseQty, samePersonalPosition, validPersonalPosition,
  OWNER_API_PREFIX, type PersonalEnvelope, type PersonalMonitorResult, type PersonalOperation, type PersonalReceipt, type PersonalReview, type PersonalSnapshot,
} from '../../shared/personal-wire.ts'
import { closeProposal, saveExecutionOutcome } from './execute.ts'
import { HttpError, readBody, send, type Transcribe } from './http.ts'
import { createPersonalBybit, PersonalBybitError, PersonalRequestNotSent, type PersonalRequest } from './personal-bybit.ts'
import { bestPersonalOrderEvidence, personalBalance, personalPosition, validOrderId, verifyPersonalKey } from './personal-state.ts'
import { ownerApi } from './owner-api.ts'
import { createEngineBroker } from './engine-broker.ts'
import { createBybit } from './bybit.ts'
import { validEngineRequest } from '../../shared/engine-wire.ts'
import { evaluatePersonalRules, personalRuleMatches, personalRuleSupported, personalRuleTarget, personalRiskFacts, type PersonalRiskFacts } from './personal-rules.ts'
import type { createStore } from './store.ts'
import type { Execution, Proposal } from './types.ts'
import type { DemoSigner } from './demo-snapshot.ts'
import { createHybridReads, type HybridMarket, type HybridPrivateReads } from './hybrid-reads.ts'

type Body = Record<string, unknown>
type Ticket = {
  id: string; owner: string; keyDigest: string; at: number; operations: PersonalOperation[]
  purpose: 'connect' | 'monitor' | 'review' | 'validate' | 'reconcile' | 'recover'; proposalId?: string; used?: boolean; replace?: boolean
}
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const isToken = /^[A-Za-z0-9_-]{43}$/
const ticketMs = 8000
const DEMO_COOLDOWN_MS = 60_000
const DEMO_RECOVERY_RETRY_MS = 5000
const DEMO_CLOSE_TITLE = 'Shared Testnet close'
const missing = () => new HttpError(404, 'Personal session or record not found')
const changed = () => new HttpError(409, 'Review changed or expired. Request a new review.')
const bad = () => new HttpError(400, 'Invalid Personal request')
const boundedId = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9-]{36}$/.test(v)
const isBody = (v: unknown): v is Body => !!v && typeof v === 'object' && !Array.isArray(v)
const fields = (body: Body, ...names: string[]) => {
  if (Object.keys(body).length !== names.length || names.some(n => !Object.hasOwn(body, n))) throw bad()
}
const walletOp = { kind: 'wallet' } as const
const positionOps = [{ kind: 'accountInfo' }, { kind: 'positions', symbol: PERSONAL_SYMBOL }] as const
const terminal = (e: Execution) => e.terminal === true || e.status === 'FILLED' || e.status === 'REJECTED' || e.status === 'PARTIALLY_FILLED_CANCELLED'
const reconcilable = (e: Execution) =>
  !terminal(e) && (e.status === 'ACKNOWLEDGED' || e.status === 'PARTIALLY_FILLED' || e.status === 'UNKNOWN')

function reconciliationOps(orderLinkId: string): PersonalOperation[] {
  const ref = { symbol: PERSONAL_SYMBOL, orderLinkId } as const
  return [{ kind: 'orderByRef', ...ref }, { kind: 'orderHistory', ...ref }]
}

export function createPersonalServer(o: {
  store: ReturnType<typeof createStore>; uid?: string; clock?: () => number
  demoSnapshot?: () => Promise<PersonalSnapshot>
  demoSigner?: DemoSigner
  demoWritesEnabled?: () => boolean
  personalWritesEnabled?: () => boolean
  market?: HybridMarket
  demoReader?: HybridPrivateReads
  ownerStore?: (owner: string) => ReturnType<typeof createStore>
  relayIp?: string; fullEngine?: boolean; transcribe?: Transcribe
  transmit?: (request: PersonalRequest) => Promise<Response>
}) {
  const { store, uid, clock = Date.now } = o
  if (uid !== undefined && !/^[1-9][0-9]{3,19}$/.test(uid)) throw new Error('Set the pilot Testnet UID')
  const journal = store.openPersonalJournal(uid)
  const exchange = createPersonalBybit(o.transmit)
  const demoWritesEnabled = o.demoWritesEnabled ?? (() => true)
  const personalWritesEnabled = o.personalWritesEnabled ?? (() => true)
  const demoPaused = () => new HttpError(409, 'Shared Testnet trading is paused')
  const reads = createHybridReads(clock)
  const loadInstrument = () => exchange({ kind: 'instruments' })
  const market = o.market && reads.market(o.market)
  const owners = new Map<string, ReturnType<typeof ownerApi>>()
  const ipAdmissions = new Map<string, number>()
  const tickets = new Map<string, Ticket>()
  const nextMonitorAt = new Map<string, number>()
  const nextBalanceAt = new Map<string, number>()
  const monitorInFlight = new Set<string>()
  const personalMonitoring = !!o.market && !!o.ownerStore
  const fullEngine = !!o.fullEngine && !!o.ownerStore
  const reviews = new Map<string, PersonalReview>()
  const fresh = new Map<string, { at: number; keyDigest: string }>()
  let budgetSince = clock()
  let admissions = 0
  const budgets = new Map<string, typeof perOwner>()
  const perOwner = { browse: 180, monitor: 80, review: 60, reconcile: 90, engine: 600, voice: 8 }
  const perRelay = { browse: 100, monitor: 80, review: 48, reconcile: 48, engine: 240, voice: 4 }
  let burstSince = clock()
  let burst = { browse: 0, monitor: 0, review: 0, reconcile: 0, engine: 0, voice: 0 }
  let demoRead: ReturnType<DemoSigner['read']> | undefined
  let nextDemoRead = 0
  let demoRecovery: { id: string; nextAt: number } | undefined

  function save(e: Execution, patch: Partial<Execution>) {
    const next = { ...e, ...patch, updatedAt: clock() }
    saveExecutionOutcome(store, next)
    return next
  }
  for (const e of store.openExecutions()) {
    if (e.status === 'SUBMITTING') save(e, { status: 'UNKNOWN', message: 'Relay restarted during submission' })
    if (e.status === 'AUTHORIZED' || e.status === 'VALIDATING') save(e, { status: 'REJECTED', message: 'Review expired on restart' })
  }

  function charge(owner: string, lane: keyof typeof perOwner) {
    const now = clock()
    if (now - burstSince >= 5000) {
      burstSince = now
      burst = { browse: 0, monitor: 0, review: 0, reconcile: 0, engine: 0, voice: 0 }
    }
    const budget = budgets.get(owner) ?? { browse: 0, monitor: 0, review: 0, reconcile: 0, engine: 0, voice: 0 }
    budgets.set(owner, budget)
    if (budget[lane] >= perOwner[lane] || burst[lane] >= perRelay[lane]) {
      throw new HttpError(429, 'Session request budget exhausted')
    }
    ++budget[lane]
    ++burst[lane]
  }

  function issue(spec: Omit<Ticket, 'id' | 'at'>) {
    const now = clock()
    for (const [id, t] of tickets) {
      if (t.at + ticketMs <= now || (t.owner === spec.owner && t.purpose === spec.purpose)) tickets.delete(id)
      else if (spec.purpose === 'connect' && t.purpose === 'connect' && t.keyDigest === spec.keyDigest) {
        throw new HttpError(429, 'A connection attempt is already active')
      }
    }
    const t = { ...spec, id: randomUUID(), at: now }
    tickets.set(t.id, t)
    return { ticket: t.id, issuedAt: now }
  }

  function requireProposal(owner: string, id: unknown) {
    const p = boundedId(id) ? store.proposal(id) : null
    if (!p || p.shortcutId !== owner) throw missing()
    return p
  }

  function receipt(p: Proposal, e = store.executionByProposal(p.id)): PersonalReceipt {
    if (p.terms.type !== 'order') throw missing()
    let status = e?.status ?? p.status
    if (!e && status === 'PENDING' && p.expiresAt <= clock()) status = 'EXPIRED'
    if (status === 'PENDING' || status === 'APPLIED' || status === 'SIMULATED') throw missing()
    return {
      id: e?.id ?? p.id, proposalId: p.id, orderLinkId: p.terms.orderLinkId, requestedQty: p.terms.qty, ruleTitle: p.title, status: status === 'PARTIALLY_FILLED_CANCELLED' ? 'PARTIALLY_FILLED' : status,
      terminal: e ? terminal(e) : true, filledQty: e?.filledQty ?? 0, avgPrice: e?.avgPrice ?? 0,
      ...(e?.orderId && { orderId: e.orderId }), updatedAt: e?.updatedAt ?? p.createdAt,
      detail: e?.message ?? '',
    }
  }

  function authorizeEnvelope(raw: unknown, operation: PersonalOperation, keyDigest: string, minAt?: number) {
    if (!isBody(raw)) throw bad()
    fields(raw, 'apiKey', 'timestamp', 'recvWindow', 'payload', 'signature')
    if (typeof raw.apiKey !== 'string' || !PERSONAL_KEY_ID.test(raw.apiKey) || sha(raw.apiKey) !== keyDigest ||
      raw.recvWindow !== PERSONAL_WINDOW_MS || typeof raw.signature !== 'string' || !/^[0-9a-f]{64}$/.test(raw.signature) ||
      raw.payload !== encodeOperation(operation).payload || !Number.isSafeInteger(raw.timestamp)) throw bad()
    const env = raw as PersonalEnvelope
    if (minAt !== undefined) {
      const now = clock()
      if (env.timestamp < minAt || env.timestamp <= now - PERSONAL_WINDOW_MS || env.timestamp > now + 500) throw changed()
    }
    return env
  }
  const consume = (envs: PersonalEnvelope[]) => journal.consume(
    envs.map(env => sha(JSON.stringify([env.apiKey, env.timestamp, env.recvWindow, env.payload, env.signature]))),
    clock() + PERSONAL_WINDOW_MS + 501,
  )

  function expireUnsent() {
    const now = clock()
    for (const [id, review] of reviews) if (review.expiresAt <= now) reviews.delete(id)
    for (const [id, validation] of fresh) if (validation.at + PERSONAL_FRESH_MS <= now) fresh.delete(id)
    for (const e of store.openExecutions()) {
      if ((e.status === 'AUTHORIZED' || e.status === 'VALIDATING') && (store.proposal(e.proposalId)?.expiresAt ?? 0) <= now) {
        save(e, { status: 'REJECTED', message: 'Review expired before submission' })
      }
    }
  }

  function makeReview(owner: string, accountId: string, snapshot: PersonalSnapshot, rule?: PersonalReview['rule'], closePercent?: string) {
    if (!snapshot.position || !validPersonalPosition(snapshot.position)) {
      throw new HttpError(422, 'A one-way BTCUSDT position within the Testnet size cap is required')
    }
    if (personalCloseQty(snapshot.position, closePercent) === null) throw new HttpError(422, 'Close quantity is below the exchange minimum or outside limits')
    if (store.openExecutions().some(e => e.exchangeAccountId === accountId && !terminal(e))) throw new HttpError(409, 'Resolve the previous execution in History first')
    for (const [id] of reviews) {
      const before = store.proposal(id)
      if (before?.shortcutId === owner) {
        closeProposal(store, before, 'SUPERSEDED', 'Replaced by a new review')
        reviews.delete(id)
      }
    }
    const id = randomUUID()
    const review: PersonalReview = { id, orderLinkId: 'hl-' + randomBytes(16).toString('hex'), expiresAt: clock() + PERSONAL_REVIEW_MS, ...(rule && { rule }), ...(closePercent !== undefined && { closePercent }),
      snapshot: { ...snapshot, position: snapshot.position } }
    const p = snapshot.position
    const order = personalClose(review)
    if (order.kind !== 'reduceOnlyMarketClose') throw bad()
    store.transaction(() => {
      store.saveAlert({
        id, shortcutId: owner, version: 1, targetKey: p.symbol + ':0:' + p.epoch,
        target: p.symbol, title: rule?.title ?? (snapshot.canTrade ? DEMO_CLOSE_TITLE : 'Personal Testnet close'), actionType: 'CLOSE_POSITION', reason: rule?.reason ?? 'Manual review',
        matched: [], priority: 'NORMAL', simulated: false, delivery: { glasses: true, phone: true }, channels: ['glasses'],
        status: 'Waiting for confirmation', createdAt: clock(),
      })
      store.saveProposal({
        id, exchangeAccountId: accountId, key: id, alertId: id, shortcutId: owner, version: 1, targetKey: p.symbol + ':0:' + p.epoch, epoch: p.epoch,
        title: rule?.title ?? (snapshot.canTrade ? DEMO_CLOSE_TITLE : 'Personal Testnet close'), detail: '', question: '', who: p.symbol, why: rule?.reason ?? 'Manual review',
        terms: { type: 'order', symbol: order.symbol, positionIdx: order.positionIdx, qty: order.qty, side: order.side,
          reduceOnly: true, orderLinkId: order.orderLinkId },
        status: 'PENDING', priority: 'NORMAL', simulated: false, createdAt: clock(), expiresAt: review.expiresAt,
      })
    })
    reviews.set(id, review)
    return review
  }

  function ownerRuntime(digest: string) {
    const session = journal.session(digest)
    if (!session?.keyDigest || !session.accountId || !o.ownerStore) throw missing()
    let api = owners.get(digest)
    if (!api) {
      const privateReads = session.mode === 'demo' && o.demoReader ? reads.account(session.accountId, o.demoReader) : undefined
      const reader = privateReads && { ...privateReads, fillsSince: async (at: number) =>
        (await privateReads.fillsSince(at)).filter(fill => journal.ownsOrderReference(session.owner, fill.orderLinkId)) }
      const active = () => journal.session(digest)?.keyDigest === session.keyDigest
      const full = fullEngine && session.mode === 'personal' ? (() => {
        const broker = createEngineBroker({ clock, active, async dispatch(job, raw, stillActive) {
          if (!validEngineRequest(job.request)) throw bad()
          const operation = { kind: 'engine', request: job.request } as const
          const envelope = authorizeEnvelope(raw, operation, session.keyDigest!, job.issuedAt)
          if (!consume([envelope])) throw changed()
          const canSend = () => stillActive() && (job.request.method === 'GET' || personalWritesEnabled())
          if (!canSend()) throw Object.assign(new Error('Personal Testnet trading is paused or review ended'), { name: 'ExchangeRejected' })
          try { return await exchange(operation, envelope, job.expiresAt, canSend) }
          catch (error) {
            if (error instanceof PersonalRequestNotSent || error instanceof PersonalBybitError && ![10000,10014,10016,110072,110079].includes(error.code)) {
              throw Object.assign(new Error(error.message), { name: 'ExchangeRejected' })
            }
            throw error
          }
        } })
        const adapter = createBybit({ base: 'https://api-testnet.bybit.com', key: '', secret: '', completePrivateReads: true,
          privateCall: (method, path, params) => broker.request({ method, path, params }), publicInstrument: market?.instrument, now: clock })
        return { broker, exchange: { ...adapter, ...market } }
      })() : undefined
      api = ownerApi(o.ownerStore(full ? 'account-' + sha(session.accountId) : session.owner), clock, active, market, reader, session.mode === 'personal', full, o.transcribe)
      owners.set(digest, api)
    }
    return api
  }

  function liveRule(review: PersonalReview, digest: string) {
    if (!review.rule) return null
    const owner = ownerRuntime(digest).store
    const rule = owner.getShortcut(review.rule.id)
    return rule?.enabled && rule.version === review.rule.version && personalRuleSupported(rule) &&
      owner.settings().notifications.glasses ? rule : null
  }

  function automaticReview(owner: string, accountId: string, digest: string, snapshot: PersonalSnapshot, liqPrice: number | null, risk: PersonalRiskFacts) {
    const rules = ownerRuntime(digest).store
    const target = personalRuleTarget(rules, snapshot)
    for (const card of reviews.values()) {
      const pending = store.proposal(card.id)
      if (pending?.shortcutId !== owner || pending.status !== 'PENDING') continue
      if (!card.rule) return null
      const rule = liveRule(card, digest)
      if (rule && samePersonalPosition(card.snapshot, snapshot) && personalRuleMatches(rule, snapshot, liqPrice, clock(), risk)) return card
      closeProposal(store, pending, 'SUPERSEDED', 'Rule terms changed')
      reviews.delete(card.id)
    }
    if (!target || store.openExecutions().some(e => e.exchangeAccountId === accountId && !terminal(e))) return null
    let created: PersonalReview | null = null
    evaluatePersonalRules(rules, snapshot, target, liqPrice, clock(), (rule, reason) => {
      if (rule.action.type !== 'CLOSE_POSITION') return
      created = makeReview(owner, accountId, snapshot, {
        id: rule.id, version: rule.version, title: rule.name ?? 'Close position', reason,
      }, rule.action.percent)
    }, risk)
    return created
  }

  async function read(t: Ticket, body: unknown, tokenDigest: string) {
    if (t.used || t.at + ticketMs <= clock()) throw changed()
    if (!Array.isArray(body) || body.length !== t.operations.length) throw bad()
    const envs = t.operations.map((op, i) => authorizeEnvelope(body[i], op, t.keyDigest, t.at))
    const monitorAccount = t.purpose === 'monitor' ? journal.session(tokenDigest)?.accountId : null
    const wantsBalance = t.operations.at(-1)?.kind === 'wallet'
    if (t.purpose === 'monitor' && !monitorAccount) throw missing()
    if (monitorAccount && monitorInFlight.has(monitorAccount)) throw new HttpError(429, 'Private read cycle is already running')
    const at = clock()
    if (monitorAccount && wantsBalance && at < (nextBalanceAt.get(monitorAccount) ?? -Infinity)) throw changed()
    charge(t.owner, t.purpose === 'monitor' ? 'monitor' :
      t.purpose === 'reconcile' || t.purpose === 'recover' ? 'reconcile' : 'review')
    if (!consume(envs)) throw changed()
    t.used = true
    if (monitorAccount) {
      monitorInFlight.add(monitorAccount)
      if (wantsBalance) nextBalanceAt.set(monitorAccount, at + PERSONAL_BALANCE_INTERVAL_MS)
    }
    try {
      if (t.purpose === 'reconcile' || t.purpose === 'recover') {
        const recovering = t.purpose === 'recover'
        const p = t.proposalId ? store.proposal(t.proposalId) : null
        if (!p || (recovering ? journal.ownerActive(p.shortcutId) : p.shortcutId !== t.owner)) throw missing()
        const results = await Promise.allSettled(t.operations.map((op, i) => exchange(op, envs[i])))
        if (journal.session(tokenDigest)?.keyDigest !== t.keyDigest) throw missing()
        let e = store.executionByProposal(p.id)
        if (!e) throw missing()
        if (reconcilable(e)) {
          const found = bestPersonalOrderEvidence(e, results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []))
          if (found) e = save(e, found)
        }
        return recovering ? { recovered: terminal(e) } : { receipt: receipt(p, e) }
      }
      const connect = t.purpose === 'connect'
      let verifiedUid: string | undefined
      if (connect) {
        const metadata = await exchange({ kind: 'keyInfo' }, envs[0])
        verifiedUid = verifyPersonalKey(metadata, envs[0].apiKey, uid, clock(), o.relayIp)
        const bound = journal.session(tokenDigest)
        if (tickets.get(t.id) !== t || bound?.owner !== t.owner) throw changed()
        if (bound.accountId && bound.accountId !== 'testnet:' + verifiedUid) {
          throw new HttpError(409, 'Disconnect before switching Testnet accounts')
        }
        envs.shift()
        if (fullEngine) {
          const account = await exchange({ kind: 'accountInfo' }, envs[0])
          if (!isBody(account) || (account.unifiedMarginStatus !== 5 && account.unifiedMarginStatus !== 6) ||
            !['REGULAR_MARGIN','ISOLATED_MARGIN'].includes(String(account.marginMode)) || account.isMasterTrader !== false) {
            throw new HttpError(422, 'Use a supported UTA 2.0 Testnet account')
          }
          const accountId = 'testnet:' + verifiedUid
          if (store.openExecutions().some(e => e.exchangeAccountId === accountId && !terminal(e))) throw new HttpError(409, 'Resolve the previous pilot execution before switching engines')
          if (tickets.get(t.id) !== t || journal.session(tokenDigest)?.owner !== t.owner || clock() - at >= PERSONAL_FRESH_MS) throw changed()
          store.transaction(() => {
            const previous = journal.personalSigner(accountId)
            if (previous && previous !== t.owner && t.replace) { disarm(previous); journal.revoke(previous) }
            if (!journal.bind(t.owner, bound.generation, accountId, t.keyDigest, 'personal')) throw new HttpError(409, 'This Testnet account has an active signer or is reserved for Demo')
          })
          return { connection: { account: '…' + accountId.slice(-4), observedAt: at, position: null, fullEngine: true } satisfies PersonalSnapshot }
        }
      }
      const active = monitorAccount ? () => tickets.get(t.id) === t && journal.session(tokenDigest)?.keyDigest === t.keyDigest : undefined
      const walletRead = wantsBalance
        ? exchange(walletOp, envs[positionOps.length], Infinity, active).then(value => personalBalance(value, at), () => null)
        : Promise.resolve(undefined)
      const [account, positions, instruments, wallet] = await Promise.allSettled([
        exchange(positionOps[0], envs[0], Infinity, active),
        exchange(positionOps[1], envs[1], Infinity, active),
        monitorAccount ? reads.personalInstrument(loadInstrument) : loadInstrument(),
        walletRead,
      ])
      if (account.status === 'rejected') throw account.reason
      if (positions.status === 'rejected') throw positions.reason
      if (instruments.status === 'rejected') throw instruments.reason
      const session = journal.session(tokenDigest)
      if (session?.owner !== t.owner || (!connect && session.keyDigest !== t.keyDigest)) throw missing()
      if (clock() - at >= PERSONAL_FRESH_MS || tickets.get(t.id) !== t) throw changed()
      const accountId = verifiedUid ? 'testnet:' + verifiedUid : session.accountId
      if (!accountId) throw missing()
      const snapshot: PersonalSnapshot = { account: '…' + accountId.slice(-4), observedAt: at,
        position: personalPosition(account.value, positions.value, instruments.value), ...(personalMonitoring && { canMonitor: true, canMonitorBalance: true }) }
      if (t.purpose === 'connect') {
        store.transaction(() => {
          const previous = journal.personalSigner(accountId)
          if (previous && previous !== t.owner && t.replace) {
            disarm(previous)
            journal.revoke(previous)
          }
          if (session.keyDigest || !journal.bind(t.owner, session.generation, accountId, t.keyDigest, 'personal')) {
            throw new HttpError(409, 'This Testnet account already has an active signer')
          }
        })
        return { connection: snapshot }
      }
      const rawPosition = (positions.value as { list: Body[] }).list[0]
      const risk = personalRiskFacts(rawPosition)
      const liqPrice = personalDecimal(rawPosition?.liqPrice) && Number(rawPosition.liqPrice) > 0 ? Number(rawPosition.liqPrice) : null
      if (t.purpose === 'monitor') return {
        monitor: snapshot, review: automaticReview(t.owner, accountId, tokenDigest, snapshot, liqPrice, risk), ...(wantsBalance && { balance: wallet.status === 'fulfilled' ? wallet.value ?? null : null }),
      } satisfies PersonalMonitorResult
      if (t.purpose === 'review') return { review: makeReview(t.owner, accountId, snapshot) }
      const p = requireProposal(t.owner, t.proposalId)
      const card = reviews.get(p.id)
      const e = store.executionByProposal(p.id)
      if (!card || card.expiresAt <= clock() || e?.status !== 'VALIDATING' ||
        !samePersonalPosition(card.snapshot, snapshot)) throw changed()
      if (card.rule) {
        const rule = liveRule(card, tokenDigest)
        if (!rule || !personalRuleMatches(rule, snapshot, liqPrice, clock(), risk)) throw changed()
      }
      fresh.set(p.id, { at, keyDigest: t.keyDigest })
      return { evidence: snapshot }
    } catch (error) {
      if (t.purpose === 'validate') {
        const e = store.executionByProposal(t.proposalId!)
        if (e?.status === 'VALIDATING') save(e, { status: 'REJECTED', message: 'Fresh position could not be verified' })
      }
      if (error instanceof HttpError) throw error
      if (error instanceof PersonalBybitError && error.code === 10010) {
        throw new HttpError(422, 'Check the Testnet key IP allowlist' + (o.relayIp ? ' for ' + o.relayIp : ''))
      }
      throw new HttpError(422, error instanceof PersonalBybitError ? error.message : 'Bybit Testnet read could not be verified')
    } finally {
      if (t.purpose === 'connect') tickets.delete(t.id)
      if (monitorAccount) monitorInFlight.delete(monitorAccount)
    }
  }

  function reserve(p: Proposal, mode: 'demo' | 'personal' = 'personal') {
    if (p.status !== 'PENDING' || !reviews.has(p.id) || p.expiresAt <= clock()) throw changed()
    return store.transaction(() => {
      if (store.openExecutions().some(other => other.exchangeAccountId === p.exchangeAccountId && !terminal(other))) {
        throw new HttpError(409, 'Another execution is unresolved')
      }
      const execution: Execution = { id: randomUUID(), exchangeAccountId: p.exchangeAccountId, proposalId: p.id,
        idempotencyKey: mode + ':' + p.id, status: 'VALIDATING', message: '', terms: p.terms, filledQty: 0,
        avgPrice: 0, createdAt: clock(), updatedAt: clock() }
      store.saveProposal({ ...p, status: 'AUTHORIZED' })
      saveExecutionOutcome(store, execution)
      return execution
    })
  }

  async function dispatch(p: Proposal, e: Execution, sendOrder: () => Promise<unknown>) {
    let result: Execution
    try {
      const ack = await sendOrder()
      if (p.terms.type !== 'order' || !isBody(ack) || ack.orderLinkId !== p.terms.orderLinkId || !validOrderId(ack.orderId)) throw new Error()
      result = save(e, { status: 'ACKNOWLEDGED', orderId: ack.orderId })
    } catch (error) {
      // A stopped pre-send or definitive exchange rejection is terminal. A transport loss needs readback.
      const rejected = error instanceof PersonalRequestNotSent || error instanceof PersonalBybitError && [10001, 10003, 10004, 10005, 10010, 110017].includes(error.code)
      result = save(e, rejected ? { status: 'REJECTED', message: error.message } :
        { status: 'UNKNOWN', message: 'Submission outcome unknown. Check Bybit and reconcile from History.' })
    }
    return { receipt: receipt(p, result) }
  }

  async function demoConfirm(signer: DemoSigner, p: Proposal, accountId: string, active: () => boolean) {
    const existing = store.executionByProposal(p.id)
    if (existing) return { receipt: receipt(p, existing) }
    if (!demoWritesEnabled()) {
      closeProposal(store, p, 'SUPERSEDED', 'Shared Testnet trading is paused')
      reviews.delete(p.id)
      throw demoPaused()
    }
    const canSend = () => active() && demoWritesEnabled()
    const e = reserve(p, 'demo')
    const card = reviews.get(p.id)!
    const before = clock()
    const verified = await signer.read().catch(() => null)
    const pending = store.execution(e.id)
    if (!pending || pending.status !== 'VALIDATING') return { receipt: receipt(p, pending) }
    if (!canSend() || !verified?.writable || verified.accountId !== accountId ||
      verified.snapshot.observedAt < before || !samePersonalPosition(card.snapshot, verified.snapshot)) {
      return { receipt: receipt(p, save(e, { status: 'REJECTED', message: 'Could not verify the reviewed Testnet position' })) }
    }
    const deadline = Math.min(verified.snapshot.observedAt + PERSONAL_FRESH_MS, p.expiresAt)
    if (deadline <= clock()) return { receipt: receipt(p, save(e, { status: 'REJECTED', message: 'Demo review expired' })) }
    const sending = store.transaction(() => {
      if (!journal.claimDemoWrite(accountId, DEMO_COOLDOWN_MS)) return save(e, { status: 'REJECTED', message: 'Shared Testnet account is cooling down' })
      return save(e, { status: 'SUBMITTING' })
    })
    if (sending.status !== 'SUBMITTING') return { receipt: receipt(p, sending) }
    return dispatch(p, sending, () => signer.close(card, deadline, canSend))
  }

  async function recoverAbandonedDemo(signer: DemoSigner, accountId: string) {
    const e = store.openExecutions().find(e => e.exchangeAccountId === accountId && reconcilable(e))
    if (e?.terms.type !== 'order') return
    const p = store.proposal(e.proposalId)
    // Older Demo executions share the Personal idempotency prefix.
    if (!p || !(e.idempotencyKey.startsWith('demo:') || p.title === DEMO_CLOSE_TITLE) || journal.ownerActive(p.shortcutId)) return
    const waiting = () => new HttpError(409, 'A previous shared Testnet order is awaiting verification')
    if (demoRecovery?.id === e.id && clock() < demoRecovery.nextAt) throw waiting()
    const attempt = { id: e.id, nextAt: Infinity }
    demoRecovery = attempt
    try {
      const evidence = await signer.orderEvidence(accountId, e.terms.orderLinkId).catch(() => [])
      const current = store.execution(e.id)
      if (!current || !reconcilable(current)) return
      const found = bestPersonalOrderEvidence(current, evidence)
      if (!found || !terminal(save(current, found))) throw waiting()
    } finally {
      attempt.nextAt = clock() + DEMO_RECOVERY_RETRY_MS
    }
  }

  async function submit(p: Proposal, keyDigest: string, raw: unknown, tokenDigest: string) {
    const e = store.executionByProposal(p.id)
    if (!e) throw changed()
    const terms = e.terms
    if (terms.type !== 'order' || !terms.reduceOnly || terms.symbol !== PERSONAL_SYMBOL || terms.positionIdx !== 0) throw changed()
    const operation = { kind: 'reduceOnlyMarketClose', symbol: terms.symbol, side: terms.side, qty: terms.qty,
      positionIdx: terms.positionIdx, orderLinkId: terms.orderLinkId } as const
    if (e.status !== 'VALIDATING') {
      authorizeEnvelope(raw, operation, keyDigest)
      return { receipt: receipt(p, e) }
    }
    const check = fresh.get(p.id)
    const review = reviews.get(p.id)
    if (!check || !review || check.keyDigest !== keyDigest || (review.rule && !liveRule(review, tokenDigest))) throw changed()
    const deadline = Math.min(check.at + PERSONAL_FRESH_MS, review.expiresAt)
    if (deadline <= clock()) throw changed()
    if (!personalWritesEnabled()) throw new HttpError(409, 'Personal Testnet trading is paused')
    const env = authorizeEnvelope(raw, operation, keyDigest, check.at)
    const submitting = store.transaction(() => {
      if (!consume([env])) throw changed()
      return save(e, { status: 'SUBMITTING' })
    })
    fresh.delete(p.id)
    return dispatch(p, submitting, () => exchange(operation, env, deadline, () => personalWritesEnabled() && journal.session(tokenDigest)?.keyDigest === keyDigest && (!review.rule || !!liveRule(review, tokenDigest))))
  }

  function disarm(owner: string) {
    for (const [id, t] of tickets) if (t.owner === owner) tickets.delete(id)
    for (const [id] of reviews) {
      const p = store.proposal(id)
      if (p?.shortcutId !== owner) continue
      if (p.status === 'PENDING') closeProposal(store, p, 'SUPERSEDED', 'Signer session ended')
      fresh.delete(id)
      reviews.delete(id)
    }
    for (const e of store.openExecutions()) {
      if (store.proposal(e.proposalId)?.shortcutId === owner && (e.status === 'AUTHORIZED' || e.status === 'VALIDATING')) {
        save(e, { status: 'REJECTED', message: 'Signer session ended before submission' })
      }
    }
  }

  async function handle(route: string, tokenDigest: string, body: Body, ip: string) {
    expireUnsent()
    if (route === 'POST session' || route === 'POST resume') {
      const resume = route === 'POST resume'
      // Phase 1 clients send an empty bootstrap body for a Personal lease.
      fields(body, ...(!resume && Object.hasOwn(body, 'mode') ? ['mode'] : []))
      const mode = Object.hasOwn(body, 'mode') ? body.mode : 'personal'
      if (mode !== 'personal' && mode !== 'demo') throw bad()
      const fromIp = (ipAdmissions.get(ip) ?? 0) + 1
      if (!resume) {
        if (admissions >= 20 || fromIp > 10) throw new HttpError(429, 'Too many connection attempts')
        ++admissions
        ipAdmissions.set(ip, fromIp)
      }
      const token = randomBytes(32).toString('base64url')
      const resumeToken = randomBytes(32).toString('base64url')
      const lease = resume ? journal.resume(tokenDigest, sha(token), sha(resumeToken))
        : journal.createSession(sha(token), sha(resumeToken), randomUUID(), mode)
      if (!lease) {
        if (resume) throw missing()
        throw new HttpError(429, 'Testnet relay is busy')
      }
      if ('owner' in lease && typeof lease.owner === 'string') disarm(lease.owner)
      return { token, resumeToken, mode: lease.mode, generation: lease.generation, expiresAt: lease.expiresAt,
        ...(o.relayIp && { relayIp: o.relayIp }), ...(fullEngine && lease.mode === 'personal' && { fullEngine: true }), ...(o.transcribe && o.ownerStore && { voice: true }) }
    }
    const session = journal.session(tokenDigest)
    if (!session) throw missing()
    const { owner, keyDigest } = session
    if (route !== 'POST read' && route !== 'POST disconnect' && route !== 'POST abort' && route !== 'POST engine-work' && route !== 'POST engine-reply') {
      if (route === 'GET history' || route === 'POST demo-reconcile' || route === 'POST reconcile-ticket' || route === 'POST recover-ticket') {
        charge(owner, 'reconcile')
      } else charge(owner, route === 'POST monitor-ticket' || route === 'POST demo' ? 'monitor' : 'review')
    }
    if (route === 'POST disconnect') {
      fields(body)
      disarm(owner)
      journal.revoke(owner)
      return {}
    }
    if (route === 'GET history' && keyDigest) {
      return { history: journal.history(owner).filter(p => p.status !== 'PENDING' || p.expiresAt <= clock()).map(p => receipt(p)) }
    }
    if (route === 'POST dismiss' && keyDigest) {
      fields(body, 'proposalId')
      const p = requireProposal(owner, body.proposalId)
      closeProposal(store, p, 'DISMISSED', 'Dismissed · nothing sent')
      if (p.status === 'PENDING') {
        fresh.delete(p.id)
        reviews.delete(p.id)
      }
      return {}
    }
    if (session.mode === 'demo') {
      const signer = o.demoSigner
      if (route === 'POST demo') {
        fields(body)
        const readDemo = signer ? () => signer.read() : o.demoSnapshot ? async () => ({
          accountId: 'shared-demo', writable: false, snapshot: await o.demoSnapshot!(),
        }) : undefined
        if (!readDemo) throw new HttpError(503, 'Shared Testnet account is unavailable')
        let verified: Awaited<ReturnType<DemoSigner['read']>>
        try {
          const at = clock()
          if (!demoRead || at >= nextDemoRead) {
            nextDemoRead = Infinity
            demoRead = readDemo().finally(() => { nextDemoRead = at + 2000 })
          }
          verified = await demoRead
        } catch { throw new HttpError(503, 'Could not verify the shared Testnet account. Try again later.') }
        if (!journal.session(tokenDigest)) throw missing()
        if (clock() - verified.snapshot.observedAt >= PERSONAL_FRESH_MS) throw changed()
        if (!keyDigest && !journal.bind(owner, session.generation, verified.accountId, 'demo', 'demo')) throw new HttpError(409, 'Shared Testnet account must be reserved for Demo only')
        if (keyDigest && session.accountId !== verified.accountId) throw new HttpError(409, 'Reconnect to the shared Testnet account')
        return { connection: { ...verified.snapshot, ...(signer && { canTrade: verified.writable && demoWritesEnabled() }) } }
      }
      if (!signer || !keyDigest || !session.accountId) throw missing()
      const accountId = session.accountId
      const active = () => journal.session(tokenDigest)?.keyDigest === keyDigest
      if (route === 'POST demo-review') {
        fields(body)
        await recoverAbandonedDemo(signer, accountId)
        if (!active()) throw missing()
        if (!demoWritesEnabled()) throw demoPaused()
        const verified = await signer.read()
        if (!active() || verified.accountId !== accountId) throw missing()
        if (!demoWritesEnabled()) throw demoPaused()
        if (!verified.writable) throw new HttpError(409, 'The shared Testnet account is read-only')
        if (clock() - verified.snapshot.observedAt >= PERSONAL_FRESH_MS) throw changed()
        return { review: makeReview(owner, accountId, { ...verified.snapshot, canTrade: true }) }
      }
      if (route === 'POST demo-confirm') {
        fields(body, 'proposalId')
        const p = requireProposal(owner, body.proposalId)
        if (p.exchangeAccountId !== accountId) throw missing()
        return demoConfirm(signer, p, accountId, active)
      }
      if (route === 'POST demo-reconcile') {
        fields(body, 'proposalId')
        const p = requireProposal(owner, body.proposalId)
        const e = store.executionByProposal(p.id)
        if (!e || p.terms.type !== 'order' || p.exchangeAccountId !== accountId) throw missing()
        if (!reconcilable(e)) return { receipt: receipt(p, e) }
        const evidence = await signer.orderEvidence(accountId, p.terms.orderLinkId)
        if (!active()) throw missing()
        const current = store.execution(e.id)!
        const found = reconcilable(current) && bestPersonalOrderEvidence(current, evidence)
        return { receipt: receipt(p, found ? save(current, found) : current) }
      }
      throw missing()
    }
    switch (route) {
      case 'POST connect-ticket':
        fields(body, 'apiKey', ...(Object.hasOwn(body, 'replace') ? ['replace'] : []))
        if (Object.hasOwn(body, 'replace') && (body.replace !== true || uid !== undefined)) throw bad()
        if (keyDigest || typeof body.apiKey !== 'string' || !PERSONAL_KEY_ID.test(body.apiKey)) throw bad()
        return issue({ owner, replace: body.replace === true, keyDigest: sha(body.apiKey), operations: fullEngine ? [{ kind: 'keyInfo' }, { kind: 'accountInfo' }] : [{ kind: 'keyInfo' }, ...positionOps], purpose: 'connect' })
      case 'POST read': {
        fields(body, 'ticket', 'envelopes')
        const t = boundedId(body.ticket) && tickets.get(body.ticket)
        if (!t || t.owner !== owner) throw missing()
        if (t.purpose !== 'connect' && keyDigest !== t.keyDigest) throw missing()
        return read(t, body.envelopes, tokenDigest)
      }
    }
    if (!keyDigest) throw missing()
    if (fullEngine && (route === 'POST engine-work' || route === 'POST engine-reply')) {
      charge(owner, 'engine')
      const broker = ownerRuntime(tokenDigest).broker
      if (!broker) throw missing()
      if (route === 'POST engine-work') { fields(body); return { jobs: broker.take(), observedAt: clock() } }
      fields(body, 'replies')
      if (!Array.isArray(body.replies) || body.replies.length < 1 || body.replies.length > 8) throw bad()
      await Promise.all(body.replies.map(async item => {
        if (!isBody(item)) throw bad()
        fields(item, 'id', 'envelope')
        if (!boundedId(item.id)) throw bad()
        await broker.reply(item.id, item.envelope)
      }))
      return {}
    }
    if (fullEngine && ['POST monitor-ticket','POST review-ticket','POST reserve','POST submit','POST reconcile-ticket','POST recover-ticket'].includes(route)) throw missing()
    switch (route) {
      case 'POST monitor-ticket': {
        const withBalanceRequested = body.balance === true
        fields(body, ...(withBalanceRequested ? ['balance'] : []))
        const accountId = session.accountId
        if (!personalMonitoring || !accountId) throw missing()
        const now = clock()
        if (monitorInFlight.has(accountId) || now < (nextMonitorAt.get(accountId) ?? -Infinity)) {
          throw new HttpError(429, 'Private read cycle is already scheduled')
        }
        for (const [id, at] of nextMonitorAt) if (at <= now) nextMonitorAt.delete(id)
        for (const [id, at] of nextBalanceAt) if (at <= now) nextBalanceAt.delete(id)
        nextMonitorAt.set(accountId, now + 1800)
        const withBalance = withBalanceRequested && !nextBalanceAt.has(accountId)
        const operations = withBalance ? [...positionOps, walletOp] : [...positionOps]
        return { ...issue({ owner, keyDigest, operations, purpose: 'monitor' }), ...(withBalance && { withBalance: true }) }
      }
      case 'POST review-ticket':
        fields(body)
        return issue({ owner, keyDigest, operations: [...positionOps], purpose: 'review' })
      case 'POST reserve': {
        fields(body, 'proposalId')
        const p = requireProposal(owner, body.proposalId)
        const existing = store.executionByProposal(p.id)
        if (existing) return { receipt: receipt(p, existing) }
        const card = reviews.get(p.id)
        if (card?.rule && !liveRule(card, tokenDigest)) throw changed()
        const e = reserve(p)
        const challenge = issue({ owner, keyDigest, operations: [...positionOps], purpose: 'validate', proposalId: p.id })
        return { receipt: receipt(p, e), ...challenge }
      }
      case 'POST abort': {
        fields(body, 'proposalId')
        const p = requireProposal(owner, body.proposalId)
        const e = store.executionByProposal(p.id)
        if (e?.status === 'VALIDATING') save(e, { status: 'REJECTED', message: 'Local confirmation ended before submission' })
        closeProposal(store, p, 'DISMISSED', 'Dismissed · nothing sent')
        fresh.delete(p.id)
        reviews.delete(p.id)
        return {}
      }
      case 'POST submit':
        fields(body, 'proposalId', 'envelope')
        return submit(requireProposal(owner, body.proposalId), keyDigest, body.envelope, tokenDigest)
      case 'POST reconcile-ticket': {
        fields(body, 'proposalId')
        const p = requireProposal(owner, body.proposalId)
        const e = store.executionByProposal(p.id)
        if (!e || p.terms.type !== 'order' || !reconcilable(e)) throw changed()
        return issue({ owner, keyDigest, operations: reconciliationOps(p.terms.orderLinkId), purpose: 'reconcile', proposalId: p.id })
      }
      case 'POST recover-ticket': {
        fields(body, 'orderLinkId')
        const ref = body.orderLinkId
        if (typeof ref !== 'string' || !PERSONAL_ORDER_REF.test(ref)) throw bad()
        // Recovery requires both the verified exchange account and the exact order reference.
        const e = store.openExecutions().find(e => e.exchangeAccountId === session.accountId && reconcilable(e) && e.terms.type === 'order' && e.terms.orderLinkId === ref)
        const p = e && store.proposal(e.proposalId)
        if (!p || journal.ownerActive(p.shortcutId)) throw missing()
        return issue({ owner, keyDigest, operations: reconciliationOps(ref), purpose: 'recover', proposalId: p.id })
      }
      default: throw missing()
    }
  }

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 6000, maxHeaderSize: 8192 }, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
    const path = req.url ?? ''
    const ownerPath = path.startsWith(OWNER_API_PREFIX + '/') && !!o.ownerStore
    if (!ownerPath && (!path.startsWith(PERSONAL_PREFIX) || !/^[a-z-]+$/.test(path.slice(PERSONAL_PREFIX.length)))) return send(res, 404, { error: 'Not found' })
    if (req.method === 'OPTIONS') return send(res, 204)
    try {
      if (clock() - budgetSince >= 60_000) { budgetSince = clock(); admissions = 0; budgets.clear(); ipAdmissions.clear() }
      const route = req.method + ' ' + path.slice(PERSONAL_PREFIX.length)
      const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
      if (route !== 'POST session' && (!token || !isToken.test(token))) throw missing()
      await Promise.all([...owners].map(async ([digest,runtime]) => {
        if (!journal.session(digest)) {
          await runtime.close()
          if (owners.get(digest)===runtime) owners.delete(digest)
        }
      }))
      if (ownerPath) {
        const digest = sha(token!)
        const session = journal.session(digest)
        if (!session?.keyDigest) throw missing()
        if (path === OWNER_API_PREFIX + '/voice') {
          if (!o.transcribe) throw missing()
          charge(session.owner, 'voice')
        } else charge(session.owner, 'browse')
        const api = ownerRuntime(digest)
        req.url = '/api' + path.slice(OWNER_API_PREFIX.length)
        return await api.handle(req, res)
      }
      const tokenDigest = token ? sha(token) : ''
      if (route !== 'POST session' && route !== 'POST resume' && !journal.session(tokenDigest)) throw missing()
      let body = {}
      if (req.method === 'POST') {
        if (req.headers['content-type'] !== 'application/json') throw bad()
        const bytes = (await readBody(req, 8192)).toString('utf8')
        try { body = JSON.parse(bytes) } catch { throw bad() }
        // The plugin serializes compact JSON. Reject duplicate top-level or nested keys on the wire.
        if (!isBody(body) || JSON.stringify(body) !== bytes) throw bad()
      }
      return send(res, 200, await handle(route, tokenDigest, body, req.socket.remoteAddress ?? 'local'))
    } catch (error) {
      return send(res, error instanceof HttpError ? error.status : 500, {
        error: error instanceof HttpError ? error.message : 'Personal relay failed',
      })
    }
  })
  server.on('close', () => { for (const api of owners.values()) api.close() })
  return server
}
