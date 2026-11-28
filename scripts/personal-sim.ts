import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { createHmac } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import { createServer as viteServer, type ViteDevServer } from 'vite'
import { createPersonalServer } from '../server/src/personal-http.ts'
import { createStore } from '../server/src/store.ts'

const uid = '12345'
const apiKey = 'synthetic-simulator-key'
const secret = 'synthetic-simulator-secret'
const simPort = Number(process.env.PERSONAL_SIM_PORT ?? 9899)
const simOrigin = 'http://127.0.0.1:' + simPort
const store = createStore(':memory:')
const phases = new Set<string>()
let writes = 0
let orderLinkId = ''
let reportFill = false
const reply = (result: unknown) => Response.json({ retCode: 0, result })
const rows = (list: unknown[]) => reply({ category: 'linear', nextPageCursor: '', list })

const relay = createPersonalServer({
  store, uid,
  async transmit(request) {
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
      case '/v5/position/list': return rows([{ symbol: 'BTCUSDT', positionIdx: 0, side: 'Buy', size: '0.004', seq: 12, markPrice: '50000' }])
      case '/v5/market/instruments-info': return rows([{ symbol: 'BTCUSDT', status: 'Trading', contractType: 'LinearPerpetual',
        settleCoin: 'USDT', lotSizeFilter: { qtyStep: '0.001', minOrderQty: '0.001', maxMktOrderQty: '100', minNotionalValue: '5' } }])
      case '/v5/order/create': {
        const order = JSON.parse(payload)
        const execution = store.openExecutions()[0]
        assert.equal(execution?.status, 'SUBMITTING')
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
  },
})

const browserFixture = `
const read = id => document.getElementById(id)?.textContent ?? ''
const button = id => document.getElementById(id)
let step = 0
let submitted = false
const signal = name => fetch('/__personal-fixture/' + name, { method: 'POST' })
let previousStatus = ''
window.addEventListener('focus', () => void signal('window-focus'))
window.addEventListener('blur', () => void signal('window-blur'))
document.addEventListener('visibilitychange', () => void signal(document.hidden ? 'window-hidden' : 'window-visible'))
setInterval(() => {
  const status = read('personal-status')
  if (status && status !== previousStatus) {
    previousStatus = status
    const phase = status.startsWith('Could not verify') ? 'connection-failed'
      : status.startsWith('Review unavailable') ? 'review-failed'
      : status.startsWith('Review ended') ? 'review-lost'
      : status.startsWith('Testnet connected') ? 'connected' : ''
    if (phase) void signal(phase)
  }
  if (!submitted && button('personal-connect')?.disabled === false) {
    submitted = true
    button('personal-key').value = ${JSON.stringify(apiKey)}
    button('personal-secret').value = ${JSON.stringify(secret)}
    button('personal-connect').click()
    void signal('crypto')
    void signal(document.hasFocus() ? 'started-focused' : 'started-unfocused')
  }
  if (step === 0 && read('personal-status') === 'Testnet connected' && button('personal-review')?.disabled === false) {
    step = 1
    button('personal-review').click()
  }
  if (step === 1 && read('preview').includes('> Dismiss')) {
    step = 2
    void signal('first-review')
  }
  if (step === 2 && read('personal-history').includes('Dismissed') && button('personal-review')?.disabled === false) {
    step = 3
    void signal('dismissed')
    button('personal-review').click()
  }
  if (step === 3 && read('preview').includes('> Dismiss')) {
    step = 4
    void signal('second-review')
  }
  if (step === 4 && read('preview').includes('> Sell 0.004 BTC')) {
    step = 5
    void signal('selected')
  }
  if (step === 5 && read('personal-history').includes('Outcome unknown') && read('personal-status').includes('Reply lost')) {
    step = 6
    void signal('unknown')
  }
  if (step === 6 && read('personal-history').includes('Filled 0.004 BTC') && read('personal-history').includes('simulated-bybit-order')) {
    step = 7
    void signal('filled')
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

let vite: ViteDevServer | undefined
let simulator: ChildProcess | undefined
try {
  const ping = () => fetch(simOrigin + '/api/ping', { signal: AbortSignal.timeout(800) }).then(res => res.ok, () => false)
  if (await ping()) throw new Error('Simulator automation port is already in use')
  await new Promise<void>(resolve => relay.listen(0, '127.0.0.1', resolve))
  const port = (relay.address() as AddressInfo).port
  process.env.PERSONAL_PORT = String(port)
  process.env.VITE_TRADE_SHORTCUTS_BACKEND_ORIGIN = ''
  vite = await viteServer({
    configFile: 'app/vite.config.ts', mode: 'personal', server: { host: '127.0.0.1', port: 5197, strictPort: true },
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
    if (req.url !== '/api/v1/personal/submit') return
    const finish = res.end.bind(res)
    res.end = ((body: unknown) => {
      if (writes === 1) { req.socket.destroy(); return res }
      return finish(body)
    }) as typeof res.end
  })
  await vite.listen()
  simulator = spawn('node_modules/.bin/evenhub-simulator', ['http://127.0.0.1:5197/', '--automation-port', String(simPort)], { stdio: 'ignore' })
  await until('simulator', ping)
  const input = async (action: string) => {
    const res = await fetch(simOrigin + '/api/input', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) })
    assert.ok(res.ok)
  }
  const glassImage = async () => Buffer.from(await (await fetch(simOrigin + '/api/screenshot/glasses')).arrayBuffer())
  await until('WebView diagnostics', () => phases.has('crypto'))
  await until('first review', () => phases.has('first-review'))
  await wait(1400)
  const initial = await glassImage()
  assert.equal(initial.subarray(1, 4).toString(), 'PNG')
  await input('click')
  await until('dismissed History entry', () => phases.has('dismissed'))
  assert.equal(writes, 0)
  await until('second review', () => phases.has('second-review'))
  await wait(1400)
  // The DOM preview can lead the actual frame while the bridge is still transferring the icon.
  // Down always selects the same choice, so retry only that harmless input across the swipe gate.
  await until('confirm selection', async () => {
    if (phases.has('selected')) return true
    await input('down')
    await wait(850)
    return phases.has('selected')
  })
  await until('updated glasses frame', async () => !initial.equals(await glassImage()))
  await wait(500)
  await input('click')
  await input('click')
  await until('unknown History after lost reply', () => phases.has('unknown'))
  assert.equal(writes, 1)
  reportFill = true
  await until('exchange-verified History fill', () => phases.has('filled'))
  assert.equal(writes, 1)
  console.log('Personal simulator passed: Web Crypto, G2 review, Dismiss (0 writes), duplicate tap and lost reply (1 write), unknown → verified History fill.')
} finally {
  console.log('Simulator signals: ' + [...phases].join(', '))
  simulator?.kill()
  await vite?.close()
  relay.closeAllConnections()
  relay.close()
  store.close()
}
