import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { serverAddress } from './src/server-address.ts'
import { verifyHybridPackInputs } from './verify-hybrid-pack.ts'
import { HOSTED_HYBRID_RELAY } from '../shared/hosted-relay.mjs'

// The first origin is the default backend; every origin is allowlisted, so Settings › Connection can switch between them.
const args = process.argv.slice(2)
const personal = args[0] === '--personal'
const hybrid = args[0] === '--hybrid'
const direct = args[0] === '--personal-direct-diagnostic'
if (personal || hybrid || direct) args.shift()
const mode = personal || hybrid ? 'personal' : direct ? 'personal-direct' : 'production'
const output = args.find(a => a.endsWith('.ehpk')) ?? (personal || hybrid || direct ? `trade-shortcuts-${hybrid ? 'hybrid' : mode}.ehpk` : 'trade-shortcuts.ehpk')
let origins: string[]
try {
  origins = args.filter(a => !a.endsWith('.ehpk')).map(serverAddress)
  if (hybrid && !origins.length) origins = [HOSTED_HYBRID_RELAY]
  if (direct) {
    if (origins.length) throw new Error()
    origins = ['https://api-testnet.bybit.com']
  }
  if (!origins.length || origins.some(o => !o.startsWith('https://') || new URL(o).origin !== o)) throw new Error()
  if ((personal || hybrid) && (origins.length !== 1 || /(?:^|\.)bybit\.com$/i.test(new URL(origins[0]).hostname))) throw new Error()
} catch {
  console.error('Usage: npm run pack -- [--personal|--hybrid] https://your-backend.example [output.ehpk]')
  console.error('       npm run pack -- --hybrid [output.ehpk] (hosted relay)')
  console.error('       npm run pack -- --personal-direct-diagnostic [output.ehpk]')
  process.exit(1)
}
const origin = origins[0]

const work = mkdtempSync(join(tmpdir(), 'trade-shortcuts-pack-'))
try {
  const dist = join(work, 'dist')
  const manifestPath = join(work, 'app.json')
  const manifest = JSON.parse(readFileSync('app/app.json', 'utf8'))
  const network = manifest.permissions.find((permission: { name: string }) => permission.name === 'network')
  network.whitelist = origins
  if (personal || hybrid || direct) {
    if (hybrid) manifest.version = '0.1.8'
    manifest.package_id = personal ? 'com.tradeshortcuts.personalpoc' : hybrid ? 'com.tradeshortcuts.hybridlite' : 'com.tradeshortcuts.personalprobe'
    manifest.name = personal ? 'Shortcuts Testnet' : hybrid ? 'Trade Shortcuts' : 'Testnet Probe'
    manifest.tagline = personal ? 'Confirm a read-backed Testnet close on G2' : hybrid ? 'Trading alerts and confirmations on G2' : 'Read-only Testnet network diagnostic'
    manifest.description = personal
      ? 'A private pilot for one BTCUSDT reduce-only Testnet close. Keys stay in the phone WebView. Confirmation uses G2 or R1.'
      : hybrid
        ? 'Build Personal Bybit Testnet shortcuts or try a bounded close on the shared Testnet account. Review exact trades on G2 by gesture or voice. Personal signing stays on the phone.'
        : 'Checks a single signed Bybit Testnet read from an installed Even Hub WebView.'
    network.desc = personal || hybrid ? 'Connects to the Trade Shortcuts Testnet relay.' : 'Reads key information from Bybit Testnet.'
    manifest.permissions = hybrid ? [network, manifest.permissions.find((permission: { name: string }) => permission.name === 'g2-microphone')] : [network]
  }
  writeFileSync(manifestPath, JSON.stringify(manifest))
  execFileSync('npm', ['run', 'build', '--', '--mode', mode, '--outDir', dist], {
    stdio: 'inherit',
    env: { ...process.env, VITE_TRADE_SHORTCUTS_BACKEND_ORIGIN: origin, VITE_APP_TOKEN: '' },
  })
  if (hybrid) verifyHybridPackInputs(dist, manifest, origin)
  execFileSync('evenhub', ['pack', manifestPath, dist, '--sdk-ver', manifest.min_sdk_version, '-o', output], { stdio: 'inherit' })
} finally {
  rmSync(work, { recursive: true, force: true })
}
