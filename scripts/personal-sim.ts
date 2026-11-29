import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import type { AddressInfo } from 'node:net'
import { join, relative, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { createServer as viteServer, type ViteDevServer } from 'vite'
import { createDemoSigner } from '../server/src/demo-snapshot.ts'
import type { PersonalRequest } from '../server/src/personal-bybit.ts'
import { FakeExchange } from '../server/src/fake-exchange.ts'
import { createPersonalServer } from '../server/src/personal-http.ts'
import { createStore } from '../server/src/store.ts'

const uid = '12345'
const apiKey = 'synthetic-simulator-key'
const secret = 'synthetic-simulator-secret'
const scenario = process.env.PERSONAL_SIM_SCENARIO ?? 'full'
assert.ok(scenario === 'full' || scenario === 'background' || scenario === 'demo', `Unsupported PERSONAL_SIM_SCENARIO: ${scenario}`)
const simPort = Number(process.env.PERSONAL_SIM_PORT ?? 9899)
const simOrigin = 'http://127.0.0.1:' + simPort
const evidenceDir = resolve(process.env.SIM_EVIDENCE ?? '.server-tmp/hybrid-verification')
const demoScenario = scenario === 'demo'
const evidenceName = demoScenario ? 'demo-full' : 'personal-' + scenario
const store = createStore(':memory:')
const ownerStore = createStore(':memory:')
const phases = new Set<string>()
const screenshots: string[] = []
let writes = 0
let orderLinkId = ''
let executionId = ''
let reportFill = false
let personalConnectAttempts = 0
let leakedFixtureSecret = false
const reply = (result: unknown) => Response.json({ retCode: 0, result })
const rows = (list: unknown[]) => reply({ category: 'linear', nextPageCursor: '', list })

async function transmit(request: PersonalRequest) {
  assert.equal(request.url.origin, 'https://api-testnet.bybit.com')
  const payload = request.body ?? request.url.search.slice(1)
  const { headers } = request
  if (request.url.pathname !== '/v5/market/instruments-info') {
    assert.equal(headers['X-BAPI-API-KEY'], apiKey)
    const message = headers['X-BAPI-TIMESTAMP'] + apiKey + '3000' + payload
    assert.equal(headers['X-BAPI-SIGN'], createHmac('sha256', secret).update(message).digest('hex'))
  }
  switch (request.url.pathname) {
    case '/v5/user/query-api': return reply({ apiKey, readOnly: 0, type: 1, userID: 12345,
      expiredAt: '1970-01-01T00:00:00Z', permissions: { ContractTrade: ['Order', 'Position'] } })
    case '/v5/account/info': return reply({ unifiedMarginStatus: 5, marginMode: 'REGULAR_MARGIN', isMasterTrader: false })
    case '/v5/position/list': return rows([{ symbol: 'BTCUSDT', positionIdx: 0, side: 'Buy', size: '0.004', seq: 12, markPrice: '50000', liqPrice: '49000' }])
    case '/v5/market/instruments-info': return rows([{ symbol: 'BTCUSDT', status: 'Trading', contractType: 'LinearPerpetual',
      settleCoin: 'USDT', lotSizeFilter: { qtyStep: '0.001', minOrderQty: '0.001', maxMktOrderQty: '100', minNotionalValue: '5' } }])
    case '/v5/order/create': {
      assert.equal(request.canSend?.(), true)
      const order = JSON.parse(payload)
      const execution = store.openExecutions()[0]
      assert.equal(execution?.status, 'SUBMITTING')
      executionId = execution.id
      assert.equal(order.qty, '0.004')
      assert.equal(order.side, 'Sell')
      assert.equal(order.reduceOnly, true)
      orderLinkId = order.orderLinkId
      writes++
      throw new Error('Fixture: no exchange response after dispatch')
    }
    case '/v5/order/realtime': return rows([])
    case '/v5/order/history': return rows(reportFill ? [{ symbol: 'BTCUSDT', positionIdx: 0, orderType: 'Market',
      side: 'Sell', reduceOnly: true, qty: '0.004', orderLinkId, orderId: 'simulated-bybit-order',
      orderStatus: 'Filled', cumExecQty: '0.004', avgPrice: '49900' }] : [])
    default: assert.fail('Unexpected fixture exchange path')
  }
}

const relay = createPersonalServer({
  store, uid, market: new FakeExchange(), ownerStore: () => ownerStore, transmit,
  ...(demoScenario && { demoSigner: createDemoSigner(apiKey, secret, { transmit }) }),
})

const browserFixture = `
const scenario = ${JSON.stringify(scenario)}
const read = id => document.getElementById(id)?.textContent ?? ''
const button = id => document.getElementById(id)
const byText = (selector, value) => Array.from(document.querySelectorAll(selector)).find(el => el.textContent.trim() === value)
let step = 0
let submitted = false
const signal = name => void fetch('/__personal-fixture/' + name, { method: 'POST' }).catch(() => {})
let previousStatus = ''
window.addEventListener('focus', () => signal('window-focus'))
window.addEventListener('blur', () => signal('window-blur'))
document.addEventListener('visibilitychange', () => signal(document.hidden ? 'window-hidden' : 'window-visible'))
setInterval(() => {
  const status = read('personal-status')
  if (status && status !== previousStatus) {
    previousStatus = status
    const phase = status.startsWith('Could not verify') ? 'connection-failed'
      : status.startsWith('Review unavailable') ? 'review-failed'
      : status.startsWith('Review ended') ? 'review-lost'
      : status.startsWith('Testnet connected') ? 'connected' : ''
    if (phase) signal(phase)
  }
  if (!document.hidden && !document.hasFocus()) window.focus()
  if (!submitted && scenario === 'demo' && button('personal-demo')?.disabled === false) {
    submitted = true
    if (button('personal-key').value || button('personal-secret').value) return
    button('personal-demo').click()
    signal('demo-started')
    signal(document.hidden || !document.hasFocus() ? 'started-unfocused' : 'started-focused')
  }
  if (!submitted && scenario !== 'demo' && button('personal-connect')?.disabled === false) {
    submitted = true
    button('personal-key').value = ${JSON.stringify(apiKey)}
    button('personal-secret').value = ${JSON.stringify(secret)}
    button('personal-connect').click()
    signal('crypto')
    signal(document.hidden || !document.hasFocus() ? 'started-unfocused' : 'started-focused')
  }
  if (scenario === 'demo' && step === 0 && status === 'Shared Testnet account connected' &&
    read('personal-history').includes('No receipts in this session') && button('personal-review')?.disabled === false) {
    step = 4
    signal('demo-connected-empty-history')
    button('personal-review').click()
  }
  if (scenario !== 'demo' && step === 0 && status === 'Testnet connected') {
    const open = byText('a', 'Open Shortcuts')
    if (open && !open.hidden) { step = 1; open.click() }
  }
  if (step === 1) {
    const template = document.querySelector('button[aria-label*="full close"]')
    if (template) { step = 2; template.click() }
  }
  if (step === 2) {
    const add = byText('button', 'Add shortcut')
    if (add && !add.disabled) { step = 3; add.click() }
  }
  if (step === 3) {
    const toggle = document.querySelector('main:not([hidden]) .tile__switch[aria-checked="false"]')
    if (toggle) { step = 4; toggle.click(); signal('rule-enabled') }
  }
  if (step === 4 && read('preview').includes('> Dismiss')) {
    step = 5
    signal(scenario === 'demo' ? 'demo-review' : 'automatic-review')
    if (scenario === 'background') {
      // The simulator cannot background a WebView; blur exercises the same lifecycle fence.
      window.dispatchEvent(new Event('blur'))
      signal('background-review')
    }
  }
  if (scenario === 'background') {
    if (step === 5 && read('personal-status').startsWith('Review ended')) {
      step = 6
      signal('background-rejected')
    }
    return
  }
  if (step === 5 && read('personal-history').includes('Dismissed') && button('personal-review')?.disabled === false) {
    step = 6
    signal('dismissed')
    button('personal-review').click()
  }
  if (step === 6 && read('preview').includes('> Dismiss')) {
    step = 7
    signal('manual-review')
  }
  if (step === 7 && read('preview').includes('> Close 100% · 0.004 BTC')) {
    step = 8
    signal('selected')
  }
  if (step === 8 && read('personal-history').includes('Outcome unknown') && read('personal-status').includes('Reply lost')) {
    step = 9
    signal('unknown')
  }
  if (step === 9 && read('personal-history').includes('Filled 0.004 BTC') && read('personal-history').includes('simulated-bybit-order')) {
    step = 10
    location.hash = '#/history'
    signal('filled')
  }
  if (step === 10 && button('personal-history')?.getClientRects().length) {
    step = 11
    signal('history-visible')
  }
}, 100)
`

async function until(label: string, predicate: () => boolean | Promise<boolean>, ms = 15_000) {
  const end = Date.now() + ms
  while (Date.now() < end) {
    if (await predicate()) return
    await wait(180)
  }
  throw new Error('Timed out waiting for ' + label)
}

type ConsoleEntry = { level?: string; message?: string }
async function saveScreenshot(name: string, type: 'glasses' | 'webview' = 'glasses') {
  const res = await fetch(`${simOrigin}/api/screenshot/${type}`, { signal: AbortSignal.timeout(12_000) })
  assert.ok(res.ok, `screenshot ${type} failed: ${res.status}`)
  const png = Buffer.from(await res.arrayBuffer())
  assert.equal(png.subarray(1, 4).toString(), 'PNG')
  if (type === 'glasses') {
    assert.equal(png.readUInt32BE(16), 576)
    assert.equal(png.readUInt32BE(20), 288)
  }
  const path = join(evidenceDir, `${evidenceName}-${name}.${type}.png`)
  await writeFile(path, png)
  screenshots.push(relative(process.cwd(), path))
  return png
}

async function consoleEntries(): Promise<ConsoleEntry[]> {
  const res = await fetch(`${simOrigin}/api/console`, { signal: AbortSignal.timeout(2_000) })
  if (!res.ok) return []
  const data = await res.json() as { entries?: ConsoleEntry[] }
  return data.entries ?? []
}

async function stopOwned(child: ChildProcess | undefined) {
  if (!child || child.exitCode !== null) return
  child.kill('SIGTERM')
  await Promise.race([
    new Promise<void>(resolve => child.once('exit', () => resolve())),
    wait(2_000),
  ])
  if (child.exitCode === null) child.kill('SIGKILL')
}

await mkdir(evidenceDir, { recursive: true })
let vite: ViteDevServer | undefined
let simulator: ChildProcess | undefined
let outcome: 'passed' | 'failed' = 'failed'
let failureKind = ''
let capturedConsole: ConsoleEntry[] = []
try {
  const ping = () => fetch(simOrigin + '/api/ping', { signal: AbortSignal.timeout(800) }).then(res => res.ok, () => false)
  if (await ping()) throw new Error('Simulator automation port is already in use')
  await new Promise<void>(resolve => relay.listen(0, '127.0.0.1', resolve))
  const port = (relay.address() as AddressInfo).port
  process.env.PERSONAL_PORT = String(port)
  process.env.VITE_TRADE_SHORTCUTS_BACKEND_ORIGIN = ''
  vite = await viteServer({
    configFile: 'app/vite.config.ts', mode: 'personal', server: { host: '127.0.0.1', port: 5197, strictPort: false },
    plugins: [{
      name: 'personal-test-fixture',
      transformIndexHtml: () => [{ tag: 'script', attrs: { type: 'module' }, children: browserFixture, injectTo: 'body' }],
      configureServer(vite) {
        vite.middlewares.use((req, res, next) => {
          if (req.url?.startsWith('/__personal-fixture/') && req.method === 'POST') {
            phases.add(req.url.split('/').at(-1)!)
            res.writeHead(204).end()
          } else next()
        })
      },
    }],
  })
  // Drop the first submit reply after the relay has already journaled the unknown outcome.
  relay.prependListener('request', (req, res) => {
    if (req.method === 'POST') {
      let body = ''
      req.on('data', chunk => { body += chunk })
      req.on('end', () => { leakedFixtureSecret ||= body.includes(secret) })
    }
    if (req.url === '/api/v1/personal/connect-ticket') personalConnectAttempts++
    if (req.url !== (demoScenario ? '/api/v1/personal/demo-confirm' : '/api/v1/personal/submit')) return
    const finish = res.end.bind(res)
    res.end = ((body: unknown) => {
      if (writes === 1) { req.socket.destroy(); return res }
      return finish(body)
    }) as typeof res.end
  })
  await vite.listen()
  const webPort = (vite.httpServer!.address() as AddressInfo).port
  const binaryName = process.platform === 'win32' ? 'evenhub-simulator.exe' : 'evenhub-simulator'
  const simulatorBin = process.env.PERSONAL_SIM_BIN ||
    createRequire(import.meta.url).resolve(`@evenrealities/sim-${process.platform}-${process.arch}/bin/${binaryName}`)
  simulator = spawn(simulatorBin,
    [`http://127.0.0.1:${webPort}/`, '--automation-port', String(simPort), '--no-aid'], { stdio: 'ignore' })
  await until('simulator', ping)
  const input = async (action: string) => {
    const res = await fetch(simOrigin + '/api/input', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }), signal: AbortSignal.timeout(3000),
    })
    assert.ok(res.ok)
  }
  await until('WebView start', () => phases.has('started-focused') || phases.has('started-unfocused'), 40_000)
  await until('WebView onboarding', () => phases.has(demoScenario ? 'demo-started' : 'crypto'))
  const firstReview = demoScenario ? 'demo-review' : 'automatic-review'
  await until('first review', () => phases.has(firstReview), 40_000)
  await wait(1400)
  if (scenario === 'background') {
    await saveScreenshot('background-review')
    await until('background review rejection', () => phases.has('background-rejected'))
    await input('down')
    await input('click')
    await wait(500)
    assert.equal(writes, 0)
    await saveScreenshot('background-rejected')
  } else {
    await saveScreenshot(firstReview)
    await input('click')
    await until('dismissed History entry', () => phases.has('dismissed'))
    assert.equal(writes, 0)
    await until('manual review after Dismiss', () => phases.has('manual-review'))
    await wait(1400)
    const initial = await saveScreenshot('manual-review')
    await until('confirm selection', async () => {
      if (phases.has('selected')) return true
      await input('down')
      await wait(850)
      return phases.has('selected')
    })
    const selected = await saveScreenshot('selected-review')
    assert.ok(!initial.equals(selected), 'glasses frame did not change after selecting confirm')
    await input('click')
    await input('click')
    await until('unknown History after lost reply', () => phases.has('unknown'))
    assert.equal(writes, 1)
    reportFill = true
    await until('exchange-verified History fill', () => phases.has('filled'))
    assert.equal(writes, 1)
    const execution = store.execution(executionId)
    assert.equal(execution?.status, 'FILLED')
    assert.equal(execution.filledQty, 0.004)
    await saveScreenshot('filled-receipt')
    await until('History visible in the phone UI', () => phases.has('history-visible'))
    await wait(750)
    await saveScreenshot('history', 'webview')
    if (demoScenario) {
      assert.equal(personalConnectAttempts, 0)
      assert.ok(phases.has('demo-connected-empty-history'))
    }
  }
  capturedConsole = await consoleEntries()
  const unexpected = capturedConsole.filter(e => /\[(?:uncaught|unhandledrejection)\]/.test(e.message ?? ''))
  assert.equal(unexpected.length, 0, 'Unexpected WebView errors')
  assert.equal(leakedFixtureSecret, false, 'Fixture secret reached the relay')
  outcome = 'passed'
  console.log(`Simulator ${scenario} passed with ${writes} fixture writes.`)
} catch (error) {
  failureKind = error instanceof Error ? error.name : 'unknown'
  await saveScreenshot('debug-glasses').catch(() => {})
  await saveScreenshot('debug-webview', 'webview').catch(() => {})
  throw error
} finally {
  console.log('Simulator signals: ' + [...phases].join(', '))
  if (!capturedConsole.length) capturedConsole = await consoleEntries().catch(() => [])
  await stopOwned(simulator)
  await vite?.close()
  relay.closeAllConnections()
  relay.close()
  const execution = executionId ? store.execution(executionId) : null
  const journal = (execution ? [execution] : []).map(e => ({ id: e.id, proposalId: e.proposalId, status: e.status,
    filledQty: e.filledQty, avgPrice: e.avgPrice, orderId: e.orderId, terminal: e.terminal,
    orderLinkId: e.terms.type === 'order' ? e.terms.orderLinkId : undefined }))
  await writeFile(join(evidenceDir, `${evidenceName}-journal.json`), JSON.stringify(journal, null, 2) + '\n')
  await writeFile(join(evidenceDir, `${evidenceName}-summary.json`), JSON.stringify({
    scenario, outcome, failureKind: failureKind || undefined, phases: [...phases], writes, personalConnectAttempts,
    orderLinkIdPresent: !!orderLinkId, screenshots,
    console: { entries: capturedConsole.length,
      fetchFailures: capturedConsole.filter(e => /^\[fetch\]/.test(e.message ?? '')).length,
      unexpectedErrors: capturedConsole.filter(e => /\[(?:uncaught|unhandledrejection)\]/.test(e.message ?? '')).length },
  }, null, 2) + '\n')
  ownerStore.close()
  store.close()
}
