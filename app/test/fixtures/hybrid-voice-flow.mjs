import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { build } from 'esbuild'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

const scenario = process.argv[2]
const bounded = scenario === 'demo-yes'
const successful = bounded || scenario === 'personal-yes'
const elements = new Map()
const windows = new EventTarget()
globalThis.window = windows
globalThis.document = Object.assign(new EventTarget(), {
  hidden: false,
  getElementById(id) {
    if (!elements.has(id)) elements.set(id, { dataset: {}, textContent: '', innerHTML: '' })
    return elements.get(id)
  },
})
let nativeEvent = () => {}
let recordings = 0
let transcriptions = 0
let confirmations = 0
let dismissals = 0
let confirmedAt = 0
let firstYesAt = 0
let client
const status = { connectType: 'connected', isWearing: true, isInCase: false }
globalThis.__voiceFixtureBridge = {
  async createStartUpPageContainer() { return 0 },
  async rebuildPageContainer() { return true },
  async textContainerUpgrade() { return true },
  async updateImageRawData() { return 'success' },
  async getDeviceInfo() { return { status } },
  async getLocalStorage() { return '' },
  async setLocalStorage() { return true },
  onEvenHubEvent(fn) { nativeEvent = fn },
  onDeviceStatusChanged() {},
  async audioControl(on) {
    if (on) {
      recordings++
      const attempt = recordings
      if (attempt === 2 && scenario === 'background') setTimeout(() => windows.dispatchEvent(new Event('blur')), 50)
      else if (!(attempt === 2 && scenario === 'no-audio')) {
        setTimeout(() => {
          const pcm = new Uint8Array(9600)
          if (attempt === 1 || scenario === 'cancel') new Int16Array(pcm.buffer).fill(2000)
          nativeEvent({ audioEvent: { audioPcm: pcm } })
        }, 100)
      }
    }
    return true
  },
}
globalThis.__voiceFixtureConnect = async c => {
  client = c
  if (bounded) {
    await c.tryDemo()
    await c.requestReview()
  } else await c.connect('fixture-key-123', 'synthetic-key-no-external-access')
}
const cardId = '00000000-0000-4000-8000-000000000001'
const orderLinkId = 'hl-' + '1'.repeat(32)
const terms = { type: 'order', symbol: 'BTCUSDT', side: 'Sell', qty: '0.004', positionIdx: 0, reduceOnly: true, orderLinkId }
const expiresAt = Date.now() + 60_000
const card = { id: cardId, key: 'voice-fixture', title: 'Fixture close', detail: 'Fixture', question: 'Close 100% · 0.004 BTC?', who: 'BTC long', why: 'liquidation distance 2.4%', reasonType: 'NEAR_LIQUIDATION', alertId: 'a1', shortcutId: 's1', version: 1, targetKey: 'pos:BTCUSDT:0:1', terms, simulated: false, priority: 'CRITICAL', status: 'PENDING', createdAt: Date.now(), expiresAt }
const pos = { symbol: 'BTCUSDT', side: 'Buy', positionIdx: 0, epoch: '1', qty: '0.004', markPrice: '50000', qtyStep: '0.001', minQty: '0.001', maxQty: '1', minNotional: '5' }
const snapshot = () => ({ account: bounded ? 'Shared Testnet account' : '…1234', observedAt: Date.now(), position: bounded ? pos : null, canTrade: true, ...(!bounded && { fullEngine: true }) })
const receipt = () => ({ id: 'e1', proposalId: cardId, orderLinkId, requestedQty: '0.004', status: 'FILLED', terminal: true, filledQty: 0.004, avgPrice: 49900, updatedAt: Date.now(), detail: '' })
const execution = () => ({ id: 'e1', proposalId: cardId, idempotencyKey: 'lens:' + cardId, terms, status: 'FILLED', message: '', filledQty: 0.004, avgPrice: 49900, receipt: '0.004 → 0 BTC', createdAt: confirmedAt, updatedAt: Date.now(), terminal: true })
globalThis.fetch = async (url, init = {}) => {
  const path = new URL(String(url), 'https://fixture.invalid').pathname
  const method = init.method ?? 'GET'
  if (path.endsWith('/personal/session')) return Response.json({ mode: bounded ? 'demo' : 'personal', token: 'fixture-bearer', resumeToken: 'fixture-resume', voice: true, fullEngine: !bounded })
  if (path.endsWith('/personal/connect-ticket')) return Response.json({ ticket: 'fixture-ticket', issuedAt: Date.now() })
  if (path.endsWith('/personal/read') || path.endsWith('/personal/demo')) return Response.json({ connection: snapshot() })
  if (path.endsWith('/personal/demo-review')) return Response.json({ review: { id: cardId, orderLinkId, expiresAt: Date.now() + 30_000, snapshot: snapshot() } })
  if (path.endsWith('/personal/engine-work')) return Response.json({ jobs: [] })
  if (path.endsWith('/personal/history')) return Response.json({ history: confirmations ? [receipt()] : [] })
  if (path.endsWith('/owner/state')) return Response.json({ positions: [], balance: null, card: confirmations || dismissals ? null : card, pending: confirmations || dismissals ? 0 : 1, toast: null, error: null, updatedAt: Date.now(), source: 'Synthetic Testnet', voice: true })
  if (path.endsWith('/owner/voice')) {
    assert.equal(init.headers.Authorization, 'Bearer fixture-bearer')
    assert.equal(init.headers['Content-Type'], 'application/octet-stream')
    assert.ok(init.body instanceof Uint8Array && init.body.length >= 9600)
    transcriptions++
    if (transcriptions === 1) {
      if (scenario === 'no') return Response.json({ heard: 'No.', answer: 'no', close: null })
      firstYesAt = Date.now()
      return Response.json({ heard: 'Да.', answer: 'yes', close: null })
    }
    if (scenario === 'cancel') return Response.json({ heard: 'Нет.', answer: 'no', close: null })
    return Response.json({ heard: '', answer: null, close: null })
  }
  if (path.endsWith('/demo-confirm') || path.endsWith('/confirm')) {
    assert.equal(method, 'POST')
    assert.equal(init.headers.Authorization, 'Bearer fixture-bearer')
    assert.equal(confirmations, 0)
    confirmedAt = Date.now()
    confirmations++
    return Response.json(bounded ? { receipt: receipt() } : { ok: true, executionId: 'e1' })
  }
  if (path.endsWith('/dismiss')) { dismissals++; return Response.json({ ok: true }) }
  if (path.endsWith('/executions/e1')) return Response.json(execution())
  throw new Error('Unexpected synthetic route: ' + path)
}

async function until(label, predicate, timeout = 25_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (predicate()) return
    await sleep(100)
  }
  assert.fail(label + ': ' + JSON.stringify({ scenario, recordings, transcriptions, confirmations, dismissals, preview: elements.get('preview')?.textContent, clientMessage: client?.state.message }))
}

const dir = await mkdtemp(join(tmpdir(), 'trade-shortcuts-hybrid-voice-'))
try {
  const outfile = join(dir, 'app.mjs')
  await build({
    entryPoints: [resolve('app/src/main.ts')], outfile, bundle: true, format: 'esm', platform: 'node',
    define: { 'import.meta.env': JSON.stringify({ DEV: false, MODE: 'personal', VITE_TRADE_SHORTCUTS_BACKEND_ORIGIN: 'https://fixture.invalid' }) },
    plugins: [{
      name: 'synthetic-device-and-phone',
      setup(b) {
        b.onResolve({ filter: /^@evenrealities\/even_hub_sdk$/ }, a => ({ path: a.path, namespace: 'sdk-fixture' }))
        b.onLoad({ filter: /.*/, namespace: 'sdk-fixture' }, () => ({ contents:
          'class DTO { constructor(data) { Object.assign(this, data) } }\n' +
          'export { DTO as TextContainerProperty, DTO as CreateStartUpPageContainer, DTO as RebuildPageContainer, DTO as TextContainerUpgrade, DTO as ImageContainerProperty, DTO as ImageRawDataUpdate, DTO as MenuContainerProperty, DTO as MenuItemProperty };\n' +
          'export const ImageRawDataUpdateResult={success:"success"}, AudioInputSource={Glasses:0}, OsEventTypeList={CLICK_EVENT:0,SCROLL_TOP_EVENT:1,SCROLL_BOTTOM_EVENT:2,DOUBLE_CLICK_EVENT:3,FOREGROUND_ENTER_EVENT:4,FOREGROUND_EXIT_EVENT:5,SYSTEM_EXIT_EVENT:6,ABNORMAL_EXIT_EVENT:7};\n' +
          'export const waitForEvenAppBridge=async()=>globalThis.__voiceFixtureBridge;' }))
        b.onResolve({ filter: /^\.\/(phone\/(index|settings)|personal-phone)\.ts$/ }, a => ({ path: a.path, namespace: 'phone-fixture' }))
        b.onLoad({ filter: /.*/, namespace: 'phone-fixture' }, () => ({ contents:
          'export const startPhonePage=o=>o.hybrid({},{}); export const enableGlassesTest=()=>{}; export const mountPersonalPhone=(root,client)=>{void globalThis.__voiceFixtureConnect(client);return ()=>{};}; export const mountPersonalDirectPhone=()=>{}; export const personalStatus=r=>r.status;' }))
      },
    }],
  })
  await import(pathToFileURL(outfile).href)
  await until('Microphone opened for the displayed review', () => recordings >= 1)
  if (successful) {
    await until('One spoken yes leads to one submission', () => confirmations === 1)
    assert.equal(transcriptions, 2)
    assert.ok(confirmedAt - firstYesAt >= 4900, 'confirmation skipped cancellation window')
    await until('Result reached the lens', () => /Closed 0\.004 BTC/.test(elements.get('preview')?.textContent ?? ''), 5000)
    assert.doesNotMatch(elements.get('preview').textContent, /> OK/)
  } else if (scenario === 'no') {
    await until('No dismissed the review', () => dismissals === 1)
    assert.equal(recordings, 1)
  } else {
    await until('Cancellation microphone opened', () => recordings === 2)
    await sleep(6500)
    assert.equal(confirmations, 0)
    if (scenario === 'cancel') assert.equal(transcriptions, 2)
    else assert.equal(transcriptions, 1)
  }
  assert.equal(confirmations, successful ? 1 : 0)
  console.log(JSON.stringify({ scenario, recordings, transcriptions, confirmations, dismissals }))
} finally {
  await rm(dir, { recursive: true, force: true })
}
process.exit(0)
