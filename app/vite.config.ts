import { fileURLToPath } from 'node:url'
import { defineConfig, loadEnv } from 'vite'

const envDir = fileURLToPath(new URL('..', import.meta.url)) // one .env for server and app

export default defineConfig(({ mode }) => ({
  root: fileURLToPath(new URL('.', import.meta.url)),
  envDir,
  envPrefix: mode === 'paper' || mode === 'personal-direct' ? []
    : mode === 'personal' ? ['VITE_TRADE_SHORTCUTS_BACKEND_ORIGIN'] : ['VITE_'],
  plugins: [{
    name: 'no-dev-token-on-the-network',
    // With --host anyone on the Wi-Fi can read the page source, and through the proxy that token trades.
    configResolved(c) {
      if (mode === 'personal' && c.command === 'build') {
        const origin = c.env.VITE_TRADE_SHORTCUTS_BACKEND_ORIGIN
        if (!origin || !origin.startsWith('https://') || new URL(origin).origin !== origin ||
          /(?:^|\.)bybit\.com$/i.test(new URL(origin).hostname)) throw new Error('Personal builds require a dedicated HTTPS relay origin')
      }
      if (c.command === 'serve' && mode === 'personal' && process.env.HYBRID_DEV_RELAY_ORIGIN) {
        const relay = new URL(process.env.HYBRID_DEV_RELAY_ORIGIN)
        if (relay.protocol !== 'https:' || relay.origin !== process.env.HYBRID_DEV_RELAY_ORIGIN ||
          /(?:^|\.)bybit\.com$/i.test(relay.hostname) || (c.server.host && !['localhost', '127.0.0.1', '::1'].includes(String(c.server.host)))) throw new Error('Hosted Hybrid development requires a dedicated HTTPS relay and loopback binding')
      }
      if (c.command === 'serve' && c.server.host && (mode === 'paper' || c.env.VITE_APP_TOKEN)) {
        throw new Error('Use the loopback interface for the paper demo or dev credentials. For LAN mode, run the normal dev server with VITE_APP_TOKEN empty.')
      }
    },
  }],
  server: {
    port: 5173, // localhost only; `npm run dev -- --host` opens it to your Wi-Fi for real glasses
    // The app calls its own origin and Vite forwards /api, so the server stays on loopback and no CORS or whitelist is involved.
    proxy: { '/api': mode === 'personal' ? (process.env.HYBRID_DEV_RELAY_ORIGIN
      ? { target: process.env.HYBRID_DEV_RELAY_ORIGIN, changeOrigin: true, secure: true, followRedirects: false }
      : `http://127.0.0.1:${process.env.PERSONAL_PORT || 8789}`)
      : mode === 'paper'
      ? {
          target: `http://127.0.0.1:${process.env.PORT}`,
          configure(proxy) {
            proxy.on('proxyReq', request => request.setHeader('Authorization', `Bearer ${process.env.APP_TOKEN}`))
          },
        }
      : `http://127.0.0.1:${loadEnv(mode, envDir, '').PORT || 8787}` },
  },
  build: { target: 'esnext', outDir: 'dist', emptyOutDir: true },
}))
