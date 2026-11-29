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


test('Hybrid Demo positions are visible on G2 and read-only gestures work', { timeout: 45_000 }, async () => {
  const { stdout } = await run(process.execPath, [fixture, 'demo-positions'], { timeout: 38_000, maxBuffer: 2_000_000 })
  const line = stdout.split('\n').find(value => value.startsWith('{"scenario":'))
  assert.ok(line)
  const result = JSON.parse(line)
  assert.equal(result.positions, 3)
  assert.equal(result.gestures, true)
  assert.equal(result.confirmations, 0)
  assert.equal(result.recordings, 0)
})
