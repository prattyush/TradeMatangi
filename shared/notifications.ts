/** Browser-local trading message journal. No backend calls on the execution path. */
export type NotificationLevel = 'error' | 'warning' | 'info' | 'success'
export interface NotificationRecord {
  id: string
  message: string
  level: NotificationLevel
  source: string
  firstAt: number
  lastAt: number
  count: number
  sessionId?: string
  symbol?: string
  mode?: string
  unread: boolean
}
/** visible is the ids of the errors shown as toasts right now, oldest first; each vanishes by itself after TOAST_MS. */
export interface NotificationState { records: NotificationRecord[]; visible: string[] }
export const NOTIFICATION_LIMIT = 100
/** How long an error toast stays on screen; the pointer over it holds it. */
export const TOAST_MS = 5000
/** A repeat of an error shows again when its last occurrence is older than this and its toast is gone (a retry deserves feedback; a failing loop does not toast every few seconds). */
const RESHOW_AFTER_MS = 10_000
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000
const listeners = new Set<() => void>()
let state: NotificationState = { records: [], visible: [] }
let storageKey = ''
export type NotificationContext = Pick<NotificationRecord, 'sessionId' | 'symbol' | 'mode'>
let context: NotificationContext = {}
let persistTimer: ReturnType<typeof setTimeout> | undefined
const timers = new Map<string, ReturnType<typeof setTimeout>>()
const held = new Set<string>()
const reported = new WeakSet<object>()
const recentErrors = new Map<string, { source: string; at: number }>()
export function subscribeNotifications(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } }
export function getNotifications() { return state }
export function getNotificationScope() { return storageKey }
export function getNotificationContext() { return { ...context } }
export function flushNotifications() {
  if (persistTimer) clearTimeout(persistTimer)
  if (storageKey) try { localStorage.setItem(storageKey, JSON.stringify(state.records)) } catch {}
}
function publish(records: NotificationRecord[], visible: string[]) {
  const retained = new Set(records.map(record => record.id))
  visible = visible.filter(id => retained.has(id))
  for (const [id,timer] of timers) if (!visible.includes(id) || held.has(id)) { clearTimeout(timer); timers.delete(id) }
  for (const id of held) if (!visible.includes(id)) held.delete(id)
  state = { records, visible }; listeners.forEach(fn => fn())
  for (const id of visible) if (!timers.has(id) && !held.has(id)) timers.set(id,setTimeout(()=>dismissNotification(id),TOAST_MS))
  // Batch storage writes off the user action/SSE callback path.
  if (persistTimer) clearTimeout(persistTimer)
  const key = storageKey
  const snapshot = records
  if (key) persistTimer = setTimeout(() => { try { localStorage.setItem(key, JSON.stringify(snapshot)) } catch { /* Quota/privacy mode: memory history still works. */ } }, 100)
}
export function validNotification(value: unknown): value is NotificationRecord {
  if (!value || typeof value !== 'object') return false
  const n = value as NotificationRecord
  return typeof n.id === 'string' && typeof n.message === 'string' && n.message.length <= 4000 &&
    ['error', 'warning', 'info', 'success'].includes(n.level) && typeof n.source === 'string' &&
    Number.isFinite(n.firstAt) && Number.isFinite(n.lastAt) && Number.isInteger(n.count) && n.count > 0 &&
    typeof n.unread === 'boolean' && [n.sessionId, n.symbol, n.mode].every(v => v == null || typeof v === 'string')
}
export function setNotificationAccount(account: string | null, backend = '') {
  const key = account ? `tradematangi_notifications_v1:${backend}:${account}` : ''
  if (key === storageKey) return
  if (persistTimer) { clearTimeout(persistTimer); if (storageKey) { try { localStorage.setItem(storageKey, JSON.stringify(state.records)) } catch {} } }
  timers.forEach(timer => clearTimeout(timer)); timers.clear(); held.clear(); recentErrors.clear(); context = {}; storageKey = key
  let records: NotificationRecord[] = []
  if (key) try { const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? '[]'); if (Array.isArray(parsed)) records = parsed.filter(validNotification).filter(n => n.lastAt > Date.now()-RETENTION_MS).slice(0,NOTIFICATION_LIMIT) } catch {}
  // Restoring history must not replay old flashes.
  publish(records, [])
}
export function setNotificationContext(value: typeof context) { context = value }
export function dismissNotification(id: string) {
  const timer = timers.get(id); if (timer) clearTimeout(timer); timers.delete(id); held.delete(id)
  publish(state.records, state.visible.filter(item => item !== id))
}
/** The pointer is over a toast: it stays until released, then gets a fresh TOAST_MS. */
export function holdNotification(id: string) {
  if (!state.visible.includes(id)) return
  held.add(id); const timer = timers.get(id); if (timer) clearTimeout(timer); timers.delete(id)
}
export function releaseNotification(id: string) {
  if (!held.delete(id) || !state.visible.includes(id) || timers.has(id)) return
  timers.set(id,setTimeout(()=>dismissNotification(id),TOAST_MS))
}
export function markNotificationsRead() { publish(state.records.map(n => ({ ...n, unread: false })), state.visible) }
export function clearNotifications() { timers.forEach(timer => clearTimeout(timer)); timers.clear(); held.clear(); publish([], []) }
export function flashMessage(message: string, level: NotificationLevel = 'error', source = 'Website', details: NotificationContext = context) {
  const text = message.replace(/^Error:\s*/, '').trim().slice(0,4000)
  if (!text) return
  const now = Date.now()
  const previous = state.records.find(n => n.message === text && n.level === level && n.sessionId === details.sessionId && now-n.lastAt < 30_000)
  const entry: NotificationRecord = previous ? { ...previous, lastAt: now, count: previous.count+1, unread: true } : {
    id: globalThis.crypto?.randomUUID?.() ?? `${now}-${Math.random().toString(36).slice(2)}`,
    message: text, level, source, firstAt: now, lastAt: now, count: 1, unread: true, ...details,
  }
  const records = [entry, ...state.records.filter(n => n.id !== entry.id && now-n.lastAt < RETENTION_MS)].slice(0,NOTIFICATION_LIMIT)
  // A repeat while its toast is up only counts (the clock is not extended); a repeat after the toast is gone shows again once the
  // error has been quiet for RESHOW_AFTER_MS, so a retry gets feedback and a failing loop does not toast every few seconds.
  const showAgain = level === 'error' && (!previous || (!state.visible.includes(previous.id) && now-previous.lastAt >= RESHOW_AFTER_MS))
  const visible = showAgain ? [...state.visible.filter(id => id !== entry.id),entry.id] : state.visible
  publish(records,visible)
}
const GUARDRAIL_LABEL: Record<string, string> = { BLOCK: 'Trading Paused', COOLDOWN: 'Cooldown Active', BAN: 'Trading Suspended', TIMING: 'Outside Order Window', LABELS: 'Label Trades First', RECTANGLE: 'Block Rectangle', AVERAGING: 'BAN Averaging', BARLOCK: 'Waiting for a Bar' }
/** A guardrail BLOCK or COOLDOWN: a toast that vanishes by itself (a BAN is a lasting state and keeps its own notice). */
export function flashGuardrail(type: string, reason: string) {
  const label = GUARDRAIL_LABEL[type.toUpperCase()] ?? 'GuardRail active'
  flashMessage(`${label} · ${reason}`, 'error', 'GuardRails')
}
export function flashError(error: unknown, source = 'Website', details: NotificationContext = context) {
  if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError') return
  if (error && typeof error === 'object') { if (reported.has(error)) return; reported.add(error) }
  const message = (error instanceof Error ? error.message : String(error)).replace(/^Error:\s*/, '').trim()
  // A guardrail refusal that reached a generic error path (an order edit, a strategy change) reads like the guardrail toast.
  const guardrail = /^GUARDRAIL:(TIMING|LABELS|RECTANGLE|AVERAGING|BARLOCK):\s*(.*)$/.exec(message)
  if (guardrail) { flashGuardrail(guardrail[1], guardrail[2]); return }
  const key = `${details.sessionId ?? ''}:${message}`
  const previous = recentErrors.get(key)
  if (previous && previous.source !== source && Date.now() - previous.at < 1000) return
  recentErrors.set(key, { source, at: Date.now() })
  while (recentErrors.size > NOTIFICATION_LIMIT) recentErrors.delete(recentErrors.keys().next().value!)
  flashMessage(message, 'error', source, details)
}


export function flashPatternAlert(alert: {title: string; description: string; severity: string; pattern?: string; category?: string; trade_suggestion?: string | null}) {
  const message = [alert.title, alert.pattern && `Pattern: ${alert.pattern}`, alert.category && `Category: ${alert.category}`, alert.description, alert.trade_suggestion].filter(Boolean).join('\n')
  flashMessage(message,alert.severity === 'critical' ? 'error' : alert.severity === 'warning' ? 'warning' : 'info','Pattern alert')
}
