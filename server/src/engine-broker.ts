import { randomUUID } from 'node:crypto'
import { engineWrites, sameEngineWrite, validEngineRequest, type EngineJob, type EngineRequest } from '../../shared/engine-wire.ts'
import type { Proposal } from './types.ts'

const notSent = () => Object.assign(new Error('Signer authorization ended before transmission'), {name:'ExchangeRejected'})
type Pending = { job: EngineJob; offered: boolean; responding: boolean; resolve(value: unknown): void; reject(error: unknown): void; timer: ReturnType<typeof setTimeout> }
export function createEngineBroker(o: { clock: () => number; active: () => boolean; dispatch(job: EngineJob, envelope: unknown, active: () => boolean): Promise<unknown> }) {
  const jobs = new Map<string, Pending>()
  let grant: { id: string; expiresAt: number; next: number; writes: EngineRequest[] } | null = null
  let closed = false
  const active = () => !closed && o.active()
  const valid = (p: Pending) => active() && jobs.get(p.job.id) === p && o.clock() < p.job.expiresAt &&
    (!p.job.proposalId || grant?.id === p.job.proposalId && o.clock() < grant.expiresAt)
  function finish(p: Pending) { clearTimeout(p.timer); jobs.delete(p.job.id) }
  function request(r: EngineRequest): Promise<unknown> {
    if (!active() || !validEngineRequest(r) || jobs.size >= 16) return Promise.reject(notSent())
    const at = o.clock()
    let proposalId: string | undefined
    if (r.method === 'POST') {
      const g = grant
      const expected = g?.writes[g.next]
      if (!g || !expected || at >= g.expiresAt || !sameEngineWrite(expected, r)) return Promise.reject(notSent())
      g.next++
      proposalId = g.id
    }
    const job: EngineJob = { id: randomUUID(), request: r, issuedAt: at, expiresAt: Math.min(at + 4500, proposalId ? grant!.expiresAt : Infinity), ...(proposalId && {proposalId}) }
    return new Promise((resolve,reject) => {
      const p: Pending = { job, offered:false, responding:false, resolve, reject,
        timer: setTimeout(() => { finish(p); reject(p.responding && r.method === 'POST' ? new Error('Signer reply lost; outcome unknown') : notSent()) }, 4500) }
      jobs.set(job.id,p)
    })
  }
  return {
    request,
    take(): EngineJob[] {
      if (!active()) return []
      return [...jobs.values()].filter(p => !p.offered && valid(p)).slice(0,8).map(p => {p.offered=true; return p.job})
    },
    async reply(id: string, envelope: unknown) {
      const p = jobs.get(id)
      if (!p || !p.offered || p.responding || !valid(p)) throw notSent()
      p.responding = true
      try { p.resolve(await o.dispatch(p.job,envelope,()=>valid(p))) }
      catch(e) { p.reject(e) }
      finally { finish(p) }
    },
    async confirm<T>(p: Proposal, run: () => Promise<T>): Promise<T> {
      if (!active() || grant || p.status !== 'PENDING' || p.expiresAt <= o.clock() || p.picks) throw notSent()
      const writes = engineWrites(p)
      if (writes.some(r => !validEngineRequest(r))) throw notSent()
      grant = {id:p.id,expiresAt:Math.min(p.expiresAt,o.clock()+12_000),next:0,writes}
      try { return await run() }
      finally { grant = null }
    },
    close() {
      closed = true; grant = null
      for (const p of jobs.values()) { finish(p); p.reject(p.responding && p.job.request.method==='POST' ? new Error('Signer disconnected during submission') : notSent()) }
    },
  }
}
