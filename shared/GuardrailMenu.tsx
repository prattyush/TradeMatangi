import { useEffect, useRef, useState } from 'react'

/** Every guardrail the dropdown lists, in menu order (the backend's `FLAG_NAMES`). Only the `dynamic` ones (the backend's `DYNAMIC`, today
 * just Order timing) can be switched during a session; the others show their state locked, to be changed in Settings for the next session. */
export const GUARDRAIL_MENU_ITEMS: ReadonlyArray<{ name: string; label: string; hint: string; dynamic: boolean }> = [
  { name: 'cooldown', label: 'Cooldown', hint: 'Pause after consecutive losses', dynamic: false },
  { name: 'ban', label: 'Ban', hint: 'Stop trading at the capital loss limit', dynamic: false },
  { name: 'maxsize', label: 'Max size', hint: 'Cap on capital in use', dynamic: false },
  { name: 'maxentry', label: 'Max per entry', hint: 'Reduce an entry to the cap', dynamic: false },
  { name: 'mingap', label: 'Min gap', hint: 'Minimum minutes between entries', dynamic: false },
  { name: 'timing', label: 'Order timing', hint: 'Orders only around the bar close', dynamic: true },
]

export const LOCKED_GUARDRAIL_HINT = 'Fixed for this session. Change it in Settings > GuardRails for the next session.'

interface Props {
  /** Live on / off state per guardrail name; a name missing from it shows as off. */
  flags: Record<string, boolean>
  /** Called with the new state; switching a guardrail ON applies at once, switching one OFF asks first. */
  onToggle: (name: string, active: boolean) => void | Promise<void>
  disabled?: boolean
  /** The Block Rectangle box drawn this session (`active` false once a bar has closed outside it). */
  blockRect?: { price_min: number; price_max: number; right?: string | null; active?: boolean } | null
  /** "Draw block rectangle" was pressed and the next rectangle drawn on a chart becomes the box. */
  blockRectArmed?: boolean
  onDrawBlockRect?: () => void
  onCancelBlockRect?: () => void
  onClearBlockRect?: () => void | Promise<void>
}

/** A header dropdown of tick boxes for turning guardrails on or off during a trading session (Phase 28). Shared by the website and the
 * Windows app; it only reports the toggle, the host sends it to the backend and passes the confirmed flags back. */
export default function GuardrailMenu({ flags, onToggle, disabled = false, blockRect = null, blockRectArmed = false, onDrawBlockRect, onCancelBlockRect, onClearBlockRect }: Props) {
  const [open, setOpen] = useState(false)
  const [confirmOff, setConfirmOff] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const root = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const close = () => { setOpen(false); setConfirmOff(null) }
    const onDown = (event: MouseEvent) => { if (root.current && !root.current.contains(event.target as Node)) close() }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') close() }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])

  const apply = async (name: string, active: boolean) => {
    setBusy(true)
    try { await onToggle(name, active) } finally { setBusy(false); setConfirmOff(null) }
  }
  const boxActive = Boolean(blockRect && blockRect.active !== false)
  const onCount = GUARDRAIL_MENU_ITEMS.filter(item => flags[item.name]).length + (boxActive ? 1 : 0)

  return (
    <div ref={root} style={{ position: 'relative', display: 'inline-block' }} data-testid="guardrail-menu">
      <button
        type="button" disabled={disabled} aria-haspopup="menu" aria-expanded={open}
        title="Turn guardrails on or off for this session"
        onClick={() => setOpen(value => !value)}
        style={{ background: boxActive ? '#3d1f1f' : '#161b22', border: `1px solid ${boxActive ? '#f85149' : '#30363d'}`, color: '#e6edf3', borderRadius: 6, padding: '4px 10px', fontSize: 12, cursor: disabled ? 'default' : 'pointer', fontWeight: 600 }}
      >
        Guardrails ({onCount}) ▾
      </button>
      {open && (
        <div role="menu" style={{ position: 'absolute', top: '100%', right: 0, zIndex: 50, marginTop: 4, minWidth: 250, background: '#0d1117', border: '1px solid #30363d', borderRadius: 6, padding: 6, boxShadow: '0 6px 20px rgba(0,0,0,.5)' }}>
          {GUARDRAIL_MENU_ITEMS.map(item => {
            const on = Boolean(flags[item.name])
            const locked = !item.dynamic
            return (
              <div key={item.name}>
                <label
                  role="menuitemcheckbox" aria-checked={on} title={locked ? `${item.hint}. ${LOCKED_GUARDRAIL_HINT}` : item.hint}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '5px 8px', borderRadius: 4, cursor: locked || busy ? 'default' : 'pointer', color: locked ? '#8b949e' : '#e6edf3', fontSize: 12 }}
                >
                  <input
                    type="checkbox" checked={on} disabled={locked || busy} data-testid={`guardrail-toggle-${item.name}`}
                    onChange={() => { if (on) setConfirmOff(item.name); else void apply(item.name, true) }}
                  />
                  <span style={{ flex: 1 }}>{item.label}</span>
                  <span style={{ fontSize: 10, color: '#8b949e' }}>{locked ? 'locked' : on ? 'on' : 'off'}</span>
                </label>
                {confirmOff === item.name && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '2px 8px 6px 30px', fontSize: 11, color: '#f0883e' }}>
                    Turn off {item.label}?
                    <button type="button" onClick={() => void apply(item.name, false)} style={{ fontSize: 11, cursor: 'pointer' }}>Turn off</button>
                    <button type="button" onClick={() => setConfirmOff(null)} style={{ fontSize: 11, cursor: 'pointer' }}>Keep on</button>
                  </div>
                )}
              </div>
            )
          })}
          {onDrawBlockRect && (
            <div style={{ borderTop: '1px solid #21262d', marginTop: 4, padding: '6px 8px', fontSize: 12 }} data-testid="guardrail-block-rect">
              <div style={{ color: '#e6edf3', marginBottom: 4 }}>Block rectangle</div>
              {boxActive && blockRect ? (
                <>
                  <div style={{ color: '#f85149', fontSize: 11, marginBottom: 4 }}>
                    Orders blocked until a bar closes above {blockRect.price_max.toFixed(2)} or below {blockRect.price_min.toFixed(2)}{blockRect.right ? ` (${blockRect.right} chart)` : ''}
                  </div>
                  <button type="button" onClick={() => void onClearBlockRect?.()} style={{ fontSize: 11, cursor: 'pointer' }}>Remove block</button>
                </>
              ) : blockRectArmed ? (
                <>
                  <div style={{ color: '#f0883e', fontSize: 11, marginBottom: 4 }}>Pick the Rectangle tool and draw the box on a chart, around the current price.</div>
                  <button type="button" onClick={() => onCancelBlockRect?.()} style={{ fontSize: 11, cursor: 'pointer' }}>Cancel</button>
                </>
              ) : (
                <button type="button" onClick={() => { onDrawBlockRect(); setOpen(false) }} style={{ fontSize: 11, cursor: 'pointer' }} data-testid="guardrail-draw-block-rect">
                  Draw block rectangle
                </button>
              )}
            </div>
          )}
          <div style={{ borderTop: '1px solid #21262d', marginTop: 4, padding: '5px 8px 2px', fontSize: 10, color: '#8b949e' }}>
            Only Order timing can be changed during a session. The locked ones are set in Settings &gt; GuardRails and apply from the next session. Changes here apply to this session only.
          </div>
        </div>
      )}
    </div>
  )
}
