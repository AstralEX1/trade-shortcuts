import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'

const out = process.env.SANDBOX_EVIDENCE ?? '.server-tmp/sandbox-evidence'
const origin = process.env.SANDBOX_URL ?? 'http://127.0.0.1:5199/'
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ headless: true })
try {
  for (const scenario of ['liquidation', 'half', 'volume']) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.addInitScript(() => {
      if (window === window.top) { window.__lensTrace = []; return }
      let bridge
      Object.defineProperty(window, 'flutter_inappwebview', {
        configurable: true,
        get: () => bridge,
        set(value) {
          bridge = value
          if (!value?.callHandler) return
          const handler = value.callHandler.bind(value)
          value.callHandler = (name, raw) => {
            const request = JSON.parse(raw)
            const trace = window.top.__lensTrace
            if (['createStartUpPageContainer', 'rebuildPageContainer'].includes(request.method)) {
              const boxes = request.data?.textObject ?? []
              const frame = boxes.find(b => b.containerName === 'frame')
              trace.push({ method: request.method, frame: frame && [frame.xPosition, frame.yPosition, frame.width, frame.height], boxes: boxes.map(b => [b.containerName, b.content]) })
            } else if (request.method === 'textContainerUpgrade') {
              trace.push({ method: request.method, name: request.data?.containerName, content: request.data?.content })
            }
            return handler(name, raw)
          }
        },
      })
    })
    const label = () => page.locator('#lens').getAttribute('aria-label')
    const waitLabel = pattern => page.waitForFunction(p => new RegExp(p, 'i').test(document.querySelector('#lens')?.getAttribute('aria-label') ?? ''), pattern, { timeout: 60_000 })
    async function capture(name) {
      const data = await page.locator('#lens').evaluate(canvas => canvas.toDataURL('image/png').split(',')[1])
      await writeFile(out + '/' + scenario + '-' + name + '-lens.png', Buffer.from(data, 'base64'))
      await page.screenshot({ path: out + '/' + scenario + '-' + name + '-page.png' })
    }
    try {
      await page.goto(origin + '#' + scenario)
      await page.locator('#scenario-play').waitFor({ state: 'visible' })
      await page.waitForFunction(() => !document.querySelector('#scenario-play')?.disabled)
      await capture('01-start')
      await page.locator('#scenario-play').click()
      await waitLabel(scenario === 'volume' ? '> OK' : '> Dismiss')
      const before = await label()
      await capture('02-alert')
      if (scenario === 'volume') {
        await waitLabel('^(?!.*> OK).*Even G2 display')
      } else {
        await waitLabel('Closed 0\\.025 BTC|Filled 0\\.025 BTC')
        const after = await label()
        assert.doesNotMatch(after, /> (?:OK|Dismiss|Close)/)
        await capture('03-filled')
        const trace = await page.evaluate(() => window.__lensTrace)
        const firstFrame = trace.findIndex(e => e.frame && e.boxes.some(([name, text]) => name === 'opt1' && /> Dismiss/.test(text)))
        assert.ok(firstFrame >= 0, 'missing original notification frame')
        const lastFill = trace.findIndex((e, i) => i > firstFrame && e.name === 'why' && /Closed|Filled/.test(e.content))
        assert.ok(lastFill > firstFrame, 'fill must be a text upgrade in the original notification')
        assert.equal(trace.slice(firstFrame + 1, lastFill + 1).filter(e => e.method === 'rebuildPageContainer').length, 0, 'notification was rebuilt during execution')
        await waitLabel('^(?!.*(?:Closed|Filled) 0\\.025 BTC).*Even G2 display')
        await capture('04-auto-return')
        await writeFile(out + '/' + scenario + '-trace.json', JSON.stringify({ before, after, trace }, null, 2))
      }
      assert.deepEqual(errors, [])
    } catch (error) {
      await capture('failure').catch(() => {})
      await writeFile(out + '/' + scenario + '-failure.json', JSON.stringify({ label: await label().catch(() => null), errors, trace: await page.evaluate(() => window.__lensTrace).catch(() => null) }, null, 2))
      throw error
    } finally { await page.close() }
  }
} finally { await browser.close() }
