import { createPortal } from 'react-dom'

/** The picked strategy or order line (Phase 28 Sprint 15): its name and where (viewport pixels) to show its actions. */
export interface LineSelection { kind: 'strategy' | 'order'; id: string; label: string; x: number; y: number; armed: boolean }

const buttonStyle: React.CSSProperties = { background: '#21262d', border: '1px solid #30363d', color: '#e6edf3', borderRadius: 4, cursor: 'pointer', fontSize: 11, padding: '1px 8px' }

/** Beside the click: **Shift** (then the next click on the chart is the new price) and **Cancel**. Drawn into `document.body`. */
export default function LineShiftBar({ selection, onShift, onCancel }: { selection: LineSelection | null; onShift: () => void; onCancel: () => void }) {
  if (!selection) return null
  const width = selection.armed ? 330 : 240
  return createPortal(
    <div
      role="toolbar" aria-label={`${selection.label} selected`}
      onMouseDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      style={{ position: 'fixed', left: Math.max(8, Math.min(selection.x + 10, window.innerWidth - width - 8)), top: Math.max(8, selection.y + 14), zIndex: 2000, display: 'flex', alignItems: 'center', gap: 6, padding: '5px 8px', background: '#161b22', border: '1px solid #f0883e', borderRadius: 6, boxShadow: '0 8px 24px rgba(0,0,0,0.45)', fontSize: 11, color: '#e6edf3' }}
    >
      <span>{selection.label}</span>
      {selection.armed
        ? <span style={{ color: '#f0883e' }}>click the new price · Esc cancels</span>
        : <button type="button" style={buttonStyle} title="Then click on the chart where it should go" onClick={onShift}>Shift</button>}
      <button type="button" style={buttonStyle} onClick={onCancel}>Cancel</button>
    </div>,
    document.body,
  )
}
