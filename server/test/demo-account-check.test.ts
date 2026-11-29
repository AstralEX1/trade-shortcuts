import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'

test('Demo account diagnostic fails safely without credentials or with an invalid relay IP', () => {
  const env = { ...process.env, DEMO_TESTNET_API_KEY: '', DEMO_TESTNET_API_SECRET: '', HYBRID_EGRESS_IP: '' }
  const missing = spawnSync(process.execPath, ['scripts/check-demo-account.ts'], { env, encoding: 'utf8' })
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /both operator Testnet credentials/)
  const invalid = spawnSync(process.execPath, ['scripts/check-demo-account.ts'], {
    env: { ...env, DEMO_TESTNET_API_KEY: 'fixture-key', DEMO_TESTNET_API_SECRET: 'fixture-secret', HYBRID_EGRESS_IP: 'not-an-ip' },
    encoding: 'utf8',
  })
  assert.equal(invalid.status, 1)
  assert.match(invalid.stderr, /valid IPv4 address/)
  assert.doesNotMatch(invalid.stdout + invalid.stderr, /fixture-key|fixture-secret/)
})
