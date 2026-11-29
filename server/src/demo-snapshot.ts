import {
  encodeOperation, personalClose, validPersonalPosition, PERSONAL_FRESH_MS, PERSONAL_SYMBOL, PERSONAL_WINDOW_MS, signingBytes,
  type PersonalEnvelope, type PersonalOperation, type PersonalReview, type PersonalSnapshot,
} from '../../shared/personal-wire.ts'
import { sign } from './bybit.ts'
import { createPersonalBybit, PersonalRequestNotSent, type PersonalRequest } from './personal-bybit.ts'
import { personalPosition, verifyPersonalKey } from './personal-state.ts'

const ACCOUNT = 'Shared Testnet account'
const positionOps = [{ kind: 'accountInfo' }, { kind: 'positions', symbol: PERSONAL_SYMBOL }] as const
type DemoSnapshotOptions = {
  now?: () => number
  relayIp?: string
  transmit?: (request: PersonalRequest) => Promise<Response>
}

export type DemoSigner = {
  read(): Promise<{ snapshot: PersonalSnapshot; accountId: string; writable: boolean }>
  close(review: PersonalReview, deadline: number, active: () => boolean): Promise<unknown>
  orderEvidence(accountId: string, orderLinkId: string): Promise<unknown[]>
}

export function createDemoSigner(apiKey: string, secret: string, options: DemoSnapshotOptions = {}): DemoSigner {
  const now = options.now ?? Date.now
  const exchange = createPersonalBybit(options.transmit)
  let lastSignedAt = 0
  let pinnedUid: string | undefined
  const envelope = (operation: PersonalOperation): PersonalEnvelope => {
    const timestamp = Math.max(now(), lastSignedAt + 1)
    lastSignedAt = timestamp
    const { payload } = encodeOperation(operation)
    const auth = { apiKey, timestamp, recvWindow: PERSONAL_WINDOW_MS }
    return { ...auth, payload, signature: sign(secret, new TextDecoder().decode(signingBytes(auth, payload))) }
  }
  const read = (operation: PersonalOperation) => exchange(operation, operation.kind === 'instruments' ? undefined : envelope(operation))

  const identity = async () => {
    const keyInfo = await read({ kind: 'keyInfo' })
    const uid = verifyPersonalKey(keyInfo, apiKey, pinnedUid, now(), options.relayIp, true)
    pinnedUid ??= uid
    const writable = !!keyInfo && typeof keyInfo === 'object' && 'readOnly' in keyInfo && keyInfo.readOnly === 0
    return { accountId: 'testnet:' + uid, writable }
  }
  const snapshot = async () => {
    const observedAt = now()
    const verified = await identity()
    const [account, positions, instruments] = await Promise.all([...positionOps.map(read), read({ kind: 'instruments' })])
    if (now() - observedAt >= PERSONAL_FRESH_MS) throw new Error('Bybit Testnet snapshot is stale')
    return { ...verified, snapshot: { account: ACCOUNT, observedAt, position: personalPosition(account, positions, instruments) } }
  }
  return {
    read: snapshot,
    close(review, deadline, active) {
      if (!active() || !validPersonalPosition(review.snapshot.position) || now() >= deadline) throw new PersonalRequestNotSent()
      const operation = personalClose(review)
      return exchange(operation, envelope(operation), deadline, active)
    },
    async orderEvidence(accountId, orderLinkId) {
      if ((await identity()).accountId !== accountId) throw new Error('Shared account changed')
      const ref = { symbol: PERSONAL_SYMBOL, orderLinkId } as const
      const results = await Promise.allSettled([read({ kind: 'orderByRef', ...ref }), read({ kind: 'orderHistory', ...ref })])
      return results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
    },
  }
}

export function createDemoSnapshot(apiKey: string, secret: string, options: DemoSnapshotOptions = {}) {
  const signer = createDemoSigner(apiKey, secret, options)
  return async (): Promise<PersonalSnapshot> => (await signer.read()).snapshot
}
