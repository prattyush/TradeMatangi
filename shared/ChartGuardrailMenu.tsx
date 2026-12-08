import { useEffect, useRef, useState } from 'react'

/** A chart's guardrail key: its right for an options chart, "UL" for the underlying (the only chart of an equity session). */
export type ChartGuardrailKey = 'CE' | 'PE' | 'UL'
export type AveragingMode = 'block' | 'cap'

/** What the backend reports per session (`chart_guardrails`): the guardrails switched on, keyed by chart. */
export interface ChartGuardrailsState {
  averaging?: Partial<Record<ChartGuardrailKey, { mode: AveragingMode }>>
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

interface Props {
  chart: ChartGuardrailKey
  /** An options session: the underlying chart then has no BAN Averaging. */
  optionsSession: boolean
  state: ChartGuardrailsState
  /** Switch BAN Averaging on or off for this chart; the host sends it to the backend and passes the confirmed state back. */
  onSetAveraging: (enabled: boolean, mode: AveragingMode) => void | Promise<void>
  disabled?: boolean
}

/** A dropdown beside a chart's Maximize button for the guardrails that belong to that chart (Phase 28), so the right-click menu stays
 * short. It only reports what was asked; the host calls the backend and handles a refusal. */
export default function ChartGuardrailMenu({ chart, optionsSession, state, onSetAveraging, disabled = false }: Props) {
  const [open, setOpen] = useState(false)
  const [confirmOff, setConfirmOff] = useState(false)
  const [busy, setBusy] = useState(false)
  const [draftMode, setDraftMode] = useState<AveragingMode>('block')
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = () => { setOpen(false); setConfirmOff(false) }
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
  const activeCount = averagingOn ? 1 : 0
  if (!showAveraging) return null

  const run = async (action: () => void | Promise<void>) => {
    setBusy(true)
    try { await action() } finally { setBusy(false); setConfirmOff(false) }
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
          <div style={{ borderTop: '1px solid #21262d', marginTop: 4, padding: '5px 8px 2px', fontSize: 10, color: '#8b949e' }}>
            Applies to this session only. BAN Averaging cannot be switched off, or change mode, while a position is open on this chart.
          </div>
        </div>
      )}
    </div>
  )
}
