import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { test, type TestContext } from 'node:test'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createPersonalServer } from '../src/personal-http.ts'
import type { PersonalRequest } from '../src/personal-bybit.ts'
import { createStore } from '../src/store.ts'
import type { AlertRecord, Execution, Proposal } from '../src/types.ts'
import type { PersonalSnapshot } from '../../shared/personal-wire.ts'
import { template } from './removed-templates.ts'

const demoSnapshot: PersonalSnapshot = {
  account: 'Shared Testnet account', observedAt: 1_800_000_000_000, position: null,
}

type ResponseBody = Record<string, any> | any[] | null

type OwnerFixture = {
  id: string
  store: ReturnType<typeof createStore>
  common: AlertRecord
  privateAlert: AlertRecord
  equal: AlertRecord[]
  proposal: Proposal
  execution: Execution
}

async function start(t: TestContext, options: { persistentOwners?: boolean; transcribe?: (pcm: Uint8Array) => Promise<string> } = {}) {
  let now = demoSnapshot.observedAt
  const root = createStore(':memory:', () => now)
  const ownerDir = options.persistentOwners ? mkdtempSync(join(tmpdir(), 'trade-shortcuts-hybrid-owners-')) : undefined
  const owners: OwnerFixture[] = []
  let serial = 0
  const ownerStore = (owner: string): ReturnType<typeof createStore> => {
    const existing = owners.find(row => row.id === owner)
    if (existing && !ownerDir) return existing.store
    const label = existing ? existing.common.target.replace(' demo', '') : serial++ === 0 ? 'first' : 'second'
    const state = label === 'first' ? 'First edited state' : 'Second edited state'
    const common: AlertRecord = {
      id: 'shared-alert', shortcutId: 'shared-rule', version: label === 'first' ? 2 : 3, targetKey: `pos:${label}`,
      target: `${label} demo`, title: 'Demo notification', actionType: 'NOTIFY', reason: 'Fixture', matched: [],
      priority: 'NORMAL', simulated: true, delivery: { glasses: false, phone: true }, channels: ['app'],
      status: state, createdAt: now,
    }
    const privateAlert: AlertRecord = {
      ...common, id: `${label}-only-alert`, shortcutId: `${label}-rule`, version: 1, status: 'Private fixture',
    }
    const equal = [0, 1, 2].map(i => ({
      ...common, id: `${label}-equal-${i}`, shortcutId: `${label}-rule`, version: i + 1,
      status: `Equal-time ${i}`, createdAt: now + 100,
    }))
    const proposal: Proposal = {
      id: `${label}-proposal`, key: `${label}-proposal-key`, title: 'Fixture proposal', detail: '', question: 'Notify?',
      who: `${label} demo`, why: 'Fixture', alertId: privateAlert.id, shortcutId: privateAlert.shortcutId, version: 1,
      targetKey: privateAlert.targetKey, terms: { type: 'notify' }, simulated: true, priority: 'NORMAL', status: 'PENDING',
      createdAt: now, expiresAt: now + 60_000,
    }
    const execution: Execution = {
      id: `${label}-execution`, proposalId: proposal.id, idempotencyKey: `${label}-idempotency`, terms: { type: 'notify' },
      status: 'SIMULATED', message: 'Fixture', filledQty: 0, avgPrice: 0, terminal: true, createdAt: now, updatedAt: now,
    }
    const fixture = existing ?? { id: owner, store: undefined as unknown as ReturnType<typeof createStore>, common, privateAlert, equal, proposal, execution }
    if (!existing) owners.push(fixture)
    const path = ownerDir ? join(ownerDir, owner + '.db') : ':memory:'
    const store = createStore(path, () => now)
    fixture.store = store
    for (const alert of [common, privateAlert, ...equal]) store.saveAlert(alert)
    store.saveProposal(proposal)
    store.saveExecution(execution)
    return store
  }
  const exchangeRequests: string[] = []
  const transmit = async (request: PersonalRequest): Promise<Response> => {
    exchangeRequests.push(request.url.pathname)
    throw new Error('Unexpected exchange request in Demo isolation test')
  }
  let demoReads = 0
  const server = createPersonalServer({ store: root, clock: () => now,
    demoSnapshot: async () => { demoReads++; return { ...demoSnapshot, observedAt: now } }, transmit, ownerStore, transcribe: options.transcribe })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()))
    root.close()
    if (ownerDir) rmSync(ownerDir, { recursive: true, force: true })
  })
  const address = server.address() as AddressInfo
  const base = `http://127.0.0.1:${address.port}`
  const call = async (method: string, path: string, body?: unknown, token = '') => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body !== undefined ? { 'content-type': body instanceof Uint8Array ? 'application/octet-stream' : 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : body instanceof Uint8Array ? body as BodyInit : JSON.stringify(body),
    })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) as ResponseBody : null }
  }
  return { call, owners, exchangeRequests, demoReads: () => demoReads, setNow: (at: number) => { now = at } }
}

test('two Demo guests have isolated owner CRUD, history, details and cursors', async t => {
  const { call, owners, exchangeRequests } = await start(t)
  const create = async () => call('POST', '/api/v1/personal/session', { mode: 'demo' })
  const aLease = (await create()).body as Record<string, any>
  const bLease = (await create()).body as Record<string, any>
  assert.ok(typeof aLease.token === 'string' && typeof aLease.resumeToken === 'string')
  assert.ok(typeof bLease.token === 'string' && typeof bLease.resumeToken === 'string')

  assert.equal((await call('POST', '/api/v1/personal/demo', {}, aLease.token)).status, 200)
  assert.equal((await call('POST', '/api/v1/personal/demo', {}, bLease.token)).status, 200)

  const aHistory = await call('GET', '/api/v1/owner/history', undefined, aLease.token)
  const bHistory = await call('GET', '/api/v1/owner/history', undefined, bLease.token)
  assert.equal(aHistory.status, 200)
  assert.equal(bHistory.status, 200)
  assert.equal(owners.length, 2)
  const a = owners[0]
  const b = owners[1]
  assert.equal(a.common.id, b.common.id)
  assert.notEqual(a.common.version, b.common.version)
  assert.notEqual(a.common.status, b.common.status)
  assert.equal((aHistory.body as any[]).find(row => row.id === a.common.id).version, a.common.version)
  assert.equal((bHistory.body as any[]).find(row => row.id === b.common.id).version, b.common.version)

  const firstPage = await call('GET', `/api/v1/owner/history?limit=2`, undefined, aLease.token)
  assert.deepEqual((firstPage.body as any[]).map(row => row.id), [a.equal[2].id, a.equal[1].id])
  const cursor = (firstPage.body as any[]).at(-1)
  const nextPage = await call('GET', `/api/v1/owner/history?before=${cursor.createdAt}&beforeId=${cursor.id}&limit=1`, undefined, aLease.token)
  assert.deepEqual((nextPage.body as any[]).map(row => row.id), [a.equal[0].id])
  const notifications = await call('GET', `/api/v1/owner/notifications?after=${a.equal[0].createdAt}&afterId=${a.equal[0].id}`, undefined, aLease.token)
  assert.deepEqual((notifications.body as any[]).map(row => row.id), [a.equal[1].id, a.equal[2].id])

  const made = await call('POST', '/api/v1/owner/shortcuts', { ...template(9), name: 'First guest rule' }, aLease.token)
  assert.equal(made.status, 201)
  const shortcutId = (made.body as Record<string, any>).id
  assert.ok(typeof shortcutId === 'string')
  assert.equal((await call('GET', '/api/v1/owner/shortcuts', undefined, aLease.token)).status, 200)
  const bShortcuts = (await call('GET', '/api/v1/owner/shortcuts', undefined, bLease.token)).body as any[]
  assert.equal(bShortcuts.some(row => row.id === shortcutId), false)

  for (const request of [
    ['GET', `/api/v1/owner/shortcuts/${shortcutId}`],
    ['POST', `/api/v1/owner/shortcuts/${shortcutId}/pause`],
    ['DELETE', `/api/v1/owner/shortcuts/${shortcutId}?version=1`],
  ] as const) {
    const body = request[0] === 'POST' ? { version: 1 } : undefined
    assert.equal((await call(request[0], request[1], body, bLease.token)).status, 404)
  }
  assert.equal((await call('GET', `/api/v1/owner/history/${a.privateAlert.id}`, undefined, bLease.token)).status, 404)
  assert.equal((await call('GET', `/api/v1/owner/history?before=${a.privateAlert.createdAt}&beforeId=${a.privateAlert.id}`, undefined, bLease.token)).status, 404)
  assert.equal((await call('GET', `/api/v1/owner/notifications?after=${a.privateAlert.createdAt}&afterId=${a.privateAlert.id}`, undefined, bLease.token)).status, 404)
  assert.equal((await call('GET', `/api/v1/owner/proposals/${a.proposal.id}/execution`, undefined, aLease.token)).status, 200)
  assert.equal((await call('GET', `/api/v1/owner/proposals/${a.proposal.id}/execution`, undefined, bLease.token)).status, 404)
  assert.equal((await call('GET', `/api/v1/owner/executions/${a.execution.id}`, undefined, bLease.token)).status, 404)
  assert.equal((await call('POST', `/api/v1/owner/proposals/${a.proposal.id}/pick`, { size: 1, leverage: 1 }, bLease.token)).status, 404)
  assert.equal((await call('POST', `/api/v1/owner/proposals/${a.proposal.id}/confirm`, { idempotencyKey: 'foreign' }, bLease.token)).status, 404)
  assert.equal((await call('POST', `/api/v1/owner/proposals/${a.proposal.id}/dismiss`, { by: 'app' }, bLease.token)).status, 404)
  assert.deepEqual(exchangeRequests, [])
})

test('resume rotates a Demo lease, requires rebind, and disconnect revokes both capabilities', async t => {
  const { call, owners, exchangeRequests } = await start(t, { persistentOwners: true })
  const first = (await call('POST', '/api/v1/personal/session', { mode: 'demo' })).body as Record<string, any>
  assert.equal((await call('POST', '/api/v1/personal/demo', {}, first.token)).status, 200)
  const made = await call('POST', '/api/v1/owner/shortcuts', { ...template(9), name: 'Persisted guest rule' }, first.token)
  assert.equal(made.status, 201)
  const shortcutId = (made.body as Record<string, any>).id
  assert.ok(typeof shortcutId === 'string')
  assert.equal((await call('GET', '/api/v1/owner/history', undefined, first.token)).status, 200)
  const rotatedResult = await call('POST', '/api/v1/personal/resume', {}, first.resumeToken)
  assert.equal(rotatedResult.status, 200)
  const rotated = rotatedResult.body as Record<string, any>
  assert.ok(typeof rotated.token === 'string' && typeof rotated.resumeToken === 'string')
  assert.ok(rotated.generation > first.generation)

  assert.equal((await call('GET', '/api/v1/owner/shortcuts', undefined, first.token)).status, 404)
  assert.equal((await call('GET', '/api/v1/owner/shortcuts', undefined, rotated.token)).status, 404)
  assert.equal((await call('POST', '/api/v1/personal/demo', {}, rotated.token)).status, 200)
  const persistedShortcuts = await call('GET', '/api/v1/owner/shortcuts', undefined, rotated.token)
  assert.equal(persistedShortcuts.status, 200)
  assert.ok((persistedShortcuts.body as any[]).some(row => row.id === shortcutId))
  const persistedHistory = await call('GET', '/api/v1/owner/history', undefined, rotated.token)
  assert.ok((persistedHistory.body as any[]).some(row => row.id === owners[0].common.id && row.version === owners[0].common.version))
  assert.equal((await call('POST', '/api/v1/personal/resume', {}, first.resumeToken)).status, 404)

  assert.equal((await call('POST', '/api/v1/personal/disconnect', {}, rotated.token)).status, 200)
  assert.equal((await call('GET', '/api/v1/personal/history', undefined, rotated.token)).status, 404)
  assert.equal((await call('GET', '/api/v1/owner/history', undefined, rotated.token)).status, 404)
  assert.equal((await call('POST', '/api/v1/personal/resume', {}, rotated.resumeToken)).status, 404)
  assert.deepEqual(exchangeRequests, [])
})


test('two bound Demo guests share one short-lived snapshot read', async t => {
  const { call, demoReads, setNow } = await start(t)
  const guests = await Promise.all([1, 2].map(() => call('POST', '/api/v1/personal/session', { mode: 'demo' })))
  const read = (lease: typeof guests[number]) => call('POST', '/api/v1/personal/demo', {}, (lease.body as {token: string}).token)
  assert.deepEqual((await Promise.all(guests.map(read))).map(res => res.status), [200, 200])
  assert.equal(demoReads(), 1)
  setNow(demoSnapshot.observedAt + 2100)
  assert.equal((await read(guests[0])).status, 200)
  assert.equal(demoReads(), 2)
})

test('aggregate monitoring bursts leave the reconciliation lane available', async t => {
  const { call, setNow } = await start(t)
  const join = async () => {
    const lease = await call('POST', '/api/v1/personal/session', { mode: 'demo' })
    return (lease.body as { token: string }).token
  }
  const [a, b] = await Promise.all([join(), join()])
  const monitor = (token: string) => call('POST', '/api/v1/personal/demo', {}, token)
  for (let i = 0; i < 40; i++) {
    assert.equal((await monitor(a)).status, 200)
    assert.equal((await monitor(b)).status, 200)
  }
  assert.equal((await monitor(b)).status, 429)
  assert.equal((await call('GET', '/api/v1/personal/history', undefined, b)).status, 200)
  setNow(demoSnapshot.observedAt + 5000)
  assert.equal((await monitor(b)).status, 200)
})


test('Hybrid voice is authenticated, bounded, silent-safe and cannot submit exchange writes', async t => {
  let transcriptions = 0
  const { call, exchangeRequests } = await start(t, { transcribe: async () => { transcriptions++; return 'Да.' } })
  const lease = (await call('POST', '/api/v1/personal/session', { mode: 'demo' })).body as Record<string, any>
  assert.equal(lease.voice, true)
  const pcm = new Uint8Array(9600)
  new Int16Array(pcm.buffer).fill(2000)
  const voice = '/api/v1/owner/voice'
  assert.equal((await call('POST', voice, pcm)).status, 404)
  assert.equal((await call('POST', voice, pcm, lease.token)).status, 404)
  assert.equal((await call('POST', '/api/v1/personal/demo', {}, lease.token)).status, 200)
  assert.deepEqual((await call('POST', voice, new Uint8Array(9600), lease.token)).body, { heard: '', answer: null, close: null })
  assert.equal(transcriptions, 0)
  const answer = await call('POST', voice, pcm, lease.token)
  assert.equal(answer.status, 200)
  assert.deepEqual(answer.body, { heard: 'Да.', answer: 'yes', close: null })
  assert.equal(transcriptions, 1)
  assert.deepEqual(exchangeRequests, [])
  assert.equal((await call('POST', '/api/v1/personal/disconnect', {}, lease.token)).status, 200)
  assert.equal((await call('POST', voice, pcm, lease.token)).status, 404)
})
