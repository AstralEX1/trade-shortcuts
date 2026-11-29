/**
 * Durable state of the shortcuts server on built-in node:sqlite (docs/shortcuts-architecture.md §4, §9, §10).
 * Records sit as JSON in a `json` column; the other columns exist for lookups, uniqueness and ordering.
 */
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import { TEMPLATES, VOICE_SEEDS, type Draft, type ShortcutRule } from './registry.ts'
import { normalizeLegacyAction, validateShortcut, type Issue } from './validate.ts'
import type { TriggerState } from './engine.ts'
import type { HybridMode } from '../../shared/personal-wire.ts'
import {
  DEFAULT_SETTINGS,
  type AlertRecord, type Execution, type ExecutionStatus, type Proposal, type Settings,
} from './types.ts'

/** One process, one token, one account. The account_id columns stay so the tables move to PostgreSQL as they are. */
export const ACCOUNT = 'main'

export type SaveResult = { ok: true; shortcut: ShortcutRule } | { ok: false; issues: Issue[] }

/** http maps not_found to 404 and conflict to 409. */
export class StoreError extends Error {
  code: 'not_found' | 'conflict'
  constructor(code: 'not_found' | 'conflict', message: string) {
    super(message)
    this.code = code
  }
}

/** Trust boundary for PUT /settings: every field is required, so a partial body cannot reset the others to defaults. */
export function validateSettings(input: unknown): Settings {
  const o = (v: unknown, what: string) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>
    throw new Error(`${what} must be an object`)
  }
  const sec = (v: unknown, what: string) => {
    if (Number.isInteger(v) && (v as number) >= 10 && (v as number) <= 300) return v as number
    throw new Error(`${what} must be whole seconds from 10 to 300`)
  }
  const flag = (v: unknown, what: string) => {
    if (typeof v === 'boolean') return v
    throw new Error(`${what} must be on or off`)
  }
  const s = o(input, 'Settings')
  const e = o(s.expiry, 'Expiry')
  const n = o(s.notifications, 'Notifications')
  return {
    cooldownSec: sec(s.cooldownSec, 'Cooldown'),
    expiry: { marketSec: sec(e.marketSec, 'Market order expiry'), protectionSec: sec(e.protectionSec, 'Protection expiry') },
    notifications: { glasses: flag(n.glasses, 'Alerts on glasses'), app: flag(n.app, 'In-app notifications') },
  }
}

export interface Store {
  close(): void
  /** BEGIN IMMEDIATE / COMMIT / ROLLBACK; a nested call just runs fn inside the outer one. */
  transaction<T>(fn: () => T): T
  /** Current version of each live shortcut, oldest first. */
  listShortcuts(): ShortcutRule[]
  /** Current version; null when missing or deleted. */
  getShortcut(id: string): ShortcutRule | null
  createShortcut(input: unknown): SaveResult
  createFromTemplate(templateId: string): ShortcutRule
  /** Throws StoreError not_found, or conflict when baseVersion is not the current one. Keeps enabled. */
  updateShortcut(id: string, input: unknown, baseVersion: number): SaveResult
  /** A new version too, so pausing invalidates proposals. Enabling validates the stored draft again (conflict when it fails). */
  setEnabled(id: string, enabled: boolean, baseVersion?: number): ShortcutRule
  /** Soft delete: versions stay for History, the phrase is free again. */
  deleteShortcut(id: string, baseVersion: number): void
  phrasesInUse(exceptId?: string): string[]
  /** Once per `key`: `drafts` (VOICE_SEEDS unless given) as enabled shortcuts; never again, even after the user deletes them.
   * A draft whose phrase is taken already is left out. */
  seed(drafts?: Draft[], key?: string): void
  trigger(key: string): TriggerState | null
  saveTrigger(key: string, s: TriggerState): void
  /** Position key 'BTCUSDT:0' → epoch. */
  epochs(): Record<string, string>
  /** null deletes. */
  saveEpoch(positionKey: string, epoch: string | null): void
  saveAlert(a: AlertRecord): void
  alert(id: string): AlertRecord | null
  /** Newest first. With beforeId, continue within the same timestamp. Default limit 50. */
  history(before?: number, limit?: number, beforeId?: string): AlertRecord[]
  /** Phone alerts, oldest first. afterId continues within one timestamp. */
  alertsAfter(after: number, limit?: number, afterId?: string): AlertRecord[]
  saveProposal(p: Proposal): void
  proposal(id: string): Proposal | null
  latestProposalForAlert(alertId: string): Proposal | null
  /** Status PENDING, oldest first. */
  pendingProposals(): Proposal[]
  /** Upsert by id; a different execution with the same proposalId or idempotencyKey throws. */
  saveExecution(e: Execution): void
  execution(id: string): Execution | null
  executionByKey(idempotencyKey: string): Execution | null
  executionByProposal(proposalId: string): Execution | null
  /** Not final yet: AUTHORIZED, VALIDATING, SUBMITTING, ACKNOWLEDGED, PARTIALLY_FILLED, UNKNOWN. */
  openExecutions(): Execution[]
  /** DEFAULT_SETTINGS until saved. */
  settings(): Settings
  saveSettings(s: Settings): void
  audit(entity: string, entityId: string, event: string, detail?: string): void
  auditLog(entityId: string): { at: number; entity: string; event: string; detail: string }[]
}

const OPEN: ExecutionStatus[] = ['AUTHORIZED', 'VALIDATING', 'SUBMITTING', 'ACKNOWLEDGED', 'PARTIALLY_FILLED', 'UNKNOWN']
const needsPriceReview = (r: ShortcutRule) => r.conditions.items.some(c => c.type === 'PRICE_CHANGE' && 'windowSec' in c)

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS exchange_accounts (id TEXT PRIMARY KEY, environment TEXT NOT NULL, capabilities TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS shortcuts (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, current_version INTEGER NOT NULL, voice_phrase TEXT,
  created_at INTEGER NOT NULL, deleted_at INTEGER);
CREATE UNIQUE INDEX IF NOT EXISTS shortcuts_phrase ON shortcuts (account_id, voice_phrase) WHERE deleted_at IS NULL AND voice_phrase IS NOT NULL;
CREATE TABLE IF NOT EXISTS shortcut_versions (
  shortcut_id TEXT NOT NULL, version INTEGER NOT NULL, json TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY (shortcut_id, version));
CREATE TABLE IF NOT EXISTS target_state (account_id TEXT NOT NULL, key TEXT NOT NULL, epoch TEXT NOT NULL, PRIMARY KEY (account_id, key));
CREATE TABLE IF NOT EXISTS trigger_state (account_id TEXT NOT NULL, key TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (account_id, key));
CREATE TABLE IF NOT EXISTS alerts (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, shortcut_id TEXT NOT NULL, created_at INTEGER NOT NULL, json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS alerts_created ON alerts (account_id, created_at);
CREATE TABLE IF NOT EXISTS proposals (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, shortcut_id TEXT NOT NULL, alert_id TEXT NOT NULL, status TEXT NOT NULL,
  created_at INTEGER NOT NULL, json TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS proposals_status ON proposals (account_id, status, shortcut_id);
CREATE INDEX IF NOT EXISTS proposals_alert ON proposals (account_id, alert_id);
CREATE TABLE IF NOT EXISTS executions (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL, proposal_id TEXT NOT NULL UNIQUE, idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL, created_at INTEGER NOT NULL, json TEXT NOT NULL,
  UNIQUE (account_id, idempotency_key));
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, at INTEGER NOT NULL,
  entity TEXT NOT NULL, entity_id TEXT NOT NULL, event TEXT NOT NULL, detail TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS audit_entity ON audit_log (entity_id);
CREATE TABLE IF NOT EXISTS settings (account_id TEXT PRIMARY KEY, json TEXT NOT NULL);
`

/** `':memory:'` in tests; a file path gets its directory created and WAL. */
export function createStore(path: string, clock: () => number = Date.now) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  if (path !== ':memory:') db.exec('PRAGMA journal_mode = WAL')
  db.exec(SCHEMA)
  db.prepare(`INSERT OR IGNORE INTO exchange_accounts VALUES (?, '', '{}')`).run(ACCOUNT)

  const run = (sql: string, ...p: SQLInputValue[]) => { db.prepare(sql).run(...p) }
  const get = (sql: string, ...p: SQLInputValue[]) => db.prepare(sql).get(...p)
  const all = (sql: string, ...p: SQLInputValue[]) => db.prepare(sql).all(...p)
  const one = <T>(sql: string, ...p: SQLInputValue[]): T | null => {
    const row = get(sql, ...p)
    return row ? (JSON.parse(row.json as string) as T) : null
  }
  const many = <T>(sql: string, ...p: SQLInputValue[]): T[] => all(sql, ...p).map(r => JSON.parse(r.json as string) as T)
  const id = (prefix: string) => prefix + randomBytes(8).toString('hex')

  const CURRENT = `SELECT v.json FROM shortcuts s JOIN shortcut_versions v ON v.shortcut_id = s.id AND v.version = s.current_version
    WHERE s.account_id = ? AND s.deleted_at IS NULL`

  /** The live shortcut at baseVersion, or StoreError. */
  const current = (scId: string, baseVersion?: number) => {
    const cur = store.getShortcut(scId)
    if (!cur) throw new StoreError('not_found', 'No such shortcut')
    if (baseVersion !== undefined && baseVersion !== cur.version) throw new StoreError('conflict', 'This shortcut was changed elsewhere: reload it')
    return cur
  }

  /** Writes an immutable version, moves the pointer, and withdraws the proposals of the old one. */
  const writeVersion = (rule: ShortcutRule, event: string) => {
    run('INSERT INTO shortcut_versions VALUES (?, ?, ?, ?)', rule.id, rule.version, JSON.stringify(rule), clock())
    run('UPDATE shortcuts SET current_version = ?, voice_phrase = ? WHERE id = ?', rule.version, rule.voicePhrase ?? null, rule.id)
    store.audit('shortcut', rule.id, event, `version ${rule.version}`)
    if (rule.version > 1) supersede(rule.id)
  }

  /** §4: edit, pause or delete withdraws PENDING proposals; an AUTHORIZED one is already executing and stays. */
  const supersede = (scId: string) => {
    for (const p of many<Proposal>('SELECT json FROM proposals WHERE account_id = ? AND status = ? AND shortcut_id = ?', ACCOUNT, 'PENDING', scId)) {
      store.saveProposal({ ...p, status: 'SUPERSEDED' })
      const a = store.alert(p.alertId)
      if (a) store.saveAlert({ ...a, status: 'Withdrawn · shortcut changed' })
    }
  }

  const store: Store = {
    close: () => { if (db.isOpen) db.close() },

    transaction(fn) {
      if (db.isTransaction) return fn()
      db.exec('BEGIN IMMEDIATE')
      try {
        const r = fn()
        db.exec('COMMIT')
        return r
      } catch (e) {
        if (db.isTransaction) db.exec('ROLLBACK')
        throw e
      }
    },

    listShortcuts: () => many<ShortcutRule>(`${CURRENT} ORDER BY s.created_at, s.rowid`, ACCOUNT),
    getShortcut: scId => one<ShortcutRule>(`${CURRENT} AND s.id = ?`, ACCOUNT, scId),

    createFromTemplate: templateId => store.transaction(() => {
      const template = TEMPLATES.find(t => t.id === templateId)
      if (!template) throw new StoreError('not_found', 'No such template')
      const v = validateShortcut(template.draft)
      const rule: ShortcutRule = {
        schemaVersion: 1, id: id('sc_'), accountId: ACCOUNT, version: 1, enabled: false,
        ...(v.value ?? structuredClone(template.draft)), ...(!v.ok && { draft: true }),
      }
      run('INSERT INTO shortcuts VALUES (?, ?, 0, NULL, ?, NULL)', rule.id, ACCOUNT, clock())
      writeVersion(rule, 'created')
      return rule
    }),

    createShortcut: input => store.transaction(() => {
      const v = validateShortcut(input, { phrasesInUse: store.phrasesInUse() })
      if (!v.ok || !v.value) return { ok: false, issues: v.issues }
      const rule: ShortcutRule = {
        schemaVersion: 1, id: id('sc_'), accountId: ACCOUNT, version: 1,
        enabled: (input as Record<string, unknown>).enabled === true, ...v.value,
      }
      run('INSERT INTO shortcuts VALUES (?, ?, 0, NULL, ?, NULL)', rule.id, ACCOUNT, clock())
      writeVersion(rule, 'created')
      return { ok: true, shortcut: rule }
    }),

    updateShortcut: (scId, input, baseVersion) => store.transaction(() => {
      const cur = current(scId, baseVersion)
      const v = validateShortcut(input, { phrasesInUse: store.phrasesInUse(scId) })
      if (!v.ok || !v.value) return { ok: false, issues: v.issues }
      const rule: ShortcutRule = { schemaVersion: 1, id: scId, accountId: ACCOUNT, version: cur.version + 1, enabled: cur.enabled, ...v.value }
      writeVersion(rule, 'edited')
      return { ok: true, shortcut: rule }
    }),

    setEnabled: (scId, enabled, baseVersion) => store.transaction(() => {
      const cur = current(scId, baseVersion)
      if (cur.enabled === enabled) return cur // a repeated tap must not withdraw live proposals
      if (enabled) {
        if (needsPriceReview(cur)) throw new StoreError('conflict', 'Edit and save this shortcut before enabling it: Price change now measures from when it starts watching')
        const v = validateShortcut(cur, { phrasesInUse: store.phrasesInUse(scId) })
        if (!v.ok) throw new StoreError('conflict', v.issues.map(i => i.message).join('. '))
      }
      const rule = { ...cur, version: cur.version + 1, enabled }
      writeVersion(rule, enabled ? 'enabled' : 'paused')
      return rule
    }),

    deleteShortcut: (scId, baseVersion) => store.transaction(() => {
      const cur = current(scId, baseVersion)
      run('UPDATE shortcuts SET deleted_at = ? WHERE id = ?', clock(), scId)
      store.audit('shortcut', scId, 'deleted', `version ${cur.version}`)
      supersede(scId)
    }),

    phrasesInUse: exceptId => all(
      'SELECT voice_phrase FROM shortcuts WHERE account_id = ? AND deleted_at IS NULL AND voice_phrase IS NOT NULL AND id IS NOT ?',
      ACCOUNT, exceptId ?? null,
    ).map(r => r.voice_phrase as string),

    seed: (drafts = VOICE_SEEDS, key = 'seeded') => store.transaction(() => {
      if (get(`SELECT 1 FROM meta WHERE key = ?`, key)) return
      for (const draft of drafts) {
        if (draft.voicePhrase && store.phrasesInUse().includes(draft.voicePhrase)) continue
        const r = store.createShortcut({ ...draft, enabled: true })
        if (!r.ok) throw new Error(`Seed "${draft.voicePhrase ?? draft.action.type}" is invalid: ${r.issues.map(i => i.message).join('. ')}`)
      }
      run(`INSERT INTO meta VALUES (?, ?)`, key, String(clock()))
    }),

    trigger: key => one<TriggerState>('SELECT json FROM trigger_state WHERE account_id = ? AND key = ?', ACCOUNT, key),
    saveTrigger: (key, s) => run('INSERT OR REPLACE INTO trigger_state VALUES (?, ?, ?)', ACCOUNT, key, JSON.stringify(s)),

    epochs: () => Object.fromEntries(all('SELECT key, epoch FROM target_state WHERE account_id = ?', ACCOUNT).map(r => [r.key as string, r.epoch as string])),
    saveEpoch: (key, epoch) => epoch === null
      ? run('DELETE FROM target_state WHERE account_id = ? AND key = ?', ACCOUNT, key)
      : run('INSERT OR REPLACE INTO target_state VALUES (?, ?, ?)', ACCOUNT, key, epoch),

    saveAlert: a => run(
      `INSERT INTO alerts VALUES (?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET json = excluded.json, created_at = excluded.created_at`,
      a.id, ACCOUNT, a.shortcutId, a.createdAt, JSON.stringify(a),
    ),
    alert: aId => one<AlertRecord>('SELECT json FROM alerts WHERE account_id = ? AND id = ?', ACCOUNT, aId),
    // The ID identifies the last displayed row among alerts written in the same millisecond.
    history: (before = Number.MAX_SAFE_INTEGER, limit = 50, beforeId) => many<AlertRecord>(
      `SELECT json FROM alerts
       WHERE account_id = ? AND created_at <= ?
         AND (created_at < ? OR rowid < (SELECT rowid FROM alerts WHERE account_id = ? AND created_at = ? AND id = ?))
       ORDER BY created_at DESC, rowid DESC LIMIT ?`,
      ACCOUNT, before, before, ACCOUNT, before, beforeId ?? null, limit),
    alertsAfter: (after, limit = 50, afterId) => many<AlertRecord>(
      `SELECT json FROM alerts
       WHERE account_id = ? AND created_at >= ?
         AND (created_at > ? OR rowid > (SELECT rowid FROM alerts WHERE account_id = ? AND created_at = ? AND id = ?))
         AND json_extract(json, '$.delivery.phone') = 1
       ORDER BY created_at, rowid LIMIT ?`,
      ACCOUNT, after, after, ACCOUNT, after, afterId ?? null, limit),

    saveProposal: p => store.transaction(() => {
      const prev = get('SELECT status FROM proposals WHERE id = ?', p.id)
      run(
        `INSERT INTO proposals VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET status = excluded.status, json = excluded.json`,
        p.id, ACCOUNT, p.shortcutId, p.alertId, p.status, p.createdAt, JSON.stringify(p),
      )
      if (prev?.status !== p.status) store.audit('proposal', p.id, p.status)
    }),
    proposal: pId => one<Proposal>('SELECT json FROM proposals WHERE account_id = ? AND id = ?', ACCOUNT, pId),
    latestProposalForAlert: aId => one<Proposal>(
      'SELECT json FROM proposals WHERE account_id = ? AND alert_id = ? ORDER BY rowid DESC LIMIT 1', ACCOUNT, aId),
    pendingProposals: () => many<Proposal>(`SELECT json FROM proposals WHERE account_id = ? AND status = 'PENDING' ORDER BY created_at, rowid`, ACCOUNT),

    saveExecution: e => store.transaction(() => {
      const prev = get('SELECT status FROM executions WHERE id = ?', e.id)
      // Only the id conflict is an update; the UNIQUE proposal_id and idempotency_key make a second execution throw.
      run(
        `INSERT INTO executions VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET
          proposal_id = excluded.proposal_id, idempotency_key = excluded.idempotency_key, status = excluded.status, json = excluded.json`,
        e.id, ACCOUNT, e.proposalId, e.idempotencyKey, e.status, e.createdAt, JSON.stringify(e),
      )
      if (prev?.status !== e.status) store.audit('execution', e.id, e.status, e.message)
    }),
    execution: eId => one<Execution>('SELECT json FROM executions WHERE account_id = ? AND id = ?', ACCOUNT, eId),
    executionByKey: key => one<Execution>('SELECT json FROM executions WHERE account_id = ? AND idempotency_key = ?', ACCOUNT, key),
    executionByProposal: pId => one<Execution>('SELECT json FROM executions WHERE account_id = ? AND proposal_id = ?', ACCOUNT, pId),
    openExecutions: () => many<Execution>(
      `SELECT json FROM executions WHERE account_id = ? AND status IN (${OPEN.map(() => '?').join(', ')}) ORDER BY created_at, rowid`, ACCOUNT, ...OPEN),

    settings: () => {
      const saved = one<Settings>('SELECT json FROM settings WHERE account_id = ?', ACCOUNT)
      if (!saved) return structuredClone(DEFAULT_SETTINGS)
      const { glasses, app } = saved.notifications
      return { ...saved, notifications: { glasses, app } }
    },
    saveSettings: s => run('INSERT OR REPLACE INTO settings VALUES (?, ?)', ACCOUNT, JSON.stringify(s)),
    audit: (entity, entityId, event, detail = '') =>
      run('INSERT INTO audit_log (account_id, at, entity, entity_id, event, detail) VALUES (?, ?, ?, ?, ?, ?)', ACCOUNT, clock(), entity, entityId, event, detail),
    auditLog: entityId => all('SELECT at, entity, event, detail FROM audit_log WHERE account_id = ? AND entity_id = ? ORDER BY id', ACCOUNT, entityId)
      .map(r => ({ at: r.at as number, entity: r.entity as string, event: r.event as string, detail: r.detail as string })),
  }

  // Upgrade current rules only. Old versions still describe the rules that produced History.
  store.transaction(() => {
    for (const r of store.listShortcuts()) {
      const items = r.conditions.items.filter(c => (c.type as string) !== 'SL_MISSING')
      const removedCondition = items.length !== r.conditions.items.length
      const action = normalizeLegacyAction(r.action)
      const priceReview = needsPriceReview(r)
      if (!removedCondition && action === r.action && !(priceReview && r.enabled)) continue
      if (!items.length && !r.voicePhrase) { store.deleteShortcut(r.id, r.version); continue }
      const rule = { ...r, version: r.version + 1, conditions: { ...r.conditions, items }, action: action as ShortcutRule['action'] }
      const v = validateShortcut(rule, { phrasesInUse: store.phrasesInUse(r.id) })
      writeVersion({
        ...rule, action: v.value?.action ?? rule.action, enabled: r.enabled && v.ok && !priceReview,
        ...(!v.ok && { draft: true }),
      }, priceReview ? 'price_change_needs_review' : 'migrated')
      // An equivalent action conversion must not rearm a Once rule or discard its cooldown.
      if (!removedCondition && !priceReview && v.ok) {
        const prefix = `${r.id}:`
        run(`UPDATE trigger_state SET json = json_set(json, '$.version', ?)
          WHERE account_id = ? AND substr(key, 1, ?) = ? AND json_extract(json, '$.version') = ?`,
        rule.version, ACCOUNT, prefix.length, prefix, r.version)
      }
    }
  })
  return Object.assign(store, {
    openPersonalJournal(uid?: string) {
      const policy = uid ?? 'multiple-verified-accounts'
      store.transaction(() => {
        const bound = get('SELECT value FROM meta WHERE key = ?', 'personal_uid')
        if (bound && bound.value !== policy) throw new Error('Testnet journal belongs to another policy')
        const version = get('SELECT value FROM meta WHERE key = ?', 'hybrid_session_schema')
        if (bound && version?.value !== '2') throw new Error('Hybrid sessions require a fresh pilot database')
        if (!bound && (get('SELECT 1 FROM proposals LIMIT 1') || get('SELECT 1 FROM shortcuts LIMIT 1') ||
          get('SELECT 1 FROM alerts LIMIT 1') || get('SELECT 1 FROM executions LIMIT 1'))) {
          throw new Error('Personal Testnet requires a separate database')
        }
        db.exec(`CREATE TABLE IF NOT EXISTS personal_sessions (
          digest TEXT PRIMARY KEY, resume_digest TEXT UNIQUE NOT NULL, owner TEXT UNIQUE NOT NULL, mode TEXT NOT NULL,
          generation INTEGER NOT NULL, expires_at INTEGER NOT NULL, account_id TEXT, key_digest TEXT);
          CREATE TABLE IF NOT EXISTS personal_replay (digest TEXT PRIMARY KEY, expires_at INTEGER NOT NULL);`)
        run('INSERT OR IGNORE INTO meta VALUES (?, ?)', 'personal_uid', policy)
        run('INSERT OR IGNORE INTO meta VALUES (?, ?)', 'hybrid_session_schema', '2')
        for (const row of all('SELECT account_id, mode FROM personal_sessions WHERE account_id IS NOT NULL')) {
          const key = 'hybrid-account-mode:' + String(row.account_id)
          const old = get('SELECT value FROM meta WHERE key = ?', key)
          if (!old) run('INSERT INTO meta VALUES (?, ?)', key, String(row.mode))
          else if (old.value !== row.mode) run('UPDATE meta SET value = ? WHERE key = ?', 'conflict', key)
        }
        run(`DELETE FROM personal_sessions WHERE account_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM meta WHERE key = 'hybrid-account-mode:' || personal_sessions.account_id AND value = 'conflict'
        )`)
      })
      return {
        createSession(digest: string, resumeDigest: string, owner: string, mode: HybridMode) {
          return store.transaction(() => {
            const now = clock()
            run('DELETE FROM personal_sessions WHERE expires_at <= ?', now)
            const active = get('SELECT count(*) AS total FROM personal_sessions')
            if (Number(active?.total) >= 16) return null
            const expiresAt = now + 120_000
            run('INSERT INTO personal_sessions VALUES (?, ?, ?, ?, 1, ?, NULL, NULL)', digest, resumeDigest, owner, mode, expiresAt)
            return { generation: 1, expiresAt, mode }
          })
        },
        session(digest: string) {
          const row = get('SELECT * FROM personal_sessions WHERE digest = ? AND expires_at > ?', digest, clock())
          return row ? { owner: String(row.owner), keyDigest: row.key_digest as string | null, accountId: row.account_id as string | null,
            mode: row.mode as HybridMode, generation: Number(row.generation), expiresAt: Number(row.expires_at) } : null
        },
        resume(resumeDigest: string, digest: string, replacement: string) {
          return store.transaction(() => {
            const now = clock()
            const row = get('SELECT * FROM personal_sessions WHERE resume_digest = ? AND expires_at > ?', resumeDigest, now)
            if (!row) return null
            const expiresAt = Math.min(Number(row.expires_at), now + 120_000)
            const generation = Number(row.generation) + 1
            run('UPDATE personal_sessions SET digest = ?, resume_digest = ?, generation = ?, expires_at = ?, key_digest = NULL WHERE owner = ?',
              digest, replacement, generation, expiresAt, String(row.owner))
            return { owner: String(row.owner), generation, expiresAt, mode: row.mode as HybridMode }
          })
        },
        ownerActive(owner: string) {
          return !!get('SELECT 1 FROM personal_sessions WHERE owner = ? AND expires_at > ?', owner, clock())
        },
        personalSigner(accountId: string) {
          const row = get("SELECT owner FROM personal_sessions WHERE mode = 'personal' AND account_id = ? AND expires_at > ?", accountId, clock())
          return row ? String(row.owner) : null
        },
        bind(owner: string, generation: number, accountId: string, keyDigest: string, mode: HybridMode) {
          return store.transaction(() => {
            const now = clock()
            const modeKey = 'hybrid-account-mode:' + accountId
            const previousMode = get('SELECT value FROM meta WHERE key = ?', modeKey)
            if (previousMode && previousMode.value !== mode) return false
            if (get('SELECT 1 FROM personal_sessions WHERE account_id = ? AND mode != ? AND expires_at > ?', accountId, mode, now)) return false
            if (mode === 'personal' && get("SELECT 1 FROM personal_sessions WHERE mode = 'personal' AND owner != ? AND account_id = ? AND expires_at > ?", owner, accountId, now)) return false
            const result = db.prepare(`UPDATE personal_sessions SET key_digest = ?, account_id = ?, expires_at = ?
              WHERE owner = ? AND generation = ? AND mode = ? AND expires_at > ? AND key_digest IS NULL AND (account_id IS NULL OR account_id = ?)`)
              .run(keyDigest, accountId, now + 2 * 60 * 60_000, owner, generation, mode, now, accountId)
            if (result.changes !== 1) return false
            run('INSERT OR IGNORE INTO meta VALUES (?, ?)', modeKey, mode)
            return true
          })
        },
        revoke(owner: string) {
          run('DELETE FROM personal_sessions WHERE owner = ?', owner)
        },
        ownsOrderReference(owner: string, orderLinkId: string) {
          return !!get(`SELECT 1 FROM proposals WHERE account_id = ? AND shortcut_id = ?
            AND json_extract(json, '$.terms.orderLinkId') = ?`, ACCOUNT, owner, orderLinkId)
        },
        claimDemoWrite(accountId: string, cooldownMs: number) {
          const key = 'demo-write:' + accountId
          const previous = get('SELECT value FROM meta WHERE key = ?', key)
          const now = clock()
          if (previous && now < Number(previous.value) + cooldownMs) return false
          run('INSERT OR REPLACE INTO meta VALUES (?, ?)', key, String(now))
          return true
        },
        consume(digests: string[], expiresAt: number) {
          return store.transaction(() => {
            run('DELETE FROM personal_replay WHERE expires_at <= ?', clock())
            if (new Set(digests).size !== digests.length || digests.some(digest => get('SELECT 1 FROM personal_replay WHERE digest = ?', digest))) return false
            for (const digest of digests) run('INSERT INTO personal_replay VALUES (?, ?)', digest, expiresAt)
            return true
          })
        },
        history(owner: string) {
          return many<Proposal>('SELECT json FROM proposals WHERE account_id = ? AND shortcut_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 50', ACCOUNT, owner)
        },
      }
    },
  })
}
