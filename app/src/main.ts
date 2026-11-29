import {
  waitForEvenAppBridge,
  TextContainerProperty,
  CreateStartUpPageContainer,
  RebuildPageContainer,
  TextContainerUpgrade,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
  MenuContainerProperty,
  MenuItemProperty,
  OsEventTypeList,
  AudioInputSource,
  type EvenAppBridge,
} from '@evenrealities/even_hub_sdk'
import type { Candle, ExecutionStatus, Proposal, ServerState } from '../../server/src/types.ts'
import type { Command } from '../../server/src/session.ts'
import { CARD_SETTLE_MS, keepExpired, previewText, screen, personalScreen, voiceConfirmable, rankPositions, clampFocus, type Layout, type Outcome, type RenderedAlert, type Screen } from './view.ts'
import * as api from './api.ts'
import { cancellationCleared, countdownDecision } from './voice-confirmation.ts'
import { png, svg, chartPng, titlePng, type IconName } from './icons.ts'
import { coin } from '../../server/src/format.ts'
import { startPhonePage } from './phone/index.ts'
import { enableGlassesTest } from './phone/settings.ts'
import { LIFECYCLE, createDedupe, exitStep, personalHostStep, type Exit } from './lifecycle.ts'
import { WearTracker } from './wear.ts'
import type { PersonalReview } from '../../shared/personal-wire.ts'
import { createPersonalClient, personalRequest } from './personal-client.ts'
import { mountPersonalDirectPhone, mountPersonalPhone, personalStatus } from './personal-phone.ts'

const personalMode = import.meta.env.MODE === 'personal'
const POLL_MS = 1000
const BRIDGE_TIMEOUT_MS = 10_000
const SETTINGS_WAIT_MS = 1500 // how long the first request waits for the bridge's storage; a plain browser has none
const EXIT_WAIT_MS = 3000 // the exit dialogue shows ~100 ms after the request; past this it never will
const LISTEN_MS = 10_000 // yes/no on an alert, and Speak. The bar is still ten cells.
const COUNTDOWN_MS = 5000 // after a spoken yes, before the confirm goes out: any gesture or a "no" stops it
const COUNTDOWN_LISTEN_MS = 3500 // the mic closes early so a "no" is transcribed before the countdown ends
const MIN_AUDIO_BYTES = 9600 // 0.3 s of 16 kHz s16le
const NOTE_MS = 5000
const PAUSE_MS = 15 * 60_000
const BLINK_MS = 400 // one on/off step of the new-alert blink (matic-even H1 used 400 ms)
const SWIPE_GATE_MS = 700 // one long swipe arrives as several scroll events (matic-even H12)
const CURSOR_IDLE_MS = 8000 // `>` left on an action goes back to Dismiss: a stray swipe must not arm the next tap
const EXPIRY_SLACK_MS = 3000
/** Results that no longer change: polling the execution stops. */
const FINAL: ExecutionStatus[] = ['FILLED', 'APPLIED', 'PARTIALLY_FILLED_CANCELLED', 'REJECTED', 'SIMULATED']
/** Results that went through: the lens goes back to Main on its own after NOTE_MS. */
const DONE: ExecutionStatus[] = ['FILLED', 'APPLIED', 'PARTIALLY_FILLED_CANCELLED']
/** How long a done result waits for its receipt (the server reads Bybit's position on its next 2 s poll). */
const RECEIPT_WAIT_MS = 6000
/** When the result on the lens turned done; 0 until then. */
let doneAt = 0
/** Polling the execution stops at a final status, and for a done one once its receipt is in or RECEIPT_WAIT_MS passed. */
const settled = (o: Outcome) => {
  const e = o.execution
  if (!e || !FINAL.includes(e.status)) return false
  return !DONE.includes(e.status) || !!e.receipt || (doneAt > 0 && Date.now() - doneAt > RECEIPT_WAIT_MS)
}

let state: ServerState | null = null
let offline = false
let pageSince = 0
let pausedUntil = 0
let needToken = false
let focus = 0
/** The focused position as symbol:positionIdx: the list is re-sorted every poll, so an index alone drifts to another coin. */
let focusKey = ''
let detailOpen = false
let positionsOpen = false
let lastSwipe = 0
let blinked = ''
let voiceAskedKey = ''
let listenEnds = 0
let listenMs = LISTEN_MS
/** What the open mic is for. A card answers yes or no. Close is Speak on the list or a position. */
type VoiceTarget = ({ kind: 'engine'; card: Proposal } | { kind: 'bounded'; card: PersonalReview }) & { key: string; epoch: number }
type Listen = { kind: 'card'; target: VoiceTarget } | { kind: 'close' }
let listening: Listen | null = null
let countdown: { target: VoiceTarget; ends: number; cancelChecked: boolean } | null = null
let countdownTimer: ReturnType<typeof setInterval> | undefined
let bridge: EvenAppBridge | null = null
let exiting: Exit = 'none'
const repeated = createDedupe()
/** Resolves once the settings are read from the bridge, or the bridge turned out to be absent. */
let settingsLoaded!: () => void
const settingsReady = Promise.race([new Promise<void>(r => (settingsLoaded = r)), new Promise(r => setTimeout(r, SETTINGS_WAIT_MS))])
/** Page on the lens, from pageKey(); '' means unknown, so the next draw rebuilds. */
let page = ''
let shown: Record<string, string> = {}
/** Brightness the lens draws each box at right now, like `shown` for text. */
let shownTone: Record<string, number> = {}
let shownIcon = ''
/** The choices on the lens: when they change, the page counts as new for CARD_SETTLE_MS (a tap meant for "Sent" must not hit OK). */
let shownChoices = ''
/** After the user said Yes in the exit dialogue: nothing more goes to the lens until it comes back. */
let quit = false
let outcome: Outcome | null = null
let resultDeadline: { key: string; until: number } | null = null
let boundedDeadline: { key: string; until: number } | null = null
let execId = ''
let review = ''
/** An Open's size, picked on its size page; the leverage page comes next */
let pick: { id: string; size: number } | undefined
let picking = false
let hide = ''
let cursor = { key: '', at: 0 }
let mic: 'off' | 'starting' | 'on' | 'stopping' | 'sending' = 'off'
let micAttempt = 0
// Foreground events also describe the system menu overlay. WebView visibility owns background audio.
const canUseVoice = () => !document.hidden && !quit && wear.inUse && exiting === 'none' && (!personal || (personalHostVisible && personalWindowVisible))
let audio: Uint8Array[] = []
let listenTimer: ReturnType<typeof setTimeout> | undefined
let voiceNote = { text: '', until: 0 }
const note = (text: string, ms = NOTE_MS) => { voiceNote = { text, until: Date.now() + ms } }
const pausedMin = () => Math.max(0, Math.ceil((pausedUntil - Date.now()) / 60_000))
/** The server has no speech key. The phone status line uses this. */
const noVoice = () => state?.voice === false
/** The mic may open: the server can transcribe, and voice answers are on. Speak uses the same switch. */
const speakOn = () => !import.meta.env.TRADE_SHORTCUTS_SANDBOX && api.voiceAnswersOn() && (personal ? personal.state.voiceAvailable && (!fullPersonal() || state?.voice === true) : !noVoice())
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
const CALL_MS = 3000 // a BLE reply can get lost; without a cap one lost reply froze the lens for good
/** A bridge call that does not answer in time counts as failed, so the next draw can try again. */
const timed = <T>(call: Promise<T>, ms = CALL_MS) =>
  Promise.race([call, sleep(ms).then((): never => { throw new Error('No reply from the glasses') })])
let queue: Promise<unknown> = Promise.resolve()

function call<T>(f: () => Promise<T>, ms = CALL_MS): Promise<T> {
  const run = queue.then(() => timed(f(), ms))
  queue = run.catch(() => {})
  return run
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T

/** `capture`: the one box that takes input; it holds one line, so a swipe has nothing to scroll. */
type Box = { name: string; x: number; y: number; w: number; h: number; capture?: true }
// docs/glasses-shortcuts.md §4: 8 px grid, 16 px edge inset, 27 px a text line. Padding is 2 px, not the spec's 4:
// a 32 px box with 4 px padding is shorter than a line, and the simulator draws a scroll bar on it. Widths match view.ts INNER_PX.
const HINT: Box = { name: 'hint', x: 16, y: 248, w: 544, h: 32 }
const LAYOUTS: Record<Layout, Box[]> = {
  quiet: [
    { name: 'top', x: 16, y: 16, w: 544, h: 32, capture: true },
  ],
  // A header-less table, one box per column so rows line up; losses and gains are separate boxes, so a loss can be brighter.
  main: [
    { name: 'top', x: 16, y: 16, w: 544, h: 32, capture: true },
    { name: 'name', x: 16, y: 56, w: 232, h: 144 },
    { name: 'cur', x: 16, y: 56, w: 232, h: 144 }, // the selected row's name and size, brighter, in the same column
    { name: 'price', x: 248, y: 56, w: 128, h: 144 },
    { name: 'loss', x: 376, y: 56, w: 104, h: 144 },
    { name: 'gain', x: 376, y: 56, w: 104, h: 144 },
    { name: 'flag', x: 480, y: 56, w: 80, h: 144 },
    HINT,
  ],
  // Big coin and side left (TITLE_AT), PnL as big right (PNL_AT) with the stop and liq distances under it, the hour under them (CHART_AT): glasses-shortcuts §4.
  detail: [
    { name: 'lev', x: 16, y: 56, w: 272, h: 32, capture: true },
    { name: 'table', x: 320, y: 56, w: 240, h: 32 },
    HINT,
  ],
  // The frame is the notification; declared first, so it sits behind the text it holds. The choices sit under it.
  alert: [
    { name: 'frame', x: 16, y: 16, w: 544, h: 96 },
    { name: 'who', x: 96, y: 32, w: 384, h: 32 },
    { name: 'why', x: 96, y: 64, w: 384, h: 32 },
    { name: 'queue', x: 480, y: 24, w: 72, h: 32 },
    { name: 'opt1', x: 16, y: 136, w: 544, h: 32, capture: true },
    { name: 'opt2', x: 16, y: 168, w: 544, h: 32 },
    HINT,
  ],
  review: [
    { name: 'frame', x: 16, y: 16, w: 544, h: 128 },
    { name: 'ask', x: 96, y: 24, w: 456, h: 32 },
    { name: 'terms', x: 96, y: 56, w: 456, h: 80 },
    { name: 'opt1', x: 16, y: 152, w: 544, h: 32, capture: true },
    { name: 'opt2', x: 16, y: 184, w: 544, h: 32 },
    HINT,
  ],
}
const ICON_AT: Partial<Record<Layout, { x: number; y: number }>> = { alert: { x: 32, y: 40 }, review: { x: 32, y: 48 } }
const TITLE_AT = { x: 16, y: 12, w: 288, h: 44 }
const PNL_AT = { x: 320, y: 12, w: 240, h: 44 } // its left edge lines up with the distances under it
/** Detail's last hour across the lens; two slices, since one image is at most 288 × 144. */
const CHART_AT = { x: 16, y: 96, w: 544, h: 144 }
const CHART_SLICE = 272
/** The server reads new closes at most once a minute, so asking more often gets the same ones. */
const CHART_MS = 60_000
const PAD = 2
const FRAME_COLOR = 11 // brightness 3 of 4 on the border's 0–15 scale, like the text it holds
const MENU_PAUSE = 1
const MENU_SPEAK = 2 // list and detail: say "close" to raise that position's card
const MENU_PROTECT = 3
const MENU_LOCK = 4
const MENU_CLOSE = 5 // Detail: the position on the lens
const MENU_CLOSE_ALL = 6
const MENU_DEMO_DETAILS = 7
const MENU_DEMO_POSITIONS = 8
const NAMES = Object.values(LAYOUTS).flat().map(b => b.name).filter((n, i, all) => all.indexOf(n) === i)
const idOf = (name: string) => 1 + NAMES.indexOf(name)
const ICON = { id: NAMES.length + 1, name: 'icon', px: 48 } // after the text ids, so a new box can never take an image's id
const CHART = [0, 1].map(i => ({ id: NAMES.length + 2 + i, name: `chart${i}`, dx: i * CHART_SLICE }))
const TITLE = { id: NAMES.length + 4, name: 'title' }
const PNL = { id: NAMES.length + 5, name: 'pnl' }

/** Ten cells, full at the start, empty when the time is up. */
const bar = (leftMs: number, totalMs: number) => {
  const on = Math.max(0, Math.min(10, Math.ceil((leftMs / totalMs) * 10)))
  return '━'.repeat(on) + '─'.repeat(10 - on)
}
/** The countdown after a spoken yes, the open mic's bar, or the latest voice or menu note. */
function voiceText(): string {
  if (countdown) {
    const left = countdown.ends - Date.now()
    return `Sending in ${Math.max(0, Math.ceil(left / 1000))}  ${bar(left, COUNTDOWN_MS)}  tap or say no: stop`
  }
  if (mic === 'on') return `● ${listening?.kind === 'close' ? 'Say close' : 'Say yes or no'}  ${bar(listenEnds - Date.now(), listenMs)}`
  return Date.now() < voiceNote.until ? voiceNote.text : ''
}

const posKey = (p: { symbol: string; positionIdx: number }) => `${p.symbol}:${p.positionIdx}`
/** Where the focused position sits in today's order; the old index when it is gone. */
function focusIndex(): number {
  const ranked = state ? rankPositions(state.positions) : []
  const i = ranked.findIndex(p => posKey(p) === focusKey)
  return i >= 0 ? i : clampFocus(focus, ranked.length)
}
let personalHostVisible = true
let personalWindowVisible = true
let updatePersonalPhone = () => {}
let demoReadAt = 0
let demoPositionsPolling = false
const personal = personalMode ? createPersonalClient({
  request: personalRequest(api.DEFAULT_SERVER),
  foreground: () => personalHostVisible && exiting === 'none' && personalWindowVisible && !document.hidden && !quit,
  sessionChanged: session => {
    void interruptVoice(); voiceAskedKey='';
    state=null;outcome=null;resultDeadline=null;boundedDeadline=null;execId='';review='';pick=undefined;hide='';cursor={key:'',at:0};detailOpen=false;positionsOpen=false;focus=0;focusKey='';demoReadAt=0;offline=false;needToken=false
    if(session) api.setOwnerSession(api.DEFAULT_SERVER,session.token); else api.clearOwnerSession()
  },
  changed: () => { updatePersonalPhone(); void draw() },
}) : null
const fullPersonal = () => personal?.state.snapshot?.fullEngine === true
async function pollDemoPositions() {
  if (!personal || personal.state.mode !== 'demo' || !personal.state.snapshot || personal.state.monitoringPaused ||
    !personalHostVisible || !personalWindowVisible || document.hidden || quit || demoPositionsPolling) return
  const epoch = api.sessionEpoch()
  demoPositionsPolling = true
  try {
    const next = await api.getState(false)
    if (epoch === api.sessionEpoch() && personal.state.mode === 'demo' && personalHostVisible && personalWindowVisible && !document.hidden && !quit) {
      state = next
      demoReadAt = Date.now()
      if (detailOpen && (next.error || !next.positions.some(p => posKey(p) === focusKey))) detailOpen = false
    }
  } catch {
    if (epoch === api.sessionEpoch() && personal.state.mode === 'demo') { state = null; demoReadAt = 0 }
  } finally { demoPositionsPolling = false }
  if (epoch === api.sessionEpoch()) void draw()
}
const current = () => {
  if (personal && !fullPersonal()) {
    const { review, snapshot, history, busy, message, lastProposalId, monitoringPaused, resultReview } = personal.state
    const receipt = history.find(row => row.proposalId === lastProposalId)
    return personalScreen({ review, cursor, mode: personal.state.mode, demoWritable: snapshot?.canTrade,
      demoState: personal.state.mode === 'demo' && snapshot && !monitoringPaused && Date.now() - demoReadAt < 6000 ? state : null,
      focus: focusIndex(), detail: detailOpen, now: Date.now(),
      result: resultReview ? { review: resultReview, receipt, busy, status: message } : undefined,
      status: busy ? 'Checking Testnet…' : receipt ? personalStatus(receipt) : monitoringPaused ? 'Private monitoring paused' : message, voice: voiceText() })
  }
  return screen(state, {
    offline, voice: voiceText(), pausedMin: pausedMin(), focus: focusIndex(), detail: detailOpen, needToken, hints: personal ? true : api.hintsOn(), now: Date.now(),
    outcome: outcome ?? undefined, review, pick, hide, cursor,
    quiet: !api.positionsAlwaysOn(), positionsOpen,
  })
}
/** A new key needs a rebuild: another layout or card, and a rebuild is the only way to set the menu. */
const pageKey = (sc: Screen) => `${sc.layout}:${sc.key}:${pausedMin() > 0 ? 'paused' : ''}${speakOn() ? '' : ':novoice'}`

/** Container name → content. A blank is ' ': an empty string is not a safe update. */
function boxText(sc: Screen): Record<string, string> {
  return Object.fromEntries(LAYOUTS[sc.layout].map(b => [b.name, sc.text[b.name] || ' ']))
}

function reportRenderedAlert(sc: Screen, want: Record<string, string>) {
  let detail: RenderedAlert | null = null
  if (sc.card && !sc.card.simulated && (sc.choices.length > 1 || sc.choices[0] === 'ok') && shown.opt1 === want.opt1 && shown.opt2 === want.opt2) {
    detail = { id: sc.card.alertId, actionable: sc.choices.length > 1 }
  } else if (sc.toastAlertId && shown.top === want.top) {
    detail = { id: sc.toastAlertId, actionable: false }
  }
  window.dispatchEvent(new CustomEvent('trade-shortcuts:rendered-alert', { detail }))
}

/** Tap then long press opens this menu (Even Hub docs, Contextual Menu). Labels stay under 16 characters, verbs first (Even Hub docs). */
// Each close is a card to confirm, by tap or a spoken yes, like every other trade. Nothing here sends an order.
const menu = (on: Layout) => personal && !fullPersonal()
  ? personal.state.mode === 'demo' && (on === 'main' || on === 'detail')
    ? new MenuContainerProperty({ menuItems: [
      new MenuItemProperty(on === 'main' ? { itemID: MENU_DEMO_DETAILS, itemName: 'Position details' } : { itemID: MENU_DEMO_POSITIONS, itemName: 'Back to list' }),
    ] })
    : undefined
  : new MenuContainerProperty({
  menuItems: [
    ...(on === 'detail' || on === 'main' ? [new MenuItemProperty({ itemID: MENU_CLOSE, itemName: 'Close position' })] : []),
    ...(speakOn() && (on === 'main' || on === 'detail') ? [new MenuItemProperty({ itemID: MENU_SPEAK, itemName: 'Speak' })] : []),
    new MenuItemProperty({ itemID: MENU_PROTECT, itemName: 'Protect all' }),
    new MenuItemProperty({ itemID: MENU_LOCK, itemName: 'Lock profits' }),
    ...(on === 'main' ? [new MenuItemProperty({ itemID: MENU_CLOSE_ALL, itemName: 'Close all' })] : []),
    new MenuItemProperty({ itemID: MENU_PAUSE, itemName: pausedMin() > 0 ? 'Resume cards' : 'Pause 15 min' }),
  ],
})

/** Hard on/off blink of a new alert's first line: the glasses have no speaker, and this is what catches the eye (matic-even H1). */
async function blink(who: string) {
  const set = async (textColor: number) => {
    delete shownTone.who // a lost response can leave the line at either brightness
    if (!(await call(() => bridge!.textContainerUpgrade(new TextContainerUpgrade({ containerID: idOf('who'), containerName: 'who', content: who, textColor, contentOffset: 0, contentLength: 0 }))))) {
      throw new Error('Glasses rejected alert brightness')
    }
    shownTone.who = textColor
  }
  try {
    for (let i = 0; i < 2; i++) { await set(0); await sleep(BLINK_MS); await set(4); await sleep(BLINK_MS) }
  } catch {
    await set(4).catch(() => {}) // never leave the line dark
  }
}

/** The whole page with its text already in it: rebuilding and then updating would show two jumps. */
function layout(sc: Screen, text: Record<string, string>) {
  const boxes = LAYOUTS[sc.layout]
  const at = ICON_AT[sc.layout]
  const big = sc.layout === 'detail' // the title and the chart
  return {
    containerTotalNum: boxes.length + (at ? 1 : 0) + (big ? 2 + CHART.length : 0),
    textObject: boxes.map(b => new TextContainerProperty({
      xPosition: b.x, yPosition: b.y, width: b.w, height: b.h, paddingLength: PAD,
      ...(b.name === 'frame' ? { borderWidth: 2, borderColor: FRAME_COLOR, borderRadius: 4 } : { borderWidth: 0 }),
      containerID: idOf(b.name), containerName: b.name, content: text[b.name], isEventCapture: b.capture ? 1 : 0, textColor: sc.tone[b.name],
    })),
    ...(at && { imageObject: [new ImageContainerProperty({ xPosition: at.x, yPosition: at.y, width: ICON.px, height: ICON.px, containerID: ICON.id, containerName: ICON.name })] }),
    ...(big && { imageObject: [
      new ImageContainerProperty({ xPosition: TITLE_AT.x, yPosition: TITLE_AT.y, width: TITLE_AT.w, height: TITLE_AT.h, containerID: TITLE.id, containerName: TITLE.name }),
      new ImageContainerProperty({ xPosition: PNL_AT.x, yPosition: PNL_AT.y, width: PNL_AT.w, height: PNL_AT.h, containerID: PNL.id, containerName: PNL.name }),
      ...CHART.map(c => new ImageContainerProperty({ xPosition: CHART_AT.x + c.dx, yPosition: CHART_AT.y, width: CHART_SLICE, height: CHART_AT.h, containerID: c.id, containerName: c.name })),
    ] }),
    ...((!personal || fullPersonal() || sc.key === 'demo-positions' || sc.key === 'demo-detail') && { menuObject: menu(sc.layout) }),
  }
}

/** A failed transfer leaves the text usable and is retried on the next draw. */
async function sendIcon(name: IconName) {
  try {
    const imageData = await png(name, ICON.px)
    const result = await call(() => bridge!.updateImageRawData(new ImageRawDataUpdate({ containerID: ICON.id, containerName: ICON.name, imageData })))
    if (result === ImageRawDataUpdateResult.success) shownIcon = name
  } catch { /* the placeholder stays empty */ }
}

/** Detail's coin and side; resent only when they change. */
let shownTitle = ''
async function sendTitle(text: string) {
  shownTitle = ''
  try {
    const imageData = await titlePng(text, TITLE_AT.w, TITLE_AT.h)
    const result = await call(() => bridge!.updateImageRawData(new ImageRawDataUpdate({ containerID: TITLE.id, containerName: TITLE.name, imageData })))
    if (result === ImageRawDataUpdateResult.success) shownTitle = text
  } catch { /* the leverage and the phone still say which position */ }
}

/** Detail's PnL, as big as the title; resent only when its coarse text changes. */
let shownPnl = ''
async function sendPnl(text: string) {
  shownPnl = ''
  try {
    const imageData = await titlePng(text, PNL_AT.w, PNL_AT.h)
    const result = await call(() => bridge!.updateImageRawData(new ImageRawDataUpdate({ containerID: PNL.id, containerName: PNL.name, imageData })))
    if (result === ImageRawDataUpdateResult.success) shownPnl = text
  } catch { /* retried on the next draw */ }
}

/** Detail's chart: the server's candles and when they were asked for; the picture on the lens, as what it was drawn from. */
let closes = { symbol: '', at: 0, list: [] as Candle[] }
let shownChart = ''
async function sendChart(c: NonNullable<Screen['chart']>) {
  if (c.symbol !== closes.symbol || Date.now() - closes.at >= CHART_MS) {
    // A failed read leaves no chart for this symbol until the next minute: never another coin's line under this one.
    closes = { symbol: c.symbol, at: Date.now(), list: await api.getChart(c.symbol).catch(() => []) }
  }
  // Too few candles: blank slices, never the last coin's line under this one.
  const key = closes.list.length < 2 ? `blank:${c.symbol}` : JSON.stringify([closes.at, c])
  if (key === shownChart) return
  shownChart = '' // after a timeout the lens may show either picture
  try {
    for (const s of CHART) {
      const imageData = await chartPng(closes.list, c, CHART_AT.w, CHART_AT.h, s.dx, CHART_SLICE)
      const result = await call(() => bridge!.updateImageRawData(new ImageRawDataUpdate({ containerID: s.id, containerName: s.name, imageData })))
      if (result !== ImageRawDataUpdateResult.success) return
    }
    shownChart = key
  } catch { /* the table still says every level in words */ }
}

let drawing = false
let redraw = false
async function draw() {
  const now = current()
  if (personal && !now.choices.length && cursor.key) cursor = { key: '', at: 0 }
  $('preview').textContent = previewText(now)
  const icon = $('preview-icon')
  if (icon.dataset.icon !== now.icon) { icon.dataset.icon = now.icon; icon.innerHTML = now.icon ? svg(now.icon) : '' }
  if (!bridge || !page || quit || (personal && (!personalHostVisible || exiting !== 'none' || document.hidden))) return
  if (drawing) { redraw = true; return } // one pass at a time, so an older pass never overwrites a newer one
  drawing = true
  try {
    do {
      redraw = false
      const sc = current()
      const want = boxText(sc)
      const key = pageKey(sc)
      if (key !== page) {
        page = '-' // unknown while it is being sent; a failed rebuild is retried on the next poll
        if (!(await call(() => bridge!.rebuildPageContainer(new RebuildPageContainer(layout(sc, want)))))) continue
        page = key
        shown = want
        shownTone = { ...sc.tone }
        shownIcon = '' // a rebuild empties image containers
        shownTitle = ''
        shownPnl = ''
        shownChart = ''
        pageSince = Date.now() // the page just reached the lens, with `>` on Dismiss
        shownChoices = sc.choices.join()
        if (import.meta.env.TRADE_SHORTCUTS_SANDBOX) reportRenderedAlert(sc, want)
        if (sc.icon) await sendIcon(sc.icon)
        if (sc.title) await sendTitle(sc.title)
        if (sc.pnl) await sendPnl(sc.pnl)
        if (sc.chart) await sendChart(sc.chart)
        if (sc.layout === 'alert' && sc.card && sc.card.id !== blinked) {
          blinked = sc.card.id // once per alert
          await blink(want.who)
        }
        maybeListen(sc)
        continue
      }
      // Blanks first: a row that moves between the loss and gain boxes never shows twice, even for one update.
      const changed = LAYOUTS[sc.layout].map(b => b.name)
        .filter(n => shown[n] !== want[n] || shownTone[n] !== sc.tone[n])
        .sort((a, b) => Number(want[b] === ' ') - Number(want[a] === ' '))
      for (const name of changed) {
        delete shown[name] // a timed-out update may have reached the glasses
        const ok = await call(() => bridge!.textContainerUpgrade(new TextContainerUpgrade({ containerID: idOf(name), containerName: name, content: want[name], textColor: sc.tone[name], contentOffset: 0, contentLength: 0 })))
        if (!ok) break // keep the rest of the text in order and retry on the next draw
        shown[name] = want[name]
        shownTone[name] = sc.tone[name]
      }
      // New choices on the same page ("Sent" turning into OK): they settle like a new page before a tap counts.
      if (sc.choices.join() !== shownChoices && shown.opt1 === want.opt1) { shownChoices = sc.choices.join(); pageSince = Date.now() }
      if (import.meta.env.TRADE_SHORTCUTS_SANDBOX) reportRenderedAlert(sc, want)
      if (sc.icon && sc.icon !== shownIcon) await sendIcon(sc.icon) // the picture last, so text never waits on it
      if (sc.title && sc.title !== shownTitle) await sendTitle(sc.title)
      if (sc.pnl && sc.pnl !== shownPnl) await sendPnl(sc.pnl)
      if (sc.chart) await sendChart(sc.chart)
      maybeListen(sc)
    } while (redraw)
  } catch {
    // a failed or unanswered BLE call: `shown` and `page` keep what is known, so the next poll sends the rest again
  } finally {
    drawing = false
  }
}

const wear = new WearTracker()
let polling = false
let trackingExecution = false
/** `force`: the phone page asked, so the glasses being off does not matter. */
async function poll(force = false) {
  await settingsReady
  if (polling || quit || (personal && (!fullPersonal() || !personalHostVisible || !personalWindowVisible || document.hidden)) || (!force && !wear.inUse)) return // off or in the case: nobody sees the lens
  if (cursor.at && Date.now() - lastSwipe > CURSOR_IDLE_MS) cursor = { key: '', at: 0 }
  polling = true
  const was = current().card // the alert on the lens before this state
  try {
    const epoch = api.sessionEpoch()
    const next = await api.getState(Boolean(bridge && page && page !== '-' && wear.inUse))
    if (epoch !== api.sessionEpoch()) return
    state = next
    offline = false
    needToken = false
  } catch (e) {
    needToken = (e as { status?: number }).status === 401 // the server is up, the token is not set or wrong
    offline = !needToken
  } finally {
    polling = false
  }
  // It left the queue unanswered. A newer card is already the return, so it is not covered by Expired.
  if (!outcome && state && keepExpired(was, state.card, state.updatedAt, EXPIRY_SLACK_MS, hide)) {
    outcome = { card: was!, expired: true }
    const expired = outcome
    setTimeout(() => { if (outcome === expired) void closeOutcome() }, NOTE_MS)
  }
  if (outcome?.expired && state?.card) outcome = null
  const o = outcome
  if (!trackingExecution && o && (execId || o.lost) && !settled(o)) {
    trackingExecution = true
    try {
      const execution = execId ? await api.getExecution(execId) : await api.getProposalExecution(o.card.id)
      if (outcome !== o) return
      o.execution = execution
      o.lost = false
      execId = execution.id
      if (DONE.includes(o.execution.status)) doneAt ||= Date.now()

    } catch { /* the next poll asks again */ }
    finally { trackingExecution = false }
  }
  if (o && outcome === o && !o.expired && (o.execution || o.message !== undefined || o.lost || execId)) {
    const final = o.message !== undefined || settled(o)
    const key = JSON.stringify([o.card.id, o.message, o.lost, o.execution?.status, o.execution?.filledQty, o.execution?.receipt, final])
    if (resultDeadline?.key !== key) resultDeadline = { key, until: Date.now() + (final ? NOTE_MS : 20_000) }
    if (Date.now() >= resultDeadline.until) { await closeOutcome(); return }
  }
  // Its position closed: Detail goes back to Main, never on to the next coin.
  if (detailOpen && state && !state.positions.some(p => posKey(p) === focusKey)) detailOpen = false
  const n = state?.positions.length ?? 0
  if (fullPersonal()) { await draw(); return }
  $('source').textContent = needToken || offline ? 'Not connected'
    : [state?.source, `${n} position${n === 1 ? '' : 's'}`, noVoice() ? 'Voice off' : ''].filter(Boolean).join(' · ')
  $('server-state').textContent = needToken ? 'Needs token' : offline ? 'Offline' : 'Connected'
  if (needToken || offline) $<HTMLDetailsElement>('server-box').open = true // a problem opens it; it never closes under you
  await draw()
}

function voiceTarget(sc = current()): VoiceTarget | null {
  if (!voiceConfirmable(sc) || !canUseVoice() || !speakOn() || page !== pageKey(sc)) return null
  const want = boxText(sc)
  if (Object.entries(want).some(([key, value]) => key !== 'hint' && shown[key] !== value)) return null
  const epoch = api.sessionEpoch()
  if (sc.card?.status === 'PENDING' && sc.card.expiresAt > (personal?.serverNow() ?? Date.now())) return { kind: 'engine', card: sc.card, key: sc.key, epoch }
  const card = personal?.state.review
  if (card && !fullPersonal() && sc.key === 'personal:' + card.id && !personal!.state.busy && card.expiresAt > personal!.serverNow()) return { kind: 'bounded', card, key: sc.key, epoch }
  return null
}

function sameVoiceTarget(a: VoiceTarget, b: VoiceTarget | null) {
  if (!b || a.kind !== b.kind || a.key !== b.key || a.epoch !== b.epoch || a.card.id !== b.card.id) return false
  return a.kind === 'bounded' ? a.card === b.card : JSON.stringify(a.card) === JSON.stringify(b.card)
}

function maybeListen(sc: Screen) {
  if (mic !== 'off' || countdown) return
  const target = voiceTarget(sc)
  if (!target) return
  const key = target.epoch + ':' + target.key
  if (voiceAskedKey === key) return
  voiceAskedKey = key
  void startListening(LISTEN_MS, { kind: 'card', target })
}

async function startListening(ms: number, target: Listen) {
  if (!bridge || mic !== 'off' || !canUseVoice() || !speakOn()) return
  mic = 'starting'
  listening = target
  listenMs = ms
  const attempt = ++micAttempt
  audio = []
  const ok = await call(() => bridge!.audioControl(true, AudioInputSource.Glasses)).catch(() => false) // a lost reply must not leave the mic 'starting' for good
  if (attempt !== micAttempt) return
  if (!ok) {
    await stopListening('Microphone unavailable')
    if (countdown) stopCountdown('Microphone unavailable · nothing sent')
  } else {
    mic = 'on'
    listenEnds = Date.now() + ms
    listenTimer = setTimeout(() => void sendVoice(), ms)
    const tick = setInterval(() => (mic === 'on' ? void draw() : clearInterval(tick)), 500) // the bar shrinks
  }
  return draw()
}

async function stopListening(message = 'Recording interrupted · try again') {
  micAttempt++
  listening = null
  if (mic === 'off' || mic === 'stopping') return
  const closing = mic === 'sending' // sendVoice has already queued microphone shutdown
  audio = []
  note(message)
  if (closing) { mic = 'off'; return }
  mic = 'stopping'
  clearTimeout(listenTimer)
  if (bridge) await call(() => bridge!.audioControl(false)).catch(() => {})
  mic = 'off'
}

async function sendVoice() {
  if (mic !== 'on') return
  if (!canUseVoice()) return interruptVoice()
  const attempt = micAttempt
  const target = listening
  mic = 'sending'
  clearTimeout(listenTimer)
  if (bridge) await call(() => bridge!.audioControl(false)).catch(() => {})
  if (attempt !== micAttempt) return
  const pcm = new Uint8Array(audio.reduce((n, c) => n + c.length, 0))
  let at = 0
  for (const c of audio) { pcm.set(c, at); at += c.length }
  audio = []
  let r: Awaited<ReturnType<typeof api.voice>> | null = null
  if (pcm.length >= MIN_AUDIO_BYTES) {
    if (!countdown) note('Thinking…', Infinity)
    await draw()
    if (attempt !== micAttempt) return
    if (!canUseVoice()) return interruptVoice()
    try {
      r = await api.voice(pcm)
      if (attempt !== micAttempt) return
      if (countdown) {
        if (!cancellationCleared(r)) return stopCountdown('Stopped · nothing sent')
        countdown.cancelChecked = true
      }
      note('', 0)
    } catch (e) {
      if (attempt !== micAttempt) return
      if (countdown) return stopCountdown('Voice unavailable · nothing sent')
      note(`Voice: ${(e as Error).message}`)
    }
  }
  mic = 'off'
  listening = null
  if (countdown && !countdown.cancelChecked) return stopCountdown('Voice check unavailable · nothing sent')
  if (r && target && canUseVoice()) await onTranscript(target, r)
  else if (target?.kind === 'close' && pcm.length < MIN_AUDIO_BYTES) note('Heard nothing · say close')
  return poll()
}

/** The position under ▶, or the one named in "close btc" when several share a coin. */
function positionForClose(coinName?: string) {
  const ranked = state ? rankPositions(state.positions) : []
  const focused = ranked[focusIndex()]
  if (!coinName) return focused
  const hits = ranked.filter(p => coin(p.symbol).toLowerCase() === coinName)
  return hits.find(p => focused && posKey(p) === posKey(focused)) ?? hits[0]
}

/** Menu and spoken close share this. The card still has to be confirmed. `position` keeps one; omitted means every position. */
let asking = false
async function raiseCommand(kind: Command, position?: { symbol: string; positionIdx: number }, source?: 'voice') {
  if (asking) return
  asking = true
  const label = kind === 'close' ? 'Close' : 'Menu'
  try {
    pausedUntil = 0 // you asked for this card: show it
    note('One moment…', Infinity)
    await draw()
    await api.command(kind, position, source)
    note('', 0) // the server's toast says what it queued
  } catch (e) {
    note(`${label}: ${(e as Error).message}`)
  } finally {
    asking = false
  }
  return poll()
}

type VoiceReply = Awaited<ReturnType<typeof api.voice>>

/** Speak on the list or a position. `close` came back with the transcript. A sentence is not a close. */
function onSpokenClose(r: VoiceReply) {
  const intent = r.close
  if (!intent) {
    note(r.heard ? `Heard "${r.heard}" · say close` : 'Heard nothing · say close')
    return draw()
  }
  if (intent.all) return raiseCommand('close', undefined, 'voice')
  const p = positionForClose(intent.coin)
  if (!p) {
    note(intent.coin ? `No ${intent.coin.toUpperCase()} position` : 'No position to close')
    return draw()
  }
  return raiseCommand('close', p, 'voice')
}

/** Speak handles commands. An alert answer belongs to the card that opened its mic. */
async function onTranscript(target: Listen, r: VoiceReply) {
  if (target.kind === 'close') {
    if (current().card || personal?.state.review) return
    return onSpokenClose(r)
  }
  return onAnswer(target.target, r)
}

/** A spoken answer, for the alert the mic opened for; a gesture since then already answered it. */
async function onAnswer(target: VoiceTarget, r: VoiceReply) {
  if (!sameVoiceTarget(target, voiceTarget())) {
    if (countdown) return stopCountdown('Review ended · nothing sent')
    return
  }
  if (countdown) return r.answer === 'no' ? stopCountdown() : undefined
  if (r.answer === 'no') {
    return target.kind === 'engine' ? dismissCard(target.card) : personal!.choose(target.card, 'dismiss')
  }
  if (r.answer === 'yes') return startCountdown(target)
  note(r.heard ? `Heard "${r.heard}" · tap to answer` : 'Heard nothing · tap to answer')
}

function startCountdown(target: VoiceTarget) {
  countdown = { target, ends: Date.now() + COUNTDOWN_MS, cancelChecked: false }
  clearInterval(countdownTimer)
  countdownTimer = setInterval(() => {
    if (!countdown) return
    const decision = countdownDecision({ valid: sameVoiceTarget(target, voiceTarget()), now: Date.now(), ends: countdown.ends, microphoneIdle: mic === 'off', cancelChecked: countdown.cancelChecked })
    if (decision === 'stop') return stopCountdown('Voice check unavailable · nothing sent')
    if (decision === 'wait') return void draw()
    countdown = null
    clearInterval(countdownTimer)
    if (target.kind === 'engine') void confirmCard(target.card, micAttempt)
    else if (personal && canUseVoice()) void personal.choose(target.card, 'confirm')
  }, 250)
  void startListening(COUNTDOWN_LISTEN_MS, { kind: 'card', target })
  return draw()
}

function stopCountdown(message = 'Stopped · nothing sent') {
  countdown = null
  clearInterval(countdownTimer)
  void stopListening('')
  note(message, message ? 2000 : 0)
  return draw()
}

function interruptVoice() {
  if (countdown) return stopCountdown()
  return stopListening()
}

// CLICK_EVENT is 0 and protobuf drops zero fields, so a tap arrives with eventType undefined.
// Resolve the default inside the envelope check (pattern from the Even Hub minimal template).
function eventTypeOf(envelope?: { eventType?: OsEventTypeList }): OsEventTypeList | null {
  if (!envelope) return null
  return envelope.eventType ?? OsEventTypeList.CLICK_EVENT
}

async function onMenu(id?: number) {
  if (id === MENU_SPEAK) {
    if (!speakOn()) { note('Voice is off'); return draw() }
    return startListening(LISTEN_MS, { kind: 'close' })
  }
  if (id === MENU_CLOSE || id === MENU_CLOSE_ALL) {
    // The position is read now: the menu was built for the page, and a swipe since may have moved ▶.
    const p = id === MENU_CLOSE ? positionForClose() : undefined
    if (id === MENU_CLOSE && !p) { note('No position to close'); return draw() }
    return raiseCommand('close', p)
  }
  if (id === MENU_PROTECT || id === MENU_LOCK) return raiseCommand(id === MENU_PROTECT ? 'stop' : 'lock')
  if (id === MENU_PAUSE) pausedUntil = pausedMin() > 0 ? 0 : Date.now() + PAUSE_MS
  return draw()
}

type HubEvent = Parameters<Parameters<EvenAppBridge['onEvenHubEvent']>[0]>[0]

async function onPersonalEvent(event: HubEvent) {
  if (!personal) return
  if (event.audioEvent) {
    if (canUseVoice() && (mic === 'starting' || mic === 'on')) audio.push(event.audioEvent.audioPcm)
    return
  }
  const types = [eventTypeOf(event.sysEvent), eventTypeOf(event.textEvent)]
  const is = (type: OsEventTypeList) => types.includes(type)
  const life = [...LIFECYCLE, OsEventTypeList.ABNORMAL_EXIT_EVENT].find(is)
  if (life !== undefined) {
    if (repeated(life, Date.now())) return
    void interruptVoice()
    const step = personalHostStep(exiting, life)
    exiting = step.next
    personalHostVisible = step.foreground
    quit = step.quit || (quit && !personalHostVisible)
    if (personalHostVisible) page = '-'
    personal.invalidate()
    updatePersonalPhone()
    if (personalHostVisible) await draw()
    return
  }
  if (!personalHostVisible || exiting !== 'none' || !personalWindowVisible || document.hidden || quit || !wear.inUse) return
  const gesture = [OsEventTypeList.CLICK_EVENT, OsEventTypeList.DOUBLE_CLICK_EVENT, OsEventTypeList.SCROLL_TOP_EVENT, OsEventTypeList.SCROLL_BOTTOM_EVENT].some(is)
  if ((gesture || event.menuItemClickEvent) && countdown) return stopCountdown()
  if (gesture || event.menuItemClickEvent) {
    const closeListen = listening?.kind === 'close' && mic !== 'off'
    void stopListening('')
    if (closeListen) return
  }
  const sc = current()
  if (!page || page !== pageKey(sc) || drawing || personal.state.busy || Date.now() - pageSince < CARD_SETTLE_MS) return
  if (event.menuItemClickEvent) {
    if (fullPersonal()) return onMenu(event.menuItemClickEvent.itemID)
    if (sc.key === 'demo-positions' && event.menuItemClickEvent.itemID === MENU_DEMO_DETAILS) return openDemoDetail()
    if (sc.key === 'demo-detail' && event.menuItemClickEvent.itemID === MENU_DEMO_POSITIONS) { detailOpen = false; return draw() }
    return
  }
  if (fullPersonal()) {
    const swipe = is(OsEventTypeList.SCROLL_TOP_EVENT) ? -1 : is(OsEventTypeList.SCROLL_BOTTOM_EVENT) ? 1 : 0
    if (sc.layout === 'main' || sc.layout === 'quiet') {
      if (swipe && sc.layout === 'main') return moveFocus(swipe as 1 | -1)
      if (is(OsEventTypeList.CLICK_EVENT)) {
        if (sc.layout === 'quiet') { positionsOpen = true; return draw() }
        const p = state && rankPositions(state.positions)[focusIndex()]
        if (p) { focusKey = posKey(p); detailOpen = true; return draw() }
      }
      if (!is(OsEventTypeList.DOUBLE_CLICK_EVENT)) return
      if (sc.layout === 'main' && !api.positionsAlwaysOn()) { positionsOpen = false; return draw() }
    } else if (sc.layout === 'detail') {
      if (swipe) return moveFocus(swipe as 1 | -1)
      if (is(OsEventTypeList.DOUBLE_CLICK_EVENT)) { detailOpen = false; return draw() }
      if (is(OsEventTypeList.CLICK_EVENT)) {
        const p = positionForClose()
        if (p) return raiseCommand('close', p)
      }
      return
    } else {
      if (swipe && sc.choices.length > 1 && Date.now()-lastSwipe >= SWIPE_GATE_MS) {
        lastSwipe=Date.now();cursor={key:sc.key,at:Math.max(0,Math.min(sc.choices.length-1,sc.at+swipe))};return draw()
      }
      if (is(OsEventTypeList.DOUBLE_CLICK_EVENT)) {
        if (outcome && !sc.choices.length) return closeOutcome()
        if (sc.layout==='review' && sc.card) { review='';pick=undefined;cursor={key:'',at:0};return draw() }
        return act(sc,0)
      }
      if (is(OsEventTypeList.CLICK_EVENT) && Object.entries(boxText(sc)).every(([key,value])=>shown[key]===value)) return act(sc,sc.at)
      return
    }
  }
  if (personal.state.resultReview) {
    if (is(OsEventTypeList.DOUBLE_CLICK_EVENT)) personal.closeReviewResult()
    return
  }
  const card = personal.state.review
  if (!card && (sc.key === 'demo-positions' || sc.key === 'demo-detail')) {
    if (is(OsEventTypeList.SCROLL_TOP_EVENT)) return moveFocus(-1)
    if (is(OsEventTypeList.SCROLL_BOTTOM_EVENT)) return moveFocus(1)
    if (sc.layout === 'main' && is(OsEventTypeList.CLICK_EVENT)) return openDemoDetail()
    if (sc.layout === 'detail') {
      if (is(OsEventTypeList.DOUBLE_CLICK_EVENT)) { detailOpen = false; return draw() }
      return
    }
  }
  if (is(OsEventTypeList.DOUBLE_CLICK_EVENT)) {
    if (card) return personal.choose(card, 'dismiss')
    if (exiting !== 'none' || !bridge) return
    exiting = 'asked'
    personalHostVisible = false
    personal.invalidate()
    updatePersonalPhone()
    const asked = await call(() => bridge!.shutDownPageContainer(1)).catch(() => false)
    if (!asked && exiting === 'asked') {
      exiting = 'none'
      personalHostVisible = true
      updatePersonalPhone()
    }
    return
  }
  if (!card || card.expiresAt <= personal.serverNow()) return
  const swipe = is(OsEventTypeList.SCROLL_TOP_EVENT) ? 0 : is(OsEventTypeList.SCROLL_BOTTOM_EVENT) ? 1 : null
  if (swipe !== null && Date.now() - lastSwipe >= SWIPE_GATE_MS) {
    lastSwipe = Date.now()
    cursor = { key: sc.key, at: swipe }
    return draw()
  }
  if (is(OsEventTypeList.CLICK_EVENT) && Object.entries(boxText(sc)).every(([key, value]) => shown[key] === value)) {
    return personal.choose(card, sc.at === 0 ? 'dismiss' : 'confirm')
  }
}

async function onEvent(event: Parameters<Parameters<EvenAppBridge['onEvenHubEvent']>[0]>[0]) {
  if (personal) return onPersonalEvent(event)
  wear.inUse = true // anything from the glasses means someone is using them
  if (event.audioEvent) {
    if (mic === 'starting' || mic === 'on') audio.push(event.audioEvent.audioPcm)
    return
  }
  if (event.menuItemClickEvent) return onMenu(event.menuItemClickEvent.itemID)
  const types = [eventTypeOf(event.sysEvent), eventTypeOf(event.textEvent)]
  const is = (t: OsEventTypeList) => types.includes(t)

  if (is(OsEventTypeList.ABNORMAL_EXIT_EVENT)) {
    void interruptVoice()
    if (page) page = '-' // the host dropped an existing page
    return
  }
  const life = LIFECYCLE.find(is)
  if (life !== undefined) {
    if (repeated(life, Date.now())) return // the firmware sends one transition twice
    const { next, act } = exitStep(exiting, life)
    exiting = next
    if (act === 'quit') {
      quit = true // polling and drawing stop: the page is gone
      void interruptVoice()
      return
    }
    if (quit && life === OsEventTypeList.FOREGROUND_ENTER_EVENT) {
      quit = false // the host kept the WebView and opened the app again
      shown = {}
      page = '-'
      return poll()
    }
    if (act === 'ignore') return // the exit dialogue just appeared: a rebuild behind it only loses the images
    if (act === 'show' || act === 'resume') {
      if (!page && bridge) await openLens(bridge)
      if (act === 'show') {
        shown = {}
        page = '-' // rebuild from scratch: an alert comes back on Dismiss with a fresh settle time
      }
      return poll() // `resume` only redraws what changed: opening the contextual menu sends ENTER, and a rebuild beneath it closes the menu
    }
  }
  const gesture = [OsEventTypeList.CLICK_EVENT, OsEventTypeList.DOUBLE_CLICK_EVENT, OsEventTypeList.SCROLL_TOP_EVENT, OsEventTypeList.SCROLL_BOTTOM_EVENT].some(is)
  if (gesture && countdown) return stopCountdown() // any gesture stops a spoken yes, and does nothing else
  if (gesture) {
    const closeListen = listening?.kind === 'close' && mic !== 'off'
    void stopListening('') // on a card, the hand still answers. Speak only cancels the mic.
    if (closeListen) return
  }
  const swipe = is(OsEventTypeList.SCROLL_TOP_EVENT) ? 0 : is(OsEventTypeList.SCROLL_BOTTOM_EVENT) ? 1 : null
  const sc = current()
  if (sc.layout === 'main' || sc.layout === 'quiet') {
    const quiet = !api.positionsAlwaysOn()
    if (quiet && page !== pageKey(sc)) return
    if (is(OsEventTypeList.DOUBLE_CLICK_EVENT)) {
      if (sc.layout === 'main' && quiet) { positionsOpen = false; return draw() }
      // A root-page double tap must open the host's exit dialogue (Even Hub review).
      if (exiting === 'asked') return // the dialogue is already on its way
      exiting = 'asked'
      setTimeout(() => { if (exiting === 'asked') exiting = 'none' }, EXIT_WAIT_MS)
      if (bridge) call(() => bridge!.shutDownPageContainer(1)).then(ok => { if (!ok) exiting = 'none' }, () => { exiting = 'none' })
      return
    }
    if (sc.layout === 'quiet') {
      if (is(OsEventTypeList.CLICK_EVENT)) { positionsOpen = true; return draw() }
      return
    }
    if (offline || needToken) return // only the problem line is on screen: a tap or swipe must not move the hidden table
    if (is(OsEventTypeList.CLICK_EVENT)) {
      const n = state?.positions.length ?? 0
      if (!n) return // nothing to open; Speak is on the menu
      focusKey = posKey(rankPositions(state!.positions)[focusIndex()])
      detailOpen = true
      return draw()
    }
    if (swipe !== null) return moveFocus(swipe ? 1 : -1)
    return
  }
  if (sc.layout === 'detail') {
    if (is(OsEventTypeList.DOUBLE_CLICK_EVENT)) { detailOpen = false; return draw() }
    if (swipe !== null) return moveFocus(swipe ? 1 : -1)
    if (is(OsEventTypeList.CLICK_EVENT)) {
      const p = positionForClose()
      if (p) return raiseCommand('close', p) // the card starts on Dismiss; this tap does not send the order
    }
    return
  }
  // Only the page on the lens, once it has settled: a tap meant for the previous alert cannot answer a new one.
  if (page !== pageKey(sc) || Date.now() - pageSince < CARD_SETTLE_MS) return
  if (swipe !== null) {
    if (sc.choices.length < 2 || Date.now() - lastSwipe < SWIPE_GATE_MS) return
    lastSwipe = Date.now()
    cursor = { key: sc.key, at: Math.max(0, Math.min(sc.choices.length - 1, sc.at + (swipe ? 1 : -1))) } // up toward Dismiss, down toward the action
    return draw()
  }
  if (is(OsEventTypeList.DOUBLE_CLICK_EVENT)) {
    if (sc.choices[0] === 'ack-glasses-test') return // only an intentional single tap on OK acknowledges the test
    // The leverage page goes back to the size page, the rest back to the alert, on Dismiss like every rebuilt page
    if (sc.layout === 'review' && sc.card) {
      if (sc.key.endsWith(':leverage') && pick?.id === sc.card.id) pick = undefined
      else review = ''
      cursor = { key: '', at: 0 }
      return draw()
    }
    if (outcome && !sc.choices.length) return closeOutcome() // "Sent": the server carries on, the lens goes back
    return act(sc, 0) // Dismiss, or OK on a result
  }
  if (is(OsEventTypeList.CLICK_EVENT)) {
    const want = boxText(sc)
    // A swipe changes the app's cursor before the glasses acknowledge the new highlight.
    if (shown.opt1 === want.opt1 && shown.opt2 === want.opt2) return act(sc, sc.at)
  }
}

/** Does the choice a tap landed on. */
function act(sc: Screen, i: number) {
  const choice = sc.choices[i]
  const card = sc.card
  if (choice === 'close') return closeOutcome()
  if (choice === 'ack-glasses-test' && state?.glassesTestId) {
    return api.acknowledgeGlassesTest(state.glassesTestId).catch(() => undefined).then(() => poll(true))
  }
  if (!card) return
  if (choice === 'ok' || choice === 'dismiss') return dismissCard(card)
  if (choice === 'review') { review = card.id; return draw() }
  if (choice === 'confirm') return confirmCard(card)
  if (choice === 'pick') return pickChoice(sc, card, i)
}

/** A tap on an Open's size or leverage page. The size page with one leverage, or the leverage page, sends the pick. */
async function pickChoice(sc: Screen, card: Proposal, i: number) {
  if (picking) return
  const { sizes, leverages } = card.picks!
  const onSize = sc.key.endsWith(':size')
  if (onSize) pick = { id: card.id, size: sizes[i] }
  if (onSize && leverages.length > 1) { cursor = { key: '', at: 0 }; return draw() }
  const size = pick?.id === card.id ? pick.size : sizes[0]
  picking = true
  try {
    const r = await api.pick(card.id, size, onSize ? leverages[0] : leverages[i])
    if (r.ok && r.proposalId) {
      hide = card.id
      review = r.proposalId // Review of the new terms, once the poll brings them
    }
    else note(r.message)
  } catch {
    note('No reply from the server · try again')
  } finally {
    picking = false
  }
  pick = undefined
  cursor = { key: '', at: 0 }
  return poll()
}

function closeOutcome() {
  if (outcome && state?.card?.id === outcome.card.id) hide = outcome.card.id
  resultDeadline = null
  outcome = null
  execId = ''
  doneAt = 0
  return draw()
}

async function dismissCard(card: Proposal) {
  hide = card.id // gone at once: every gesture gets a visible answer
  review = ''
  await draw()
  try {
    await api.dismiss(card.id, 'glasses')
  } catch {
    hide = ''
    note('No reply from the server · try again')
  }
  return poll()
}

async function confirmCard(card: Proposal, voiceAttempt?: number) {
  const originLayout = current().layout === 'review' ? 'review' : 'alert'
  const o: Outcome = { card, originLayout } // Sent, until the server answers
  outcome = o
  resultDeadline = null
  execId = ''
  doneAt = 0
  review = ''
  const send = async () => {
    await draw()
    if (personal && fullPersonal() && (!personalHostVisible || !personalWindowVisible || !wear.inUse || document.hidden || quit || exiting !== 'none')) throw new Error('Review ended')
    if (voiceAttempt !== undefined && (voiceAttempt !== micAttempt || !canUseVoice())) {
    if (outcome === o) outcome = null
    note('Stopped · nothing sent')
      await draw()
      throw new Error('Review ended')
    }
    return api.confirm(card.id, `lens:${card.id}`)
  }
  try {
    const r = personal && fullPersonal() ? await personal.confirmEngine(card, send) : await send()
    if (outcome !== o) return
    if (r.executionId) execId = r.executionId
    else o.message = r.message // "Expired, nothing sent", "Replaced by a newer proposal, nothing sent"
  } catch {
    o.lost = true
  }
  return poll()
}

/** A swipe moves Main `>` / Detail to the next or previous position (liquidation order). */
function openDemoDetail() {
  if (!state || state.error || current().key !== 'demo-positions') return
  const p = rankPositions(state.positions)[focusIndex()]
  if (!p) return
  focusKey = posKey(p)
  detailOpen = true
  return draw()
}

function moveFocus(dir: 1 | -1) {
  if (Date.now() - lastSwipe < SWIPE_GATE_MS) return
  lastSwipe = Date.now()
  const n = state?.positions.length ?? 0
  if (n <= 1) {
    note(n ? 'Only one position' : 'No open positions', 2000)
    return draw()
  }
  const ranked = rankPositions(state!.positions)
  focus = clampFocus(focusIndex() + dir, n)
  focusKey = posKey(ranked[focus])
  return draw()
}

let openingLens = false
let retryLensOpen = false
async function openLens(b: EvenAppBridge) {
  if (page || quit) return
  if (openingLens) { retryLensOpen = true; return }
  openingLens = true
  try {
    do {
      retryLensOpen = false
      const sc = current()
      shown = boxText(sc)
      shownTone = { ...sc.tone }
      let result = await call(() => b.createStartUpPageContainer(new CreateStartUpPageContainer(layout(sc, shown)))).catch(() => null)
      // The start-up page exists once per session. After a WebView reload the host answers 1 (invalid) and the lens would keep
      // the old page for good, so rebuild the existing one instead.
      if (result === 1 && (await call(() => b.rebuildPageContainer(new RebuildPageContainer(layout(sc, shown)))).catch(() => false))) result = 0
      if (result === 0) {
        page = pageKey(sc)
        pageSince = Date.now()
        if (sc.icon) await sendIcon(sc.icon)
        if (!personal) enableGlassesTest() // only this WebView is on the glasses; a plain browser must not send the test there
      }
      $('glasses').textContent = result === 0 ? 'Glasses connected' : result === null ? 'Glasses not answering' : `Glasses not connected (code ${result})`
    } while (retryLensOpen && !page && !quit && wear.inUse)
  } finally {
    openingLens = false
    retryLensOpen = false
  }
}

async function startGlasses() {
  try {
    bridge = await Promise.race([
      waitForEvenAppBridge(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('no bridge')), BRIDGE_TIMEOUT_MS)),
    ])
  } catch {
    $('glasses').textContent = 'Open in the Even app to use your glasses'
    updatePersonalPhone()
    return
  }
  const b = bridge
  // Reads run together in one queue slot with one cap: a hung read must not keep the lens blank (~30 s on a bad hop).
  // Writes, later, each take their own slot.
  const stored = { getLocalStorage: (k: string) => b.getLocalStorage(k), setLocalStorage: (k: string, v: string) => call(() => b.setLocalStorage(k, v)) }
  if (!personal) await call(() => api.loadSettings(stored)).catch(() => {}) // before the first request: the token lives here
  settingsLoaded()
  bridge.onEvenHubEvent(e => void onEvent(e))
  bridge.onDeviceStatusChanged(async s => {
    if (personal) {
      if (!wear.update(s)) { void interruptVoice(); personal.invalidate() }
      if (wear.inUse && !page && s.connectType === 'connected') await openLens(b)
      updatePersonalPhone()
      return
    }
    const was = wear.inUse
    if (!wear.update(s)) { void interruptVoice(); return }
    if (!page && s.connectType === 'connected') await openLens(b)
    if (!was) void poll()
  })
  await openLens(b)
  if (!personal) api.countLaunch()
  const status = (await call(() => b.getDeviceInfo()).catch(() => null))?.status
  if (status) {
    const inUse = wear.update(status)
    if (!inUse) { void interruptVoice(); personal?.invalidate() }
    else if (!page && status.connectType === 'connected') await openLens(b)
    if (personal) updatePersonalPhone()
  }
}

if (import.meta.env.MODE === 'personal-direct') {
  mountPersonalDirectPhone($('phone'))
} else if (personal) {
  document.addEventListener('visibilitychange', () => { if (document.hidden) { void interruptVoice(); personal.invalidate() } })
  window.addEventListener('pagehide', () => { void interruptVoice(); personal.invalidate() })
  window.addEventListener('blur', () => { personalWindowVisible = false; void interruptVoice(); personal.invalidate() })
  window.addEventListener('focus', () => { personalWindowVisible = true })
  startPhonePage({
    root: $('phone'), settingsReady: Promise.resolve(), onConnect: () => {}, onDisplayChange: () => {},
    hybrid(connection, history) {
      updatePersonalPhone = mountPersonalPhone(connection, personal,
        () => !!page && personalHostVisible && exiting === 'none' && wear.inUse && !quit, history)
    },
  })
  void startGlasses()
  setInterval(() => {
    if (fullPersonal()) { if (personalHostVisible && personalWindowVisible && !document.hidden && !quit) { void poll(); void draw() }; return }
    if (personal.state.review && !personal.state.busy && personal.state.review.expiresAt <= personal.serverNow()) personal.invalidate()
    const { resultReview, history, busy, message } = personal.state
    if (resultReview && !busy) {
      const receipt = history.find(row => row.proposalId === resultReview.id)
      const key = JSON.stringify([resultReview.id, receipt?.status, receipt?.terminal, receipt?.filledQty, receipt?.detail, message])
      if (boundedDeadline?.key !== key) boundedDeadline = { key, until: Date.now() + (receipt?.terminal ? NOTE_MS : 20_000) }
      if (Date.now() >= boundedDeadline.until) { boundedDeadline = null; personal.closeReviewResult() }
    } else boundedDeadline = null
    if (personalHostVisible && !document.hidden && !quit) void draw()
  }, POLL_MS)
  setInterval(() => void personal.pollAccount(), 2000)
  setInterval(() => void pollDemoPositions(), 2000)
  setInterval(() => void personal.serviceEngine(), 300)
  setInterval(() => {
    if (personal.state.history.some(row => !row.terminal) || (personal.state.lastProposalId && !personal.state.history.some(row => row.proposalId === personal.state.lastProposalId))) void personal.checkHistory()
  }, 5000)
} else {
  document.addEventListener('visibilitychange', () => { if (document.hidden) void interruptVoice() })
  window.addEventListener('pagehide', () => void interruptVoice())
  startPhonePage({
    root: $('phone'), settingsReady, onConnect: () => void poll(true),
    onDisplayChange: () => { positionsOpen = false; detailOpen = false; void draw() },
  })
  void startGlasses()
  void poll()
  setInterval(() => void poll(), POLL_MS)
}
