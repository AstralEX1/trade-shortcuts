export function accountLabel(source: string, connected: boolean): string {
  if (!connected) return 'Bybit · Offline'
  if (source === 'Paper' || source === 'Sandbox') return 'Paper'
  const normalized = source.toLowerCase()
  if (normalized.startsWith('shared testnet account')) return 'Bybit · Demo'
  return `Bybit · ${normalized.includes('testnet') ? 'Testnet' : 'Demo'}`
}
