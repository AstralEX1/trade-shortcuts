import { engineWrites, sameEngineWrite, validEngineRequest, type EngineJob, type EngineRequest } from '../../shared/engine-wire.ts'
import type { Proposal } from '../../server/src/types.ts'
import {
  PERSONAL_BALANCE_INTERVAL_MS, PERSONAL_FRESH_MS, PERSONAL_KEY_ID, PERSONAL_ORDER_REF, PERSONAL_PREFIX, PERSONAL_REVIEW_MS, PERSONAL_SYMBOL, PERSONAL_WINDOW_MS,
  personalClose, samePersonalPosition, validPersonalReview, validPositionSnapshot,
  type HybridLease, type HybridMode, type PersonalBalance, type PersonalMonitorResult, type PersonalMonitorTicket, type PersonalOperation, type PersonalReceipt, type PersonalReview, type PersonalSnapshot, type PersonalTicket,
} from '../../shared/personal-wire.ts'
import { importPersonalKey, signPersonal } from './personal-signer.ts'

const positionOps = [{ kind: 'accountInfo' }, { kind: 'positions', symbol: PERSONAL_SYMBOL }] as const
type Request = (route: string, token: string, body?: object) => Promise<unknown>
type LeaseReply = Partial<HybridLease> & Pick<HybridLease, 'token'> & { relayIp?: string; fullEngine?: boolean; voice?: boolean }
type Connection = {
  key: CryptoKey | null; apiKey: string | null; token: string; resumeToken: string
  mode: HybridMode; relayIp: string; fullEngine: boolean; voice: boolean
}
type Reservation = Partial<PersonalTicket> & { receipt: PersonalReceipt }
class DemoConnectionError extends Error {}
class RelayError extends Error {
  readonly status: number
  constructor(message: string, status: number) { super(message); this.status = status }
}

export function personalRequest(origin: string): Request {
  return async (route, token, body) => {
    const res = await fetch(origin + PERSONAL_PREFIX + route, {
      method: body ? 'POST' : 'GET',
      headers: { ...(body && { 'Content-Type': 'application/json' }), ...(token && { Authorization: 'Bearer ' + token }) },
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'omit', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(7000),
    })
    const data = await res.json().catch(() => null)
    if (!res.ok) throw new RelayError(typeof data?.error === 'string' ? data.error : 'Personal relay request failed', res.status)
    return data
  }
}

export function createPersonalClient(o: {
  now?: () => number; request: Request; foreground: () => boolean; changed: () => void
  sessionChanged?: (session: { mode: HybridMode; token: string } | null) => void
  sign?: typeof signPersonal
}) {
  const now = o.now ?? Date.now
  const sign = o.sign ?? signPersonal
  let connection: Connection | null = null
  let generation = 0
  let inFlight = false
  let monitoring = false
  let servicingEngine = false
  let grant: { id: string; writes: EngineRequest[]; next: number; mark: number; expiresAt: number } | null = null
  let offset = 0
  let lastSignedAt = 0
  const state = {
    monitoringPaused: false, balance: null as PersonalBalance | null, snapshot: null as PersonalSnapshot | null, review: null as PersonalReview | null,
    history: [] as PersonalReceipt[], resultReview: null as PersonalReview | null, lastProposalId: '', message: '', busy: false, clockOffsetMs: null as number | null,
    mode: null as HybridMode | null, relayIp: '', replaceNeeded: false, voiceAvailable: false,
  }
  const update = (patch: Partial<typeof state>) => { Object.assign(state, patch); o.changed() }
  const serverNow = () => now() + offset
  const call = <T>(route: string, token: string, body?: object) => o.request(route, token, body) as Promise<T>
  const publishSession = (c: Connection | null) => {
    state.voiceAvailable = c?.voice === true
    state.resultReview = null
    o.sessionChanged?.(c ? { mode: c.mode, token: c.token } : null)
  }
  const attempt = () => {
    if (inFlight || state.busy) return false
    inFlight = true
    update({ busy: true, message: '' })
    return true
  }
  const done = () => { inFlight = false; update({ busy: false }) }
  const foreground = (mark: number) => o.foreground() && generation === mark

  async function challenge<T extends Partial<PersonalTicket>>(route: string, token: string, body: object) {
    const before = now()
    const t = await call<T>(route, token, body)
    const after = now()
    if (!t.ticket) return t
    if (!Number.isSafeInteger(t.issuedAt) || after < before || after - before > 1200) throw new Error()
    offset = t.issuedAt! - Math.floor((before + after) / 2)
    update({ clockOffsetMs: offset })
    return t
  }

  async function envelope(c: Connection, op: PersonalOperation) {
    if (!c.key || !c.apiKey) throw new Error()
    const timestamp = Math.max(serverNow(), lastSignedAt + 1)
    lastSignedAt = timestamp
    return sign(c.key, { apiKey: c.apiKey, timestamp, recvWindow: PERSONAL_WINDOW_MS }, op)
  }

  async function read<T>(c: Connection, slot: PersonalTicket, operations: readonly PersonalOperation[], active?: () => boolean) {
    if (!c.key || !c.apiKey) throw new Error()
    const envelopes = await Promise.all(operations.map(op => envelope(c, op)))
    if (active && !active()) throw new Error()
    return call<T>('read', c.token, { ticket: slot.ticket, envelopes })
  }

  function fresh(snapshot: PersonalSnapshot) {
    const age = serverNow() - snapshot.observedAt
    return Number.isSafeInteger(snapshot.observedAt) && age >= -500 && age < PERSONAL_FRESH_MS
  }

  function freezeReview(review: PersonalReview | null | undefined, account: string): PersonalReview | null {
    if (!review || review.snapshot.account !== account || !fresh(review.snapshot) || !validPersonalReview(review) ||
      !/^[a-f0-9-]{36}$/.test(review.id) || !PERSONAL_ORDER_REF.test(review.orderLinkId) ||
      !Number.isSafeInteger(review.expiresAt) || review.expiresAt <= serverNow() || review.expiresAt - serverNow() > PERSONAL_REVIEW_MS + 500) return null
    const rule = review.rule
    if (rule && (!/^[A-Za-z0-9_-]{1,128}$/.test(rule.id) || !Number.isSafeInteger(rule.version) ||
      typeof rule.title !== 'string' || rule.title.length > 200 || typeof rule.reason !== 'string' || rule.reason.length > 200)) return null
    const position = Object.freeze({ ...review.snapshot.position })
    const snapshot = Object.freeze({ ...review.snapshot, position })
    return Object.freeze({ ...review, ...(rule && { rule: Object.freeze({ ...rule }) }), snapshot })
  }

  function recordReceipt(c: Connection, receipt: PersonalReceipt) {
    if (connection === c) update({ history: [receipt, ...state.history.filter(row => row.proposalId !== receipt.proposalId)] })
  }

  async function refreshHistory(c: Connection) {
    const data = await call<{ history: PersonalReceipt[] }>('history', c.token)
    if (connection === c) update({ history: data.history })
  }

  function freshBalance(balance: PersonalBalance | null | undefined): balance is PersonalBalance {
    if (!balance || !Number.isFinite(balance.equity) || !Number.isFinite(balance.available) || !Number.isSafeInteger(balance.observedAt)) return false
    const age = serverNow() - balance.observedAt
    return age >= -500 && age < PERSONAL_BALANCE_INTERVAL_MS + 2000
  }

  const pauseMonitoring = () => {
    if (state.snapshot && !state.monitoringPaused) {
      update({ monitoringPaused: true, balance: null, snapshot: { ...state.snapshot, position: null },
        ...(state.mode === 'personal' && { review: null }) })
    }
  }

  function endSession(c: Connection) {
    if (connection !== c) return
    generation++
    connection = null
    publishSession(null)
    update({ mode: null, relayIp: '', replaceNeeded: false, snapshot: null, balance: null, review: null, history: [], lastProposalId: '', monitoringPaused: false, message: 'Session ended. Connect again.' })
  }

  function makeConnection(raw: LeaseReply, mode: HybridMode): Connection {
    const actual = raw.mode ?? mode
    if (actual !== mode || typeof raw.token !== 'string' || !raw.token) throw new Error()
    return {
      key: null, apiKey: null, token: raw.token, resumeToken: typeof raw.resumeToken === 'string' ? raw.resumeToken : '',
      mode, voice: raw.voice === true, fullEngine: raw.fullEngine === true && mode === 'personal', relayIp: typeof raw.relayIp === 'string' ? raw.relayIp : '',
    }
  }

  function validSnapshot(snapshot: PersonalSnapshot, mode: HybridMode) {
    return !!snapshot && typeof snapshot.account === 'string' && snapshot.account.length > 0 && snapshot.account.length <= 128 &&
      Number.isSafeInteger(snapshot.observedAt) && (snapshot.position === null || validPositionSnapshot(snapshot.position)) &&
      (snapshot.canTrade === undefined || typeof snapshot.canTrade === 'boolean') &&
      (snapshot.canMonitor === undefined || typeof snapshot.canMonitor === 'boolean') &&
      (snapshot.canMonitorBalance === undefined || typeof snapshot.canMonitorBalance === 'boolean') &&
      (mode === 'demo' || /^…\d{4}$/.test(snapshot.account))
  }

  function demoMessage(error: unknown) {
    const message = error instanceof Error ? error.message : ''
    if (error instanceof DemoConnectionError) return message
    if (/shared testnet account is unavailable|demo.*(?:not configured|unavailable)/i.test(message)) return 'Try Demo is not configured. Ask the operator to configure the shared Testnet account.'
    if (error instanceof RelayError) {
      if (error.status === 503) return 'The relay is online, but Bybit Testnet could not be verified. Try again.'
      if (error.status === 429) return 'Too many Testnet requests. Try again later.'
      return 'Try Demo rejected by relay (HTTP ' + error.status + '). Reconnect.'
    }
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) return 'Testnet relay request timed out. Try again.'
    return 'Could not connect to the Testnet relay. Check network and restart the simulator.'
  }

  async function reconcile(c: Connection, row: PersonalReceipt, mark: number) {
    if (!foreground(mark) || !['ACKNOWLEDGED', 'PARTIALLY_FILLED', 'UNKNOWN'].includes(row.status) ||
      row.terminal || !PERSONAL_ORDER_REF.test(row.orderLinkId)) return
    if (c.mode === 'demo') {
      await call('demo-reconcile', c.token, { proposalId: row.proposalId })
      return
    }
    const ticket = await challenge<PersonalTicket>('reconcile-ticket', c.token, { proposalId: row.proposalId })
    if (!foreground(mark)) return
    const ref = { symbol: PERSONAL_SYMBOL, orderLinkId: row.orderLinkId } as const
    await read(c, ticket, [{ kind: 'orderByRef', ...ref }, { kind: 'orderHistory', ...ref }])
  }

  return {
    state,
    serverNow,
    async serviceEngine() {
      const c = connection
      if (!c?.fullEngine || !c.key || !o.foreground() || servicingEngine) return
      servicingEngine = true
      const mark = generation
      const active = () => connection === c && foreground(mark)
      try {
        const { jobs } = await call<{ jobs: EngineJob[] }>('engine-work', c.token, {})
        if (!active() || !Array.isArray(jobs) || jobs.length > 8) return
        const replies: {id:string; envelope:Awaited<ReturnType<typeof envelope>>; allowed:()=>boolean}[] = []
        for (const job of jobs) {
          if (!active() || !job || !/^[a-f0-9-]{36}$/.test(job.id) || !validEngineRequest(job.request) ||
            !Number.isSafeInteger(job.issuedAt) || !Number.isSafeInteger(job.expiresAt) || job.issuedAt > serverNow() + 500 || job.expiresAt <= serverNow()) continue
          let allowed = active
          if (job.request.method === 'POST') {
            const g = grant
            const expected = g?.writes[g.next]
            if (!g || g.mark !== mark || g.id !== job.proposalId || !expected || g.expiresAt <= serverNow() || !sameEngineWrite(expected, job.request)) continue
            g.next++
            allowed = () => active() && grant === g && g.expiresAt > serverNow()
          } else if (job.proposalId !== undefined) continue
          const signed = await envelope(c, {kind:'engine',request:job.request})
          if (!allowed() || job.expiresAt <= serverNow()) continue
          replies.push({id:job.id,envelope:signed,allowed})
        }
        const authorized = replies.filter(r=>r.allowed()).map(({id,envelope})=>({id,envelope}))
        if (active() && authorized.length) await call('engine-reply',c.token,{replies:authorized})
      } catch(error) {
        if (error instanceof RelayError && error.status === 404) endSession(c)
      } finally { servicingEngine = false }
    },
    async confirmEngine<T>(card: Proposal, run: () => Promise<T>): Promise<T> {
      const c = connection
      if (!c?.fullEngine || !c.key || !o.foreground() || grant || card.picks || card.status !== 'PENDING' || card.expiresAt <= serverNow()) throw new Error('Review unavailable')
      const writes = engineWrites(card)
      if (writes.some(r=>!validEngineRequest(r))) throw new Error('Invalid reviewed terms')
      const current = {id:card.id,writes,next:0,mark:generation,expiresAt:Math.min(card.expiresAt,serverNow()+12_000)}
      grant = current
      try { return await run() } finally { if(grant === current) grant = null }
    },
    async connect(apiKey: string, secret: string, replace = false) {
      const resumed = connection?.mode === 'personal' && !connection.key ? connection : null
      if ((connection && !resumed) || !attempt()) return
      let token = ''
      let c: Connection | null = resumed
      const mark = generation
      try {
        if (!PERSONAL_KEY_ID.test(apiKey) || !secret || secret.length > 256) throw new Error()
        const imported = importPersonalKey(secret)
        secret = ''
        const key = await imported
        if (!foreground(mark)) throw new Error()
        if (!c) {
          c = makeConnection(await call<LeaseReply>('session', '', { mode: 'personal' }), 'personal')
          token = c.token
        } else token = c.token
        c = { ...c, key, apiKey }
        const slot = await challenge<PersonalTicket>('connect-ticket', c.token, { apiKey, ...(replace && { replace: true }) })
        if (!foreground(mark)) throw new Error()
        const { connection: snapshot } = await read<{ connection: PersonalSnapshot }>(c, slot, c.fullEngine ? [{ kind: 'keyInfo' }, { kind: 'accountInfo' }] : [{ kind: 'keyInfo' }, ...positionOps])
        if (!foreground(mark) || !fresh(snapshot) || !validSnapshot(snapshot, 'personal') || (snapshot.fullEngine === true) !== c.fullEngine) throw new Error()
        connection = c
        publishSession(c)
        update({ mode: 'personal', relayIp: c.relayIp, replaceNeeded: false, monitoringPaused: false,
          snapshot, balance: null, message: c.fullEngine || snapshot.position ? 'Testnet connected' : 'Testnet connected · no BTCUSDT position' })
        if (!c.fullEngine) await refreshHistory(c).catch(() => {})
      } catch (error) {
        if (!resumed && token) await call('disconnect', token, {}).catch(() => {})
        const occupied = error instanceof RelayError && error.status === 409 && error.message.includes('active signer')
        update({ mode: resumed?.mode ?? null, relayIp: c?.relayIp ?? '', replaceNeeded: occupied,
          message: occupied ? 'Previous signer is still connected. Enter the key again and choose Replace previous signer.'
            : 'Could not verify the Testnet account, key permissions or position.' })
      } finally {
        secret = ''
        done()
      }
    },
    async tryDemo() {
      if (connection || !attempt()) return
      const mark = generation
      let c: Connection | null = null
      offset = 0
      lastSignedAt = 0
      update({ clockOffsetMs: null })
      try {
        c = makeConnection(await call<LeaseReply>('session', '', { mode: 'demo' }), 'demo')
        connection = c
        const readDemo = () => call<{ connection: PersonalSnapshot }>('demo', c!.token, {})
        let response
        try { response = await readDemo() }
        catch (error) {
          if (!(error instanceof RelayError) || error.status !== 503 || !foreground(mark)) throw error
          await new Promise(resolve => setTimeout(resolve, 2100))
          if (!foreground(mark)) throw new DemoConnectionError('Keep the simulator Browser window active and try again.')
          response = await readDemo()
        }
        const snapshot = response?.connection
        if (!foreground(mark)) throw new DemoConnectionError('Keep the simulator Browser window active and try again.')
        if (!validSnapshot(snapshot, 'demo')) throw new DemoConnectionError('The relay returned invalid Testnet account data. Update the app and retry.')
        if (!fresh(snapshot)) throw new DemoConnectionError('Testnet account data is stale. Check automatic date and time on your device and retry.')
        publishSession(c)
        update({ mode: 'demo', relayIp: c.relayIp, replaceNeeded: false, snapshot, message: snapshot.canTrade ? 'Shared Testnet account connected' : 'Shared Testnet account connected · read-only' })
        await refreshHistory(c).catch(() => {})
      } catch (error) {
        if (c) await call('disconnect', c.token, {}).catch(() => {})
        connection = null
        publishSession(null)
        update({ mode: null, relayIp: '', replaceNeeded: false, snapshot: null, review: null, history: [], lastProposalId: '', message: demoMessage(error) })
      } finally {
        done()
      }
    },
    async resume() {
      const resumeToken = connection?.resumeToken
      if (!resumeToken || !attempt()) return
      publishSession(null)
      connection = null
      update({ snapshot: null, balance: null, review: null, history: [], lastProposalId: '', replaceNeeded: false })
      const mark = ++generation
      let c: Connection | null = null
      offset = 0
      lastSignedAt = 0
      update({ clockOffsetMs: null })
      try {
        const lease = await call<LeaseReply>('resume', resumeToken, {})
        if (lease.mode !== 'personal' && lease.mode !== 'demo') throw new Error()
        c = makeConnection(lease, lease.mode)
        if (!foreground(mark)) throw new Error()
        connection = c
        update({ mode: c.mode, relayIp: c.relayIp, replaceNeeded: false, snapshot: null, review: null, history: [], lastProposalId: '',
          message: c.mode === 'demo' ? 'Session resumed · checking Try Demo' : 'Session resumed · enter the Testnet key again' })
        if (c.mode === 'demo') {
          const { connection: snapshot } = await call<{ connection: PersonalSnapshot }>('demo', c.token, {})
          if (!foreground(mark) || !fresh(snapshot) || !validSnapshot(snapshot, 'demo')) throw new Error()
          publishSession(c)
          update({ snapshot, message: snapshot.canTrade ? 'Shared Testnet account connected' : 'Shared Testnet account connected · read-only' })
          await refreshHistory(c).catch(() => {})
        }
      } catch {
        if (c) await call('disconnect', c.token, {}).catch(() => {})
        connection = null
        publishSession(null)
        update({ mode: null, relayIp: '', replaceNeeded: false, snapshot: null, review: null, history: [], lastProposalId: '', message: 'Could not resume the Testnet session.' })
      } finally {
        done()
      }
    },
    async pollAccount() {
      const c = connection
      if (c?.fullEngine) return
      const before = state.snapshot
      if (!c || !o.foreground()) return
      if (before && !fresh(before)) pauseMonitoring()
      if (state.balance && !freshBalance(state.balance)) update({ balance: null })
      if (!o.foreground() || monitoring || inFlight) return
      monitoring = true
      const mark = generation
      try {
        if (c.mode === 'demo') {
          const { connection: snapshot } = await call<{ connection: PersonalSnapshot }>('demo', c.token, {})
          if (!foreground(mark) || !fresh(snapshot) || !validSnapshot(snapshot, 'demo')) return
          if (state.review) return
          update({ snapshot, monitoringPaused: false })
          return
        }
        if (!c.key || !c.apiKey || !before?.canMonitor) return
        const requestBalance = before.canMonitorBalance === true
        const ticket = await challenge<PersonalMonitorTicket>('monitor-ticket', c.token, requestBalance ? { balance: true } : {})
        const active = () => foreground(mark) && !inFlight
        const withBalance = requestBalance && ticket.withBalance === true
        if (!active() || ticket.withBalance && !requestBalance) return
        const operations = withBalance ? [...positionOps, { kind: 'wallet' } as const] : positionOps
        const { monitor: snapshot, balance, review } = await read<PersonalMonitorResult>(c, ticket, operations, active)
        if (!active()) return
        if (!validSnapshot(snapshot, 'personal') || snapshot.account !== before.account ||
          !snapshot.canMonitor || !fresh(snapshot)) {
          pauseMonitoring()
          return
        }
        const displayed = state.review
        let automatic: PersonalReview | null
        if (displayed?.rule && review?.id === displayed.id) {
          const unchanged = displayed.expiresAt > serverNow() && samePersonalPosition(displayed.snapshot, snapshot) &&
            JSON.stringify(review) === JSON.stringify(displayed)
          automatic = unchanged ? displayed : null
        } else automatic = freezeReview(review, before.account)
        const nextReview = automatic ?? (displayed?.rule ? null : displayed)
        const available = withBalance ? balance : state.balance
        update({ snapshot, balance: freshBalance(available) ? available : null, monitoringPaused: false,
          review: nextReview, ...(automatic ? { message: 'Review on glasses' } : state.review?.rule && !nextReview ? { message: 'Review ended. Open a new review.' } : {}) })
      } catch (error) {
        if (error instanceof RelayError && error.status === 404) endSession(c)
        if (connection === c && foreground(mark) && !inFlight &&
          (c.mode === 'personal' || state.snapshot && !fresh(state.snapshot))) pauseMonitoring()
      } finally {
        monitoring = false
      }
    },
    async requestReview() {
      const c = connection
      if (c?.fullEngine) return
      if (!c || !o.foreground()) return
      if (c.mode === 'demo' && !state.snapshot?.canTrade) {
        update({ message: 'The shared Testnet account is read-only.' })
        return
      }
      if ((c.mode === 'personal' && (!c.key || !c.apiKey)) || !attempt()) return
      const mark = ++generation
      update({ review: null, resultReview: null, lastProposalId: '' })
      try {
        let review: PersonalReview
        if (c.mode === 'demo') {
          review = (await call<{ review: PersonalReview }>('demo-review', c.token, {})).review
        } else {
          const slot = await challenge<PersonalTicket>('review-ticket', c.token, {})
          if (!foreground(mark)) return
          review = (await read<{ review: PersonalReview }>(c, slot, positionOps)).review
        }
        if (!foreground(mark) || review.snapshot.account !== state.snapshot?.account || !fresh(review.snapshot) ||
          !validPersonalReview(review) || !/^[a-f0-9-]{36}$/.test(review.id) || !PERSONAL_ORDER_REF.test(review.orderLinkId) ||
          !Number.isSafeInteger(review.expiresAt) || review.expiresAt <= serverNow() ||
          review.expiresAt - serverNow() > PERSONAL_REVIEW_MS + 500) throw new Error()
        const snapshot = Object.freeze({ ...review.snapshot, position: Object.freeze({ ...review.snapshot.position }) })
        update({ snapshot, monitoringPaused: false, review: Object.freeze({ ...review, snapshot }), message: 'Review on glasses' })
      } catch (error) {
        if (error instanceof RelayError && error.status === 404) endSession(c)
        update({ message: 'Review unavailable. Check the position and any unresolved order in History.' })
      } finally {
        done()
      }
    },
    invalidate() {
      grant = null
      generation++
      if (state.review) update({ review: null, message: 'Review ended. Open a new review.' })
      pauseMonitoring()
    },
    async choose(displayed: PersonalReview, choice: 'dismiss' | 'confirm') {
      const c = connection
      if (!c || !o.foreground() || displayed !== state.review ||
        (c.mode === 'personal' ? !c.key || !c.apiKey : !state.snapshot?.canTrade)) return
      if (displayed.expiresAt <= serverNow()) {
        update({ review: null, message: 'Review expired. Open a new review.' })
        return
      }
      if (!attempt()) return
      const mark = generation
      const body = { proposalId: displayed.id }
      update({ lastProposalId: displayed.id, resultReview: choice === 'confirm' ? displayed : null })
      let step = 'before-submit'
      try {
        if (choice === 'dismiss') {
          await call('dismiss', c.token, body)
          update({ message: 'Dismissed · nothing sent' })
          return
        }
        if (c.mode === 'demo') {
          if (!foreground(mark) || displayed !== state.review) throw new Error()
          step = 'submitting'
          const { receipt } = await call<{ receipt: PersonalReceipt }>('demo-confirm', c.token, body)
          recordReceipt(c, receipt)
          update({ message: receipt.status === 'ACKNOWLEDGED' ? 'Bybit acknowledged · waiting for fill' : 'See execution status in History' })
          return
        }
        const r = await challenge<Reservation>('reserve', c.token, body)
        if (!r.ticket) { recordReceipt(c, r.receipt); update({ message: 'See the existing execution in History' }); return }
        const authorized = () => foreground(mark) && displayed === state.review && displayed.expiresAt > serverNow()
        if (!authorized()) throw new Error()
        const slot = { ticket: r.ticket, issuedAt: r.issuedAt! }
        const { evidence } = await read<{ evidence: PersonalSnapshot }>(c, slot, positionOps)
        if (!authorized() || !fresh(evidence) || evidence.observedAt < slot.issuedAt ||
          !samePersonalPosition(displayed.snapshot, evidence)) throw new Error()
        const signed = await envelope(c, personalClose(displayed))
        if (!authorized() || !fresh(evidence) || serverNow() - signed.timestamp >= PERSONAL_WINDOW_MS) throw new Error()
        step = 'submitting'
        const result = await call<{ receipt: PersonalReceipt }>('submit', c.token, { ...body, envelope: signed })
        recordReceipt(c, result.receipt)
        update({ message: result.receipt.status === 'ACKNOWLEDGED' ? 'Bybit acknowledged · waiting for fill' : 'See execution status in History' })
      } catch {
        if (c.mode === 'personal' && choice === 'confirm' && step === 'before-submit') await call('abort', c.token, body).catch(() => {})
        update({ message: step === 'submitting' ? 'Reply lost. Check History and Bybit for the outcome.' : 'Review ended. No order was sent from this review.' })
      } finally {
        update({ review: null })
        await refreshHistory(c).catch(() => {})
        done()
      }
    },
    closeReviewResult() { update({ resultReview: null }) },
    async checkHistory() {
      const c = connection
      if (c?.fullEngine) return
      if (!c || inFlight || !o.foreground()) return
      inFlight = true
      const mark = generation
      try {
        await refreshHistory(c)
        const pending = state.history.find(row => !row.terminal && ['ACKNOWLEDGED', 'PARTIALLY_FILLED', 'UNKNOWN'].includes(row.status))
        if (!pending) return
        await reconcile(c, pending, mark)
        await refreshHistory(c)
      } catch { /* The previous receipt remains visible with its last verified status. */ }
      finally { inFlight = false; o.changed() }
    },
    async recover(orderLinkId: string) {
      const c = connection
      if (!c || c.mode !== 'personal' || !c.key || !c.apiKey || !o.foreground() || !PERSONAL_ORDER_REF.test(orderLinkId) || !attempt()) return
      const mark = ++generation
      update({ review: null, resultReview: null, lastProposalId: '' })
      try {
        const ticket = await challenge<PersonalTicket>('recover-ticket', c.token, { orderLinkId })
        if (!foreground(mark)) return
        const ref = { symbol: PERSONAL_SYMBOL, orderLinkId } as const
        const { recovered } = await read<{ recovered: boolean }>(c, ticket, [{ kind: 'orderByRef', ...ref }, { kind: 'orderHistory', ...ref }])
        update({ message: recovered ? 'Previous close reconciled from Bybit' : 'Previous close remains unresolved on Bybit' })
      } catch {
        update({ message: 'Could not reconcile that order reference' })
      } finally {
        done()
      }
    },
    async disconnect() {
      grant = null
      generation++
      const c = connection
      connection = null
      publishSession(null)
      offset = 0
      lastSignedAt = 0
      update({ mode: null, relayIp: '', replaceNeeded: false, review: null, snapshot: null, balance: null, history: [], lastProposalId: '', message: 'Disconnected', clockOffsetMs: null, monitoringPaused: false })
      if (c) await call('disconnect', c.token, {}).catch(() => {})
    },
  }
}
