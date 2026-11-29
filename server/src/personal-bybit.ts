import { lookup } from 'node:dns/promises'
import { request } from 'node:https'
import { BlockList } from 'node:net'
import { encodeOperation, type PersonalEnvelope, type PersonalOperation } from '../../shared/personal-wire.ts'
import { assertTestnet } from './bybit.ts'

const ORIGIN = 'https://api-testnet.bybit.com'
assertTestnet(ORIGIN)
const UNAVAILABLE = 'Bybit Testnet unavailable'
const MAX_RESPONSE_BYTES = 128 * 1024
const nonPublic = new BlockList()
for (const [prefix, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
] as const) nonPublic.addSubnet(prefix, bits)

export type PersonalRequest = { url: URL; method: 'GET' | 'POST'; body?: string; headers: Record<string, string>; expiresAt?: number; canSend?: () => boolean }

export class PersonalRequestNotSent extends Error {
  constructor() { super('Authorization ended before transmission'); this.name = 'PersonalRequestNotSent' }
}

export function endPersonalRequest(
  req: { end(body?: string): unknown; destroy(error: Error): unknown },
  body: string | undefined, expiresAt: number | undefined, signal: AbortSignal, now = Date.now, canSend?: () => boolean,
) {
  if (signal.aborted || (canSend && !canSend()) || (expiresAt !== undefined && now() >= expiresAt)) req.destroy(new PersonalRequestNotSent())
  else req.end(body)
}

async function transmitBybit(o: PersonalRequest): Promise<Response> {
  const remaining = o.expiresAt === undefined ? 4000 : o.expiresAt - Date.now()
  if (remaining <= 0) throw new PersonalRequestNotSent()
  const signal = AbortSignal.timeout(Math.min(remaining, 4000))
  // Resolve through the system resolver once and pin the public IPv4 address for this request.
  // TLS continues to validate the fixed Bybit hostname.
  const answer = await Promise.race([
    lookup(o.url.hostname, { family: 4 }),
    new Promise<null>(resolve => signal.addEventListener('abort', () => resolve(null), { once: true })),
  ]).catch(() => null)
  if (!answer || signal.aborted || (o.expiresAt !== undefined && Date.now() >= o.expiresAt) || nonPublic.check(answer.address)) {
    throw new PersonalRequestNotSent()
  }
  return new Promise((resolve, reject) => {
    let sent = false
    const req = request(o.url, {
      method: o.method, headers: o.headers, family: 4, agent: false, signal,
      lookup: (_host, _options, cb) => cb(null, answer.address, 4),
    }, res => {
      let size = 0
      const chunks: Uint8Array[] = []
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_RESPONSE_BYTES) req.destroy(new Error(UNAVAILABLE))
        else chunks.push(chunk)
      })
      res.on('error', reject)
      res.on('end', () => {
        const status = res.statusCode ?? 502
        const body = status === 204 || status === 205 || status === 304 ? null : Buffer.concat(chunks).toString('utf8')
        if (status < 200 || status > 599) reject(new Error(UNAVAILABLE))
        else resolve(new Response(body, { status }))
      })
    })
    req.on('error', error => reject(sent ? error : new PersonalRequestNotSent()))
    req.on('socket', socket => {
      socket.once('secureConnect', () => {
        endPersonalRequest({
          end(body) { sent = true; req.end(body) },
          destroy(error) { req.destroy(error) },
        }, o.body, o.expiresAt, signal, Date.now, o.canSend)
      })
    })
  })
}

export class PersonalBybitError extends Error {
  readonly code: number
  constructor(code: number) {
    super('Bybit Testnet rejected the request (' + code + ')')
    this.code = code
  }
}

export function createPersonalBybit(transmit: (request: PersonalRequest) => Promise<Response> = transmitBybit) {
  let blockedUntil = 0
  return async (op: PersonalOperation, env?: PersonalEnvelope, deadline = Infinity, canSend?: () => boolean): Promise<unknown> => {
    if (op.kind !== 'instruments' && !env) throw new Error(UNAVAILABLE)
    if (Date.now() < blockedUntil) throw new PersonalRequestNotSent()
    const { path, method, payload } = encodeOperation(op)
    if (env && env.payload !== payload) throw new Error(UNAVAILABLE)
    const bytes = env?.payload ?? payload
    const headers = env ? {
      'X-BAPI-API-KEY': env.apiKey,
      'X-BAPI-TIMESTAMP': String(env.timestamp),
      'X-BAPI-RECV-WINDOW': String(env.recvWindow),
      'X-BAPI-SIGN': env.signature,
    } : {} as Record<string, string>
    if (method === 'POST') headers['Content-Type'] = 'application/json'
    try {
      const res = await transmit({
        url: new URL(path + (method === 'GET' && bytes ? '?' + bytes : ''), ORIGIN),
        method, headers, canSend, ...(method === 'POST' && { body: bytes }),
        ...(env && { expiresAt: Math.min(deadline, env.timestamp + env.recvWindow) }),
      })
      if (res.status === 403) blockedUntil = Date.now() + 10 * 60_000
      else if (res.status === 429) blockedUntil = Date.now() + 10_000
      if (!res.ok || res.redirected) throw new Error(UNAVAILABLE)
      const data = await res.json() as { retCode?: unknown; result?: unknown }
      if (!Number.isSafeInteger(data.retCode) || Math.abs(data.retCode as number) > 999_999) throw new Error(UNAVAILABLE)
      if (data.retCode === 10006) blockedUntil = Date.now() + 10_000
      if (data.retCode !== 0) throw new PersonalBybitError(data.retCode as number)
      return data.result
    } catch (error) {
      if (error instanceof PersonalBybitError || error instanceof PersonalRequestNotSent) throw error
      throw new Error(UNAVAILABLE)
    }
  }
}
