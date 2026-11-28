import {
  encodeOperation, PERSONAL_FRESH_MS, PERSONAL_SYMBOL, PERSONAL_WINDOW_MS, signingBytes,
  type PersonalEnvelope, type PersonalOperation, type PersonalSnapshot,
} from '../../shared/personal-wire.ts'
import { sign } from './bybit.ts'
import { createPersonalBybit, type PersonalRequest } from './personal-bybit.ts'
import { personalPosition, verifyPersonalKey } from './personal-state.ts'

const ACCOUNT = 'Shared Testnet account'
const positionOps = [{ kind: 'accountInfo' }, { kind: 'positions', symbol: PERSONAL_SYMBOL }] as const
type DemoSnapshotOptions = {
  now?: () => number
  relayIp?: string
  transmit?: (request: PersonalRequest) => Promise<Response>
}

export function createDemoSnapshot(apiKey: string, secret: string, options: DemoSnapshotOptions = {}) {
  const now = options.now ?? Date.now
  const exchange = createPersonalBybit(options.transmit)
  let lastSignedAt = 0
  const envelope = (operation: PersonalOperation): PersonalEnvelope => {
    const timestamp = Math.max(now(), lastSignedAt + 1)
    lastSignedAt = timestamp
    const { payload } = encodeOperation(operation)
    const auth = { apiKey, timestamp, recvWindow: PERSONAL_WINDOW_MS }
    return { ...auth, payload, signature: sign(secret, new TextDecoder().decode(signingBytes(auth, payload))) }
  }
  const read = (operation: PersonalOperation) => exchange(operation, operation.kind === 'instruments' ? undefined : envelope(operation))

  return async (): Promise<PersonalSnapshot> => {
    const observedAt = now()
    const keyInfo = await read({ kind: 'keyInfo' })
    verifyPersonalKey(keyInfo, apiKey, undefined, now(), options.relayIp, true)
    const [account, positions, instruments] = await Promise.all([...positionOps.map(read), read({ kind: 'instruments' })])
    if (now() - observedAt >= PERSONAL_FRESH_MS) throw new Error('Bybit Testnet snapshot is stale')
    return { account: ACCOUNT, observedAt, position: personalPosition(account, positions, instruments) }
  }
}
