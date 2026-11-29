import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const run = promisify(execFile)
const fixture = fileURLToPath(new URL('./fixtures/hybrid-voice-flow.mjs', import.meta.url))

test('Hybrid app voice flow with a synthetic G2 bridge and relay', { timeout: 45_000, concurrency: true }, async t => {
  const cases = ['personal-yes', 'demo-yes', 'no', 'cancel', 'background', 'no-audio']
  await Promise.all(cases.map(scenario => t.test(scenario, async () => {
    const { stdout } = await run(process.execPath, [fixture, scenario], { timeout: 38_000, maxBuffer: 2_000_000 })
    const line = stdout.split('\n').find(value => value.startsWith('{"scenario":'))
    assert.ok(line)
    const result = JSON.parse(line)
    assert.equal(result.confirmations, scenario.endsWith('-yes') ? 1 : 0)
  })))
})
