import { fileURLToPath } from 'node:url'
import { createPersonalServer } from './personal-http.ts'
import { createStore } from './store.ts'

const uid = process.env.PERSONAL_TESTNET_UID ?? ''
const port = Number(process.env.PERSONAL_PORT ?? 8789)
if (!/^[1-9][0-9]{3,19}$/.test(uid) || !Number.isInteger(port) || port < 1024 || port > 65535) {
  throw new Error('Set PERSONAL_TESTNET_UID and choose a valid PERSONAL_PORT')
}
const store = createStore(fileURLToPath(new URL('../data/personal-poc.db', import.meta.url)))
const relay = createPersonalServer({ store, uid })
relay.listen(port, '127.0.0.1', () => console.log('Personal Testnet relay listening on loopback port ' + port))
function close() { relay.close(() => store.close()) }
process.once('SIGINT', close)
process.once('SIGTERM', close)
