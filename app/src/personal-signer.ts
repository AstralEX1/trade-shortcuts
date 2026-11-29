import { encodeOperation, signingBytes, type PersonalAuth, type PersonalEnvelope, type PersonalOperation } from '../../shared/personal-wire.ts'

export async function importPersonalKey(secret: string): Promise<CryptoKey> {
  const bytes = new TextEncoder().encode(secret)
  try {
    return await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  } finally {
    bytes.fill(0)
  }
}

export async function signPersonal(key: CryptoKey, auth: PersonalAuth, operation: PersonalOperation): Promise<PersonalEnvelope> {
  const { payload } = encodeOperation(operation)
  const digest = await crypto.subtle.sign('HMAC', key, signingBytes(auth, payload))
  const signature = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
  return { apiKey: auth.apiKey, timestamp: auth.timestamp, recvWindow: auth.recvWindow, payload, signature }
}
