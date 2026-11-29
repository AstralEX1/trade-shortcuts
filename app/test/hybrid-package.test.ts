import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { verifyHybridPackInputs } from '../verify-hybrid-pack.ts'

const origin = 'https://hybrid-fixture.example.invalid'
const manifest = { permissions: [{ name: 'network', whitelist: [origin] }, { name: 'g2-microphone' }] }

function dist(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'hybrid-package-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'assets'))
  mkdirSync(join(root, 'licenses'))
  writeFileSync(join(root, 'licenses/Inter.txt'), 'Fixture font license')
  writeFileSync(join(root, 'favicon.svg'), '<svg/>')
  writeFileSync(join(root, 'index.html'), '<script type="module" src="/assets/app.js"></script>')
  writeFileSync(join(root, 'assets/app.js'), 'const relay = ' + JSON.stringify(origin))
  return root
}

test('Hybrid pack inputs have a bundled entry and exactly one expected network origin', t => {
  const root = dist(t)
  assert.doesNotThrow(() => verifyHybridPackInputs(root, manifest, origin))
  assert.throws(() => verifyHybridPackInputs(root, { permissions: [manifest.permissions[0]] }, origin), /microphone permission/)
  assert.throws(() => verifyHybridPackInputs(root, { permissions: [...manifest.permissions, { name: 'microphone' }] }, origin), /network permission/)
  assert.throws(() => verifyHybridPackInputs(root, manifest, 'https://other.example.invalid'), /network permission/)
})

test('Hybrid pack input rejects external code, inline handlers and missing script assets', t => {
  const root = dist(t)
  for (const html of [
    '<script src="//other.example.invalid/client.js"></script>',
    '<script src="https://other.example.invalid/client.js"></script>',
    '<script src="/assets/app.js">alert(1)</script>',
    '<script type="module">alert(1)</script>',
    '<script src="/assets/missing.js"></script>',
    '<script src=//other.example.invalid/client.js src="/assets/app.js"></script>',
    '<script src="/assets/app.js"></script><link rel=stylesheet rel="icon" href="/favicon.svg">',
    '<script src="/assets/app.js"></script><body onload="alert(1)">',
    '<script src="/assets/app.js"></script><link rel="modulepreload" href="//other.example.invalid/module.js">',
  ]) {
    writeFileSync(join(root, 'index.html'), html)
    assert.throws(() => verifyHybridPackInputs(root, manifest, origin), /HTML/)
  }
})

test('Hybrid pack input rejects private files, symlinks and direct exchange clients', t => {
  const root = dist(t)
  writeFileSync(join(root, '.env'), 'SYNTHETIC_CANARY=fixture')
  assert.throws(() => verifyHybridPackInputs(root, manifest, origin), /unexpected asset/i)
  rmSync(join(root, '.env'))
  symlinkSync(join(root, 'index.html'), join(root, 'assets/extra.js'))
  assert.throws(() => verifyHybridPackInputs(root, manifest, origin), /unexpected asset/i)
  rmSync(join(root, 'assets/extra.js'))
  writeFileSync(join(root, 'assets/app.js'), 'const relay = ' + JSON.stringify(origin) + '; fetch("https://api-testnet.bybit.com/v5/order/create")')
  assert.throws(() => verifyHybridPackInputs(root, manifest, origin), /exchange endpoint/)
})

test('Hybrid pack inputs accept bundled links and reject other external HTML and CSS resources', t => {
  const root = dist(t)
  const index = join(root, 'index.html')
  const style = join(root, 'assets/app.css')
  const entry = '<script type="module" src="/assets/app.js"></script>'
  writeFileSync(join(root, 'assets/font.woff2'), 'Fixture font')
  writeFileSync(style, '@font-face { src: url(./font.woff2) }')
  writeFileSync(index, entry + '<link rel="stylesheet" href="/assets/app.css"><link rel="modulepreload" href="/assets/app.js"><link rel="icon" href="/favicon.svg">')
  assert.doesNotThrow(() => verifyHybridPackInputs(root, manifest, origin))
  for (const html of [
    '<img src="https://other.example.invalid/image.png">',
    '<img srcset="//other.example.invalid/image.png 1x">',
    '<meta http-equiv="refresh" content="0; url=https://other.example.invalid/">',
    '<style>body{background:url(//other.example.invalid/image.png)}</style>',
  ]) {
    writeFileSync(index, entry + html)
    assert.throws(() => verifyHybridPackInputs(root, manifest, origin), /HTML/)
  }
  writeFileSync(index, entry)
  for (const css of [
    '@import "https://other.example.invalid/theme.css";',
    'body{background: url(//other.example.invalid/image.png)}',
    'body{background: url("/assets/missing.png")}',
  ]) {
    writeFileSync(style, css)
    assert.throws(() => verifyHybridPackInputs(root, manifest, origin), /CSS/)
  }
})
