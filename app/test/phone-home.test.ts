import { test } from 'node:test'
import assert from 'node:assert/strict'
import { accountLabel } from '../src/phone/account-label.ts'

test('phone account labels keep Personal Testnet, shared Demo and browser Paper distinct', () => {
  assert.equal(accountLabel('Testnet · monitoring paused', true), 'Bybit · Testnet')
  assert.equal(accountLabel('Shared Testnet account · notification monitoring', true), 'Bybit · Demo')
  assert.equal(accountLabel('Paper', true), 'Paper')
})
