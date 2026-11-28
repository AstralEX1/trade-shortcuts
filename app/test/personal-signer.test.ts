import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { test } from 'node:test'

const fixture = 'test-only HMAC ✓'
const auth = { apiKey: 'synthetic-key', timestamp: 1_800_000_000_012, recvWindow: 3000 }
const expected = (payload: string) =>
  createHmac('sha256', fixture).update('1800000000012synthetic-key3000' + payload).digest('hex')

test('Personal signer preserves canonical query and JSON bytes and cannot export the key', async () => {
  const { importPersonalKey, signPersonal } = await import('../src/personal-signer.ts')
  const { encodeOperation } = await import('../../shared/personal-wire.ts')
  const key = await importPersonalKey(fixture)
  assert.equal(key.extractable, false)
  assert.deepEqual(key.usages, ['sign'])
  await assert.rejects(crypto.subtle.exportKey('raw', key), { name: 'InvalidAccessException' })

  const cases = [
    [{ kind: 'keyInfo' }, ''],
    [{ kind: 'positions', symbol: 'BTCUSDT', cursor: 'a +/=%☃' },
      'category=linear&symbol=BTCUSDT&limit=50&cursor=a+%2B%2F%3D%25%E2%98%83'],
    [{ kind: 'reduceOnlyMarketClose', symbol: 'BTCUSDT', side: 'Sell', qty: '0.010', positionIdx: 0, orderLinkId: 'hl-example' },
      '{"category":"linear","symbol":"BTCUSDT","side":"Sell","orderType":"Market","qty":"0.010","positionIdx":0,"reduceOnly":true,"orderLinkId":"hl-example","slippageToleranceType":"Percent","slippageTolerance":"0.50"}'],
  ] as const
  for (const [operation, payload] of cases) {
    assert.equal(encodeOperation(operation).payload, payload)
    assert.equal((await signPersonal(key, auth, operation)).signature, expected(payload))
  }
})
