import { useState } from 'react'

interface Props {
  type: 'BLOCK' | 'COOLDOWN' | 'BAN' | 'TIMING' | 'RECTANGLE' | 'AVERAGING' | 'BARLOCK'
  reason: string
}

const TYPE_COLOR: Record<string, string> = {
  BLOCK: '#f0883e',
  COOLDOWN: '#d29922',
  BAN: '#f85149',
}

const TYPE_LABEL: Record<string, string> = {
  BLOCK: 'Trading Paused',
  COOLDOWN: 'Cooldown Active',
  BAN: 'Trading Suspended',
}

/**
 * The lasting BAN notice. A BAN lasts for the rest of the session and the trader still has to stop the session, flatten, and stop a
 * screen recording, so it is a corner notice that leaves every control usable and can be minimised to a small pill. BLOCK and
 * COOLDOWN are toasts that vanish by themselves (`flashGuardrail` in `shared/notifications.ts`); this component shows nothing for them.
 */
export default function GuardRailPopup({ type, reason }: Props) {
  const color = TYPE_COLOR[type] ?? '#f0883e'
  const label = TYPE_LABEL[type] ?? 'GuardRail Active'
  const isBan = type === 'BAN'
  const [minimised, setMinimised] = useState(false)

  if (isBan) {
    if (minimised) {
      return (
        <button
          onClick={() => setMinimised(false)}
          title="Show the guardrail message"
          aria-label="Trading suspended — show message"
          style={{
            position: 'fixed', bottom: 20, right: 20, zIndex: 2000, background: '#161b22', border: `1px solid ${color}`,
            color, borderRadius: 16, padding: '4px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer',
          }}
        >
          Trading suspended
        </button>
      )
    }
    return (
      <div
        role="alertdialog"
        aria-label="Guardrail active"
        style={{
          position: 'fixed', bottom: 20, right: 20, zIndex: 2000, maxWidth: 'min(400px, 90vw)',
          background: '#161b22', border: `1px solid ${color}`, borderRadius: 10, padding: '14px 18px',
          display: 'flex', flexDirection: 'column', gap: 10, boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 15, fontWeight: 700, color }}>{label}</span>
          <button
            onClick={() => setMinimised(true)}
            title="Minimise"
            aria-label="Minimise the guardrail message"
            style={{ marginLeft: 'auto', background: 'none', border: 'none', color: '#8b949e', cursor: 'pointer', fontSize: 16 }}
          >✕</button>
        </div>
        <div style={{ background: '#0d1117', borderRadius: 6, padding: '10px 14px', fontSize: 13, color: '#e6edf3', lineHeight: 1.5 }}>{reason}</div>
        <div style={{ fontSize: 11, color: '#8b949e' }}>
          Trading is suspended for the rest of this session. You can still stop the session and stop a screen recording. Start a new session to resume trading.
        </div>
      </div>
    )
  }

  return null
}
