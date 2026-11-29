import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

type Manifest = { permissions?: { name?: string; whitelist?: string[] }[] }
const allowedAsset = /^(?:index\.html|favicon\.svg|licenses\/(?:Inter|Phosphor)\.txt|assets\/[\w.-]+\.(?:js|css|woff2?|svg|png|webp))$/
const shellElements = new Set(['html', 'head', 'meta', 'link', 'title', 'body', 'div', 'script'])
const secretMarker = /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|\bgh[pousr]_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{45,}/

export function verifyHybridPackInputs(dist: string, manifest: Manifest, origin: string) {
  const [network, microphone] = manifest.permissions ?? []
  if (manifest.permissions?.length !== 2 || network?.name !== 'network' ||
    network.whitelist?.length !== 1 || network.whitelist[0] !== origin ||
    microphone?.name !== 'g2-microphone' || microphone.whitelist !== undefined) {
    throw new Error('Hybrid package requires exactly one matching network permission and G2 microphone permission')
  }

  const files = new Set<string>()
  const stylesheets = new Map<string, string>()
  let embedsRelay = false
  function walk(dir: string, prefix = '') {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const name = prefix + entry.name
      const path = join(dir, entry.name)
      if (entry.isDirectory() && (name === 'assets' || name === 'licenses')) {
        walk(path, name + '/')
        continue
      }
      if (!entry.isFile() || !allowedAsset.test(name)) throw new Error('Unexpected asset in Hybrid package')
      files.add(name)
      if (!/\.(?:js|css|html|svg)$/.test(name)) continue
      const content = readFileSync(path, 'utf8')
      if (secretMarker.test(content)) throw new Error('Credential marker in Hybrid package assets')
      if (/\bapi(?:-[a-z]+)?\.bybit\.com\b/i.test(content)) throw new Error('Direct exchange endpoint in Hybrid package assets')
      if (name.endsWith('.css')) stylesheets.set(name, content)
      if (name.endsWith('.js') && content.includes(origin)) embedsRelay = true
      if (name.endsWith('.js') && /(?:\bimport\s*\(\s*|\bfrom\s*)['"](?:https?:)?\/\//i.test(content)) {
        throw new Error('Remote JavaScript import in Hybrid package assets')
      }
    }
  }
  walk(dist)

  for (const [name, css] of stylesheets) {
    const cssError = () => new Error('Hybrid package CSS must load bundled assets only')
    if (/@import\b/i.test(css)) throw cssError()
    for (const [, quoted, unquoted] of css.matchAll(/\burl\(\s*(?:["']([^"']*)["']|([^)]*?))\s*\)/gi)) {
      const path = (quoted ?? unquoted).trim()
      if (!/^(?!\/\/)(?:[\w.-]+\/|\/)*[\w.-]+$/.test(path)) throw cssError()
      const resolved = new URL(path, 'https://bundle.invalid/' + name).pathname.slice(1)
      if (!files.has(resolved)) throw cssError()
    }
  }

  const htmlError = () => new Error('Hybrid package HTML must load bundled assets only')
  if (!files.has('index.html')) throw htmlError()
  const html = readFileSync(join(dist, 'index.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '')
  for (const [tag, element] of html.matchAll(/<([a-z][\w:-]*)\b[^>]*>/gi)) {
    if (!shellElements.has(element.toLowerCase()) || /\s(?:on[a-z]+|style|http-equiv|srcset)\s*=/i.test(tag)) throw htmlError()
  }
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)]
  if (!scripts.length || scripts.length !== (html.match(/<script\b/gi)?.length ?? 0)) throw htmlError()
  function bundled(value: string | undefined, extension: string) {
    const name = value?.replace(/^(?:\.\/|\/)/, '')
    if (!name || !name.endsWith(extension) || !files.has(name)) throw htmlError()
  }
  function attribute(tag: string, name: 'src' | 'href' | 'rel') {
    if ([...tag.matchAll(new RegExp(String.raw`\s${name}(?=[\s=>/]|$)`, 'gi'))].length !== 1) throw htmlError()
    return tag.match(new RegExp(String.raw`\s${name}\s*=\s*(['"])([^'"]+)\1`, 'i'))?.[2]
  }
  for (const [, attrs, body] of scripts) {
    if (body.trim()) throw htmlError()
    bundled(attribute(attrs, 'src'), '.js')
  }
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const rel = attribute(tag, 'rel')?.toLowerCase()
    const extension = rel === 'stylesheet' ? '.css' : rel === 'modulepreload' ? '.js' : rel === 'icon' ? '.svg' : ''
    if (!extension) throw htmlError()
    bundled(attribute(tag, 'href'), extension)
  }
  if (!embedsRelay) throw new Error('Hybrid JavaScript does not embed the permitted relay origin')
}
