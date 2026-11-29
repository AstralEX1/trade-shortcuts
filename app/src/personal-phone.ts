import { h, rowSwitch } from './phone/ui.ts'
import * as api from './api.ts'
import { type createPersonalClient } from './personal-client.ts'
import { importPersonalKey, signPersonal } from './personal-signer.ts'
import { PERSONAL_ORDER_REF, validPersonalPosition, type PersonalReceipt } from '../../shared/personal-wire.ts'

export function personalStatus(r: PersonalReceipt): string {
  const prefix = r.ruleTitle ? `${r.ruleTitle} · ` : ''
  switch (r.status) {
    case 'DISMISSED': return prefix + 'Dismissed · nothing sent'
    case 'EXPIRED': return prefix + 'Expired · nothing sent'
    case 'SUPERSEDED': return prefix + 'Replaced · nothing sent'
    case 'AUTHORIZED': case 'VALIDATING': return prefix + 'Checking position'
    case 'SUBMITTING': return prefix + 'Sending to Bybit'
    case 'ACKNOWLEDGED': return prefix + 'Bybit acknowledged · awaiting fill'
    case 'UNKNOWN': return prefix + 'Outcome unknown · check Bybit'
    case 'FILLED': return `${prefix}Filled ${r.filledQty} BTC · avg ${r.avgPrice} USDT`
    case 'PARTIALLY_FILLED':
      return `${prefix}Partially filled ${r.filledQty} of ${r.requestedQty} BTC · avg ${r.avgPrice} USDT${r.terminal ? ' · remainder ended' : ''}`
    case 'REJECTED': return prefix + 'Ended without a fill'
  }
}

async function diagnostics() {
  if (!window.isSecureContext || !crypto.subtle) return false
  try {
    const key = await importPersonalKey('trade-shortcuts-diagnostic-v1')
    const { signature } = await signPersonal(key, { apiKey: 'synthetic-key', timestamp: 1_800_000_000_012, recvWindow: 3000 },
      { kind: 'keyInfo' })
    const exportRefused = await crypto.subtle.exportKey('raw', key).then(() => false, () => true)
    return signature === '578fded7940d642dfacd445db0e327fd2f5a197128efb8700d15aea760a644eb' &&
      exportRefused && key.usages.length === 1 && key.usages[0] === 'sign'
  } catch { return false }
}

export function mountPersonalPhone(root: HTMLElement, client: ReturnType<typeof createPersonalClient>, glassesReady: () => boolean, historyRoot: HTMLElement) {
  const info = h('p', { class: 'footnote', role: 'status', id: 'personal-diagnostics', hidden: true })
  const message = h('p', { class: 'footnote', role: 'status', id: 'personal-status' })
  const account = h('p', { class: 'footnote', id: 'personal-account' })
  const key = h('input', { id: 'personal-key', class: 'row__input', type: 'text', autocomplete: 'off',
    autocapitalize: 'none', autocorrect: 'off', spellcheck: 'false', maxlength: 128, disabled: true })
  const secret = h('input', { id: 'personal-secret', class: 'row__input', type: 'password', autocomplete: 'off', maxlength: 256, disabled: true })
  const chooseTestnet = h('button', { id: 'personal-choose-testnet', class: 'pill-btn pill-btn--accent', type: 'button', 'aria-controls': 'personal-api-form', 'aria-expanded': 'false' }, 'Connect Bybit Testnet')
  const connect = h('button', { id: 'personal-connect', class: 'pill-btn pill-btn--accent', type: 'submit', disabled: true }, 'Connect Bybit Testnet')
  const demo = h('button', { id: 'personal-demo', class: 'pill-btn pill-btn--outline', type: 'button', disabled: true, 'aria-label': 'Try Demo using the shared Testnet account' }, 'Try Demo')
  const replace = h('button', { id: 'personal-replace', class: 'pill-btn', type: 'button', hidden: true, disabled: true }, 'Replace previous signer')
  const choices = h('div', { class: 'personal-onboarding-actions' }, chooseTestnet, demo)
  const apiGuide = h('a', { class: 'personal-api-guide', href: 'https://www.bybit.com/en/help-center/article/How-to-Request-Test-Coins-on-Testnet', target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'Get the Bybit Testnet API guide' }, 'Get API')
  const formActions = h('div', { class: 'personal-onboarding-actions' }, connect, replace)
  const form = h('form', { id: 'personal-api-form', class: 'group', autocomplete: 'off', hidden: true },
    apiGuide, info,
    h('label', { class: 'row row--field' }, h('span', {}, 'API Key'), key),
    h('label', { class: 'row row--field' }, h('span', {}, 'API Secret'), secret),
    formActions)
  const shortcuts = h('a', { class: 'row--btn', href: '#/', hidden: true }, 'Open Shortcuts')
  const review = h('button', { id: 'personal-review', class: 'row--btn is-accent', type: 'button' }, 'Review close on G2')
  const reconnect = h('button', { class: 'row--btn', type: 'button' }, 'Reconnect session')
  const disconnect = h('button', { class: 'row--btn', type: 'button' }, 'Disconnect')
  const actions = h('div', { class: 'group', hidden: true }, h('div', { class: 'row' }, shortcuts, review, reconnect, disconnect))
  const history = h('div', { id: 'personal-history', class: 'group' })
  const recoveryRef = h('input', { class: 'row__input', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', maxlength: 35 })
  const recover = h('button', { class: 'row--btn', type: 'submit' }, 'Check order on Bybit')
  const recoveryForm = h('form', { class: 'group' }, h('label', { class: 'row row--field' }, h('span', {}, 'Order reference'), recoveryRef),
    h('div', { class: 'row' }, recover))
  const recovery = h('details', { class: 'server-box', hidden: true }, h('summary', { class: 'row row--summary' }, 'Recover a previous close'),
    recoveryForm, h('p', { class: 'footnote' }, 'Enter the order reference after the previous phone session ends. This checks Bybit for a final outcome.'))
  const refresh = h('button', { class: 'row--btn', type: 'button', disabled: true }, 'Refresh History')
  const glasses = h('span', { id: 'glasses', class: 'row__value' }, 'Looking for glasses…')
  const clock = h('p', { class: 'footnote' })
  const voice = rowSwitch(api.voiceAnswersOn(), 'hybrid-voice-label', (on, el) => {
    if (el.disabled) return
    api.setVoiceAnswers(on)
    el.setAttribute('aria-checked', String(on))
  }, true)
  const voiceHelp = h('p', { class: 'footnote' }, 'Voice is unavailable on this relay.')
  const voiceGroup = h('div', { class: 'group', hidden: true }, h('div', { class: 'row row--switch' }, h('span', { id: 'hybrid-voice-label' }, 'Answer alerts by voice'), voice), voiceHelp)
  root.append(
    h('header', { class: 'nav' }, h('h1', { class: 'title-large' }, 'Trade Shortcuts')),
    h('div', { class: 'group' }, h('div', { class: 'row' }, h('span', {}, 'Glasses'), glasses)),
    choices, form, account, actions, voiceGroup, message, clock,
    recovery,
    h('h2', { class: 'group-label' }, 'Lens now'),
    h('div', { class: 'lens' }, h('span', { id: 'preview-icon', class: 'lens__icon' }), h('pre', { id: 'preview', class: 'lens__text' })),
  )
  const executionPanel = h('section', { 'aria-label': 'Testnet executions' },
    h('h2', { class: 'group-label' }, 'Testnet executions'), history, h('div', { class: 'row' }, refresh))
  historyRoot.append(executionPanel)
  let ready = false
  let apiEntryOpen = false
  let shownHistory: typeof client.state.history | undefined
  const render = () => {
    const { snapshot, balance, message: text, history: rows, busy, clockOffsetMs, mode, monitoringPaused } = client.state
    const showApiForm = !snapshot && (mode === 'personal' || (apiEntryOpen && !mode))
    choices.hidden = !!snapshot || !!mode || apiEntryOpen
    form.hidden = !showApiForm
    if (showApiForm && demo.parentElement !== formActions) formActions.append(demo)
    else if (!showApiForm && !mode && demo.parentElement !== choices) choices.append(demo)
    chooseTestnet.disabled = busy || !!mode || !!snapshot
    chooseTestnet.setAttribute('aria-expanded', String(showApiForm))
    connect.disabled = !ready || busy
    key.disabled = connect.disabled
    secret.disabled = connect.disabled
    demo.disabled = busy || !!mode || !!snapshot
    info.hidden = !showApiForm || ready || !info.textContent
    replace.hidden = !client.state.replaceNeeded
    replace.disabled = !ready || busy
    actions.hidden = !snapshot && !mode
    voiceGroup.hidden = !snapshot
    voice.disabled = !client.state.voiceAvailable
    voice.setAttribute('aria-checked', String(client.state.voiceAvailable && api.voiceAnswersOn()))
    voiceHelp.textContent = client.state.voiceAvailable ? 'Say yes or no after the review appears. A spoken yes starts a cancellable 5 s countdown. Audio is transcribed by OpenAI.' : 'Voice is unavailable on this relay.'
    shortcuts.hidden = !snapshot
    shortcuts.textContent = mode === 'personal' ? 'Open Shortcuts' : 'Open notifications'
    refresh.disabled = !snapshot || busy
    reconnect.hidden = !snapshot
    reconnect.disabled = busy
    const full = snapshot?.fullEngine === true
    review.hidden = full || !snapshot || (mode === 'demo' && !snapshot.canTrade)
    executionPanel.hidden = full
    const outsideLimit = !!snapshot?.position && !validPersonalPosition(snapshot.position)
    review.disabled = busy || !snapshot?.position || outsideLimit || !glassesReady()
    review.title = outsideLimit ? 'Position is outside the pilot close limits' : ''
    disconnect.disabled = busy
    recovery.hidden = full || mode !== 'personal' || !snapshot
    recover.disabled = busy
    recoveryRef.disabled = busy
    message.textContent = text
    account.textContent = snapshot ? [
      mode === 'demo' ? 'Shared Testnet account' : 'Testnet ' + snapshot.account, full ? 'Full shortcut engine' : snapshot.position ? `${snapshot.position.symbol} ${snapshot.position.side === 'Buy' ? 'long' : 'short'} · ${snapshot.position.qty} BTC` : monitoringPaused ? 'Private monitoring paused' : mode === 'demo' ? 'Demo close unavailable · no open BTCUSDT position' : 'No open BTCUSDT position',
      balance ? 'Available ' + balance.available.toLocaleString(undefined, { style: 'currency', currency: 'USD' }) : '',
      !full && 'Position read at ' + new Date(snapshot.observedAt).toLocaleTimeString(),
    ].filter(Boolean).join(' · ') : ''
    clock.textContent = clockOffsetMs === null ? '' : `Relay clock offset estimate ${clockOffsetMs} ms`
    if (shownHistory !== rows) {
      shownHistory = rows
      history.replaceChildren(...(rows.length ? rows.map(r => h('div', { class: 'row' }, h('div', {},
        h('strong', {}, personalStatus(r)),
        h('details', { class: 'footnote' }, h('summary', {}, 'Order details'),
          h('p', {}, [r.orderLinkId, r.orderId, new Date(r.updatedAt).toLocaleTimeString(), r.detail].filter(Boolean).join(' · '))),
      ))) : [h('div', { class: 'row' }, 'No receipts in this session')]))
    }
  }
  void diagnostics().then(ok => {
    ready = ok
    info.textContent = ok ? '' : 'Personal Testnet unavailable on this device'
    render()
  })
  chooseTestnet.addEventListener('click', () => {
    if (chooseTestnet.disabled) return
    apiEntryOpen = true
    render()
    key.focus()
  })
  form.addEventListener('submit', e => {
    e.preventDefault()
    if (!ready || connect.disabled) return
    const apiKey = key.value.trim()
    const pending = client.connect(apiKey, secret.value)
    form.reset()
    void pending
  })
  replace.addEventListener('click', () => {
    if (!ready || replace.disabled) return
    const apiKey = key.value.trim()
    const pending = client.connect(apiKey, secret.value, true)
    form.reset()
    void pending
  })
  review.addEventListener('click', () => void client.requestReview())
  demo.addEventListener('click', () => {
    form.reset()
    void client.tryDemo()
  })
  reconnect.addEventListener('click', () => void client.resume())
  disconnect.addEventListener('click', () => { apiEntryOpen = false; void client.disconnect() })
  refresh.addEventListener('click', () => void client.checkHistory())
  recoveryForm.addEventListener('submit', event => {
    event.preventDefault()
    const ref = recoveryRef.value.trim()
    if (!PERSONAL_ORDER_REF.test(ref)) return
    recoveryForm.reset()
    void client.recover(ref)
  })
  render()
  return render
}

// This module's direct probe is reached only by the separate diagnostic build.
export function mountPersonalDirectPhone(root: HTMLElement) {
  root.classList.add('phone')
  const info = h('p', { class: 'footnote', role: 'status' }, 'Checking local Web Crypto…')
  const result = h('p', { class: 'footnote', role: 'status' })
  const key = h('input', { class: 'row__input', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', maxlength: 128, disabled: true })
  const secret = h('input', { class: 'row__input', type: 'password', autocomplete: 'off', maxlength: 256, disabled: true })
  const run = h('button', { type: 'submit', class: 'row--btn is-accent', disabled: true }, 'Probe signed Testnet read')
  const form = h('form', { class: 'group', autocomplete: 'off' },
    h('label', { class: 'row row--field' }, h('span', {}, 'Testnet API key'), key),
    h('label', { class: 'row row--field' }, h('span', {}, 'Testnet API secret'), secret), h('div', { class: 'row' }, run))
  root.append(h('main', { class: 'screen' }, h('header', { class: 'nav' }, h('h1', { class: 'title-large' }, 'Testnet network probe')),
    info, form, result))
  void diagnostics().then(ok => {
    const origin = location.origin === 'null' ? 'opaque origin' : location.protocol === 'https:' ? 'HTTPS origin' : 'local origin'
    info.textContent = ok ? `Secure context · ${origin} · HMAC and export refusal verified` : 'Secure context and non-extractable Web Crypto unavailable'
    run.disabled = key.disabled = secret.disabled = !ok
  })
  form.addEventListener('submit', event => {
    event.preventDefault()
    if (run.disabled) return
    const apiKey = key.value.trim()
    if (!/^[A-Za-z0-9_-]{8,128}$/.test(apiKey) || !secret.value) return
    const imported = importPersonalKey(secret.value)
    form.reset()
    run.disabled = true
    const start = performance.now()
    void imported.then(async localKey => {
      const signed = await signPersonal(localKey, { apiKey, timestamp: Date.now(), recvWindow: 3000 }, { kind: 'keyInfo' })
      if (document.hidden) throw new Error()
      const res = await fetch('https://api-testnet.bybit.com/v5/user/query-api', {
        method: 'GET', redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(4000),
        headers: { 'X-BAPI-API-KEY': signed.apiKey, 'X-BAPI-TIMESTAMP': String(signed.timestamp),
          'X-BAPI-RECV-WINDOW': String(signed.recvWindow), 'X-BAPI-SIGN': signed.signature },
      })
      const report = await res.json().catch(() => null) as { retCode?: unknown } | null
      const latency = Math.round(performance.now() - start)
      result.textContent = res.ok && report?.retCode === 0 ? `Signed read succeeded · ${latency} ms`
        : `Readable rejection · HTTP ${res.status}${Number.isSafeInteger(report?.retCode) ? ' · Bybit ' + report?.retCode : ''} · ${latency} ms`
    }).catch(() => { result.textContent = 'The signed read was unavailable. Check the host network allowance, preflight and clock.' })
      .finally(() => { run.disabled = false })
  })
}
