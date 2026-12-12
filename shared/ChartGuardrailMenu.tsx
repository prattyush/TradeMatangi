import { useEffect, useRef, useState } from 'react'

/** A chart's guardrail key: its right for an options chart, "UL" for the underlying (the only chart of an equity session). */
export type ChartGuardrailKey = 'CE' | 'PE' | 'UL'
export type AveragingMode = 'block' | 'cap'

/** What the backend reports per session (`chart_guardrails`): the guardrails switched on, keyed by chart. */
export type BarLockWant = 'bull' | 'bear'
export const BAR_LOCK_INTERVAL_OPTIONS = [3, 5, 15] as const
export interface BarLock { want: BarLockWant; interval_secs: number; armed_at?: number }

export interface ChartGuardrailsState {
  averaging?: Partial<Record<ChartGuardrailKey, { mode: AveragingMode }>>
  /** Charts locked until a bar of the chosen colour closes on them (an underlying lock holds back every instrument). */
  bar_locks?: Partial<Record<ChartGuardrailKey, BarLock>>
}

/** The chart a pane is: CE or PE on an options pane, the underlying otherwise. */
export function chartGuardrailKey(right: string | null | undefined): ChartGuardrailKey {
  return right === 'CE' || right === 'PE' ? right : 'UL'
}

/** BAN Averaging guards a position, so it is offered on CE, PE and an equity session's chart, never on an options session's underlying. */
export function averagingAvailable(chart: ChartGuardrailKey, optionsSession: boolean): boolean {
  return chart !== 'UL' || !optionsSession
}

export const AVERAGING_HINT = 'No adding to a trade that is in loss on this chart. Once on, it cannot be switched off while a position is open on it.'
export const AVERAGING_MODE_LABEL: Record<AveragingMode, string> = {
  block: 'Refuse adds while in loss',
  cap: 'Trim adds in loss to the first entry size',
}

export const BAR_LOCK_HINT = 'Refuses new entries until a bar of the chosen colour closes on this chart. A bar counts only when its body is at least 20% of its high to low; a smaller body is a doji and does not count. It cannot be switched off: only its bar lifts it.'
export const UNDERLYING_LOCK_HINT = 'The underlying chart locks every instrument until its bar closes.'

export function barLockLabel(lock: BarLock): string {
  return `Waiting for a ${lock.want} bar (${Math.round(lock.interval_secs / 60)} min)`
}

interface Props {
  chart: ChartGuardrailKey
  /** An options session: the underlying chart then has no BAN Averaging. */
  optionsSession: boolean
  state: ChartGuardrailsState
  /** Switch BAN Averaging on or off for this chart; the host sends it to the backend and passes the confirmed state back. */
  onSetAveraging: (enabled: boolean, mode: AveragingMode) => void | Promise<void>
  /** Lock this chart until a bar of `want` closes on a `intervalMin`-minute candle. There is no way to take a lock off. */
  onArmBarLock: (want: BarLockWant, intervalMin: number) => void | Promise<void>
  disabled?: boolean
}

/** A dropdown beside a chart's Maximize button for the guardrails that belong to that chart (Phase 28), so the right-click menu stays
 * short. It only reports what was asked; the host calls the backend and handles a refusal. */
export default function ChartGuardrailMenu({ chart, optionsSession, state, onSetAveraging, onArmBarLock, disabled = false }: Props) {
  const [open, setOpen] = useState(false)
  const [confirmOff, setConfirmOff] = useState(false)
  const [busy, setBusy] = useState(false)
  const [draftMode, setDraftMode] = useState<AveragingMode>('block')
  const [draftWant, setDraftWant] = useState<BarLockWant>('bear')
  const [draftInterval, setDraftInterval] = useState<number>(3)
  const [confirmLock, setConfirmLock] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = () => { setOpen(false); setConfirmOff(false); setConfirmLock(false) }
    const onDown = (event: MouseEvent) => { if (root.current && !root.current.contains(event.target as Node)) close() }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close() }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])

  const showAveraging = averagingAvailable(chart, optionsSession)
  const averaging = state.averaging?.[chart]
  const averagingOn = Boolean(averaging)
  const mode: AveragingMode = averaging?.mode ?? draftMode
  const ownLock = state.bar_locks?.[chart]
  const underlyingLock = chart === 'UL' ? undefined : state.bar_locks?.UL
  const activeCount = (averagingOn ? 1 : 0) + (ownLock ? 1 : 0) + (underlyingLock ? 1 : 0)

  const run = async (action: () => void | Promise<void>) => {
    setBusy(true)
    try { await action() } finally { setBusy(false); setConfirmOff(false); setConfirmLock(false) }
  }

  return (
    <div ref={root} style={{ position: 'relative', display: 'inline-block' }} data-testid={`chart-guardrails-${chart}`}>
      <button
        type="button" disabled={disabled} aria-haspopup="menu" aria-expanded={open}
        title="Guardrails for this chart"
        onClick={event => { event.stopPropagation(); setOpen(value => !value) }}
        style={{
          background: activeCount ? '#3d1f1f' : '#161b22', border: `1px solid ${activeCount ? '#f85149' : '#30363d'}`, color: '#e6edf3',
          borderRadius: 4, padding: '2px 8px', fontSize: 11, cursor: disabled ? 'default' : 'pointer', fontWeight: 600,
        }}
        data-testid={`chart-guardrails-button-${chart}`}
      >
        Guards{activeCount ? ` (${activeCount})` : ''} ▾
      </button>
      {open && (
        <div role="menu" onClick={event => event.stopPropagation()}
          style={{ position: 'absolute', top: '100%', right: 0, zIndex: 60, marginTop: 4, minWidth: 270, background: '#0d1117', border: '1px solid #30363d', borderRadius: 6, padding: 6, boxShadow: '0 6px 20px rgba(0,0,0,.5)', textAlign: 'left' }}>
          <div style={{ padding: '2px 8px 4px', fontSize: 10, color: '#8b949e', textTransform: 'uppercase', letterSpacing: 0.5 }}>
            {chart === 'UL' ? 'Underlying chart' : `${chart} chart`}
          </div>
          {showAveraging && <>
          <label
            role="menuitemcheckbox" aria-checked={averagingOn} title={AVERAGING_HINT}
            style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', borderRadius: 4, cursor: busy ? 'default' : 'pointer', color: '#e6edf3', fontSize: 12 }}
          >
            <input
              type="checkbox" checked={averagingOn} disabled={busy} data-testid={`chart-guardrail-averaging-${chart}`}
              onChange={() => { if (averagingOn) setConfirmOff(true); else void run(() => onSetAveraging(true, draftMode)) }}
            />
            <span style={{ flex: 1 }}>BAN Averaging</span>
            <span style={{ fontSize: 10, color: averagingOn ? '#f85149' : '#8b949e' }}>{averagingOn ? 'on' : 'off'}</span>
          </label>
          <div style={{ padding: '0 8px 4px 30px', display: 'grid', gap: 2 }}>
            {(Object.keys(AVERAGING_MODE_LABEL) as AveragingMode[]).map(option => (
              <label key={option} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: '#8b949e', cursor: busy ? 'default' : 'pointer' }}>
                <input
                  type="radio" name={`averaging-mode-${chart}`} checked={mode === option} disabled={busy}
                  data-testid={`chart-guardrail-averaging-mode-${option}-${chart}`}
                  onChange={() => { setDraftMode(option); if (averagingOn) void run(() => onSetAveraging(true, option)) }}
                />
                {AVERAGING_MODE_LABEL[option]}
              </label>
            ))}
          </div>
          {confirmOff && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 8px 6px 30px', fontSize: 11, color: '#f0883e' }}>
              Turn off BAN Averaging?
              <button type="button" onClick={() => void run(() => onSetAveraging(false, mode))} style={{ fontSize: 11, cursor: 'pointer' }}>Turn off</button>
              <button type="button" onClick={() => setConfirmOff(false)} style={{ fontSize: 11, cursor: 'pointer' }}>Keep on</button>
            </div>
          )}
          </>}
          <div style={{ borderTop: showAveraging ? '1px solid #21262d' : undefined, marginTop: showAveraging ? 4 : 0, padding: '6px 8px', fontSize: 12 }} data-testid={`chart-guardrail-barlock-${chart}`}>
            <div style={{ color: '#e6edf3', marginBottom: 4 }} title={BAR_LOCK_HINT}>Wait for a bull or bear bar</div>
            {ownLock ? (
              <div style={{ color: '#f85149', fontSize: 11 }} data-testid={`chart-guardrail-barlock-active-${chart}`}>{barLockLabel(ownLock)}. Entries on {chart === 'UL' ? 'every chart' : 'this chart'} are refused until it closes.</div>
            ) : (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <select value={draftWant} onChange={event => setDraftWant(event.target.value === 'bull' ? 'bull' : 'bear')} disabled={busy} aria-label="Bar colour" data-testid={`chart-guardrail-barlock-want-${chart}`} style={{ fontSize: 11 }}>
                    <option value="bear">Bear bar</option>
                    <option value="bull">Bull bar</option>
                  </select>
                  <select value={draftInterval} onChange={event => setDraftInterval(Number(event.target.value))} disabled={busy} aria-label="Candle interval" data-testid={`chart-guardrail-barlock-interval-${chart}`} style={{ fontSize: 11 }}>
                    {BAR_LOCK_INTERVAL_OPTIONS.map(minutes => <option key={minutes} value={minutes}>{minutes} min</option>)}
                  </select>
                  <button type="button" disabled={busy} onClick={() => setConfirmLock(true)} style={{ fontSize: 11, cursor: 'pointer' }} data-testid={`chart-guardrail-barlock-arm-${chart}`}>Lock</button>
                </div>
                {confirmLock && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, paddingTop: 6, fontSize: 11, color: '#f0883e', flexWrap: 'wrap' }}>
                    Lock {chart === 'UL' ? 'every instrument' : `${chart} entries`} until a {draftWant} {draftInterval}-min bar closes? You cannot undo this.
                    <button type="button" onClick={() => void run(() => onArmBarLock(draftWant, draftInterval))} style={{ fontSize: 11, cursor: 'pointer' }} data-testid={`chart-guardrail-barlock-confirm-${chart}`}>Lock</button>
                    <button type="button" onClick={() => setConfirmLock(false)} style={{ fontSize: 11, cursor: 'pointer' }}>Cancel</button>
                  </div>
                )}
              </>
            )}
            {underlyingLock && !ownLock && <div style={{ color: '#f85149', fontSize: 11, marginTop: 4 }} title={UNDERLYING_LOCK_HINT}>Underlying locked: {barLockLabel(underlyingLock)}</div>}
            <div style={{ color: '#8b949e', fontSize: 10, marginTop: 4 }}>A bar counts only if its body is at least 20% of its high to low; a smaller body is a doji.</div>
          </div>
          <div style={{ borderTop: '1px solid #21262d', marginTop: 4, padding: '5px 8px 2px', fontSize: 10, color: '#8b949e' }}>
            Applies to this session only. A bar lock cannot be taken off; BAN Averaging cannot be switched off, or change mode, while a position is open on this chart.
          </div>
        </div>
      )}
    </div>
  )
}
