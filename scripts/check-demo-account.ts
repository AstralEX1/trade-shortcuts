import { isIPv4 } from 'node:net'
import { createDemoSigner } from '../server/src/demo-snapshot.ts'
import { PersonalBybitError, PersonalRequestNotSent } from '../server/src/personal-bybit.ts'
import { HttpError } from '../server/src/http.ts'

const { DEMO_TESTNET_API_KEY: key, DEMO_TESTNET_API_SECRET: secret, HYBRID_EGRESS_IP: relayIp } = process.env
const safeValidationMessages = new Set([
  'Use a Testnet key without IP restrictions or allow the relay IPv4 address in its Bybit IP allowlist',
  'Use a Testnet HMAC key with only Contract Order and Position permissions',
  'The pilot requires UTA 2.0 cross margin',
  'Incomplete position or instrument data',
  'Unsupported Testnet instrument',
  'The pilot requires a one-way BTCUSDT position',
  'Invalid Testnet position or instrument limits',
])

if (!key || !secret) {
  console.error('Demo account check: both operator Testnet credentials must be configured in this process.')
  process.exitCode = 1
} else if (relayIp && !isIPv4(relayIp)) {
  console.error('Demo account check: HYBRID_EGRESS_IP must be a valid IPv4 address.')
  process.exitCode = 1
} else {
  try {
    const { snapshot, writable } = await createDemoSigner(key, secret, { relayIp }).read()
    console.log('Demo account read: OK')
    console.log('BTCUSDT position present:', snapshot.position !== null)
    console.log('Key permits order writes:', writable)
    console.log('No orders submitted; service trading flags were not changed.')
  } catch (error) {
    const reason = error instanceof PersonalBybitError ? 'Bybit Testnet rejected a read (retCode ' + error.code + ')'
      : error instanceof PersonalRequestNotSent ? 'Read was not transmitted or was blocked (network, timeout, or rate-limit guard)'
      : error instanceof HttpError && safeValidationMessages.has(error.message) ? error.message
      : error instanceof Error && error.message === 'Bybit Testnet snapshot is stale' ? 'Bybit Testnet snapshot is stale'
      : 'Bybit Testnet unavailable or invalid response'
    console.error('Demo account check failed:', reason)
    process.exitCode = 1
  }
}
