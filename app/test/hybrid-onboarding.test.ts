import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPersonalClient } from '../src/personal-client.ts'

test('Try Demo joins through its own lease without private-key input or a confirm path', async () => {
  const routes: string[] = []
  const client = createPersonalClient({
    foreground: () => true, changed: () => {}, now: () => 1000,
    async request(route, _token, body) {
      routes.push(route)
      if (route === 'session') {
        assert.deepEqual(body, { mode: 'demo' })
        return { token: 'demo-fixture-token', resumeToken: 'demo-fixture-resume', generation: 1, expiresAt: 50_000 }
      }
      if (route === 'demo') return { connection: { account: 'Shared Testnet account', observedAt: 1000, position: null } }
      if (route === 'history') return { history: [] }
      if (route === 'disconnect') return {}
      assert.fail('Unexpected onboarding route: ' + route)
    },
    sign: async () => assert.fail('Try Demo must not access the local signer'),
  })
  await client.tryDemo()
  assert.equal(client.state.mode, 'demo')
  assert.equal(client.state.snapshot?.account, 'Shared Testnet account')
  await client.requestReview()
  assert.deepEqual(routes, ['session', 'demo', 'history'])
  await client.disconnect()
  assert.equal(client.state.mode, null)
  assert.deepEqual(routes, ['session', 'demo', 'history', 'disconnect'])
})

test('cold launch starts empty and a rotated in-memory capability requires a new Personal key proof', async () => {
  const calls: string[] = []
  let rotated = false
  let rejectNextRead = false
  const client = createPersonalClient({
    foreground: () => true, changed: () => {}, now: () => 1000,
    async request(route, bearer) {
      calls.push(route)
      switch (route) {
        case 'session': return { token: 'active', resumeToken: 'fixture-resume', mode: 'personal' }
        case 'resume':
          assert.equal(bearer, 'fixture-resume')
          rotated = true
          return { token: 'rotated', resumeToken: 'replacement', generation: 2, mode: 'personal' }
        case 'connect-ticket':
          assert.equal(bearer, rotated ? 'rotated' : 'active')
          return { ticket: 'fixture-ticket', issuedAt: 1000 }
        case 'read':
          if (rejectNextRead) { rejectNextRead = false; throw new Error('Wrong key') }
          return { connection: { account: '…1234', observedAt: 1000, position: null } }
        case 'history': return { history: [] }
        default: assert.fail('Unexpected lease route: ' + route)
      }
    },
  })
  assert.equal(client.state.snapshot, null)
  await client.connect('fixture-key', 'fixture-secret')
  await client.resume()
  assert.equal(client.state.snapshot, null)
  assert.deepEqual(client.state.history, [])
  rejectNextRead = true
  await client.connect('fixture-key', 'wrong-fixture')
  await client.connect('fixture-key', 'fixture-secret')
  assert.deepEqual(client.state.snapshot, { account: '…1234', observedAt: 1000, position: null })
  assert.deepEqual(calls, ['session', 'connect-ticket', 'read', 'history', 'resume', 'connect-ticket', 'read', 'connect-ticket', 'read', 'history'])
})
