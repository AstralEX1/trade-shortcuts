import { mkdirSync } from 'node:fs'
import { isIPv4 } from 'node:net'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createPersonalServer } from './personal-http.ts'
import { createDemoSigner } from './demo-snapshot.ts'
import { createStore } from './store.ts'
import { createBybit } from './bybit.ts'
import { transcribe } from './stt.ts'

const port = Number(process.env.PERSONAL_PORT ?? 8789)
const relayIp = process.env.HYBRID_EGRESS_IP
const demoTradeMode = process.env.HYBRID_DEMO_TRADING ?? 'enabled'
const personalTradeMode = process.env.HYBRID_PERSONAL_TRADING ?? 'enabled'
if (personalTradeMode !== 'enabled' && personalTradeMode !== 'paused') throw new Error('Invalid Hybrid Personal trading mode')
if (demoTradeMode !== 'enabled' && demoTradeMode !== 'paused') throw new Error('Invalid Hybrid Demo trading mode')
if (!Number.isInteger(port) || port < 1024 || port > 65535 || (relayIp && !isIPv4(relayIp))) {
  throw new Error('Invalid Hybrid relay port or egress IPv4 address')
}
let demoWritesEnabled = demoTradeMode === 'enabled'
let personalWritesEnabled = personalTradeMode === 'enabled'
const { DEMO_TESTNET_API_KEY: key, DEMO_TESTNET_API_SECRET: secret } = process.env
if (!!key !== !!secret) throw new Error('Configure both operator Testnet credentials to enable Try Demo')
const root = fileURLToPath(new URL('../data/hybrid-v2/', import.meta.url))
mkdirSync(root, { recursive: true, mode: 0o700 })
const store = createStore(join(root, 'sessions.db'))
const base = 'https://api-testnet.bybit.com'
const voiceEnabled = process.env.HYBRID_VOICE_ENABLED === '1'
const openaiKey = voiceEnabled ? process.env.OPENAI_API_KEY : undefined
const relay = createPersonalServer({
  market: createBybit({ base, key: '', secret: '', readOnly: true }),
  demoReader: key && secret ? createBybit({ base, key, secret, completePrivateReads: true, readOnly: true }) : undefined,
  store, relayIp, fullEngine: true, transcribe: openaiKey ? pcm => transcribe(pcm, openaiKey) : undefined, demoSigner: key && secret ? createDemoSigner(key, secret, { relayIp }) : undefined,
  demoWritesEnabled: () => demoWritesEnabled,
  personalWritesEnabled: () => personalWritesEnabled,
  ownerStore: owner => createStore(join(root, 'owners', owner + '.db')),
})
relay.listen(port, '127.0.0.1', () => console.log('Hybrid Testnet relay listening on loopback port ' + port + ' · voice ' + (openaiKey ? 'on' : 'off')))
function pauseTrading() {
  personalWritesEnabled = false
  demoWritesEnabled = false
}
process.on('SIGUSR2', pauseTrading)
function close() {
  pauseTrading()
  relay.close(() => store.close())
}
process.once('SIGINT', close)
process.once('SIGTERM', close)
