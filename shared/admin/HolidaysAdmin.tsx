import { useEffect, useRef, useState } from 'react'
import { addProblem, builtInCoversYear, formatHolidayDate, holidaysOfYear, todayString, weekdayName, type HolidayApi, type HolidayList } from './holidayModel'

/**
 * The admin Holidays screen: the market holidays of a year (the built-in NSE list plus the days an admin added), with a form to add
 * a closure. An added day can have its note changed or be removed; the built-in list is code and is only shown. A change applies at
 * once, with no restart: backtests, Browse, Deep Dive and the trading-day checks all read the same list.
 * The host passes `api` (website and webapp: `/api/admin/holidays`; Windows app: the settings route `admin/holidays`).
 */
const box = { border: '1px solid #30363d', borderRadius: 6, padding: 12 } as const
const input = { background: '#0d1117', border: '1px solid #30363d', borderRadius: 6, color: '#e6edf3', padding: '5px 8px', fontSize: 12 } as const
const button = { background: '#21262d', border: '1px solid #30363d', borderRadius: 6, color: '#e6edf3', padding: '5px 12px', fontSize: 12, cursor: 'pointer' } as const

function NoteEditor({ note, disabled, onSave }: { note: string; disabled: boolean; onSave: (note: string) => void }) {
  const [draft, setDraft] = useState(note)
  useEffect(() => setDraft(note), [note])
  return <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
    <input aria-label="Holiday note" value={draft} maxLength={100} disabled={disabled} onChange={event => setDraft(event.target.value)} style={{ ...input, width: '100%', minWidth: 120, maxWidth: 260, boxSizing: 'border-box' }}
      onKeyDown={event => { if (event.key === 'Enter' && draft.trim() !== note) onSave(draft) }} />
    {draft.trim() !== note && <button type="button" style={button} disabled={disabled} onClick={() => onSave(draft)}>Save note</button>}
  </span>
}

export default function HolidaysAdmin({ api, today = todayString() }: { api: HolidayApi; today?: string }) {
  const apiRef = useRef(api)
  apiRef.current = api
  const [list, setList] = useState<HolidayList | null>(null)
  const [year, setYear] = useState(() => Number(today.slice(0, 4)))
  const [date, setDate] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(true)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)

  const run = async (work: () => Promise<HolidayList>, done: string) => {
    setBusy(true); setMessage(null)
    try { setList(await work()); setMessage({ text: done, error: false }) }
    catch (error) { setMessage({ text: error instanceof Error ? error.message : String(error), error: true }) }
    finally { setBusy(false) }
  }
  useEffect(() => {
    let live = true
    apiRef.current.list().then(value => { if (live) setList(value) })
      .catch(error => { if (live) setMessage({ text: error instanceof Error ? error.message : String(error), error: true }) })
      .finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [])

  const rows = holidaysOfYear(list, year)
  const problem = date ? addProblem(date, list) : ''
  const existingAdded = list?.added.some(entry => entry.date === date) ?? false
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="holidays-admin">
    <section style={box}>
      <div style={{ fontSize: 12, color: '#f0883e', fontWeight: 600, marginBottom: 8 }}>ADD A MARKET HOLIDAY</div>
      <p style={{ margin: '0 0 8px', fontSize: 12, color: '#8b949e' }}>
        Use this when the exchange announces a closure that is not in the built-in NSE list. It applies at once: charts, Browse, Deep Dive and every trading-day check treat the day as closed. Sessions already saved for that day are not changed.
      </p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <label style={{ fontSize: 12 }}>Date <input type="date" aria-label="Holiday date" value={date} onChange={event => setDate(event.target.value)} style={input} /></label>
        <label style={{ fontSize: 12 }}>Reason <input aria-label="Reason" value={note} maxLength={100} placeholder="optional, for example Special closure" onChange={event => setNote(event.target.value)} style={{ ...input, width: 260 }} /></label>
        <button type="button" style={button} disabled={busy || !date || Boolean(problem)}
          onClick={() => void run(() => apiRef.current.add(date, note), existingAdded ? 'Note updated.' : 'Holiday added.').then(() => { setDate(''); setNote(''); if (date) setYear(Number(date.slice(0, 4))) })}>
          {existingAdded ? 'Update note' : 'Add holiday'}
        </button>
      </div>
      {date && <small style={{ display: 'block', marginTop: 6, color: problem ? '#d29922' : '#8b949e' }}>{problem || `${weekdayName(date)}, ${formatHolidayDate(date)}${existingAdded ? ' is already added: this changes its note.' : ''}`}</small>}
    </section>

    <section style={box}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <button type="button" style={button} aria-label="Previous year" onClick={() => setYear(value => value - 1)}>‹</button>
        <strong aria-live="polite" style={{ minWidth: 150, textAlign: 'center' }}>Holidays in {year}</strong>
        <button type="button" style={button} aria-label="Next year" onClick={() => setYear(value => value + 1)}>›</button>
        {year !== Number(today.slice(0, 4)) && <button type="button" style={button} onClick={() => setYear(Number(today.slice(0, 4)))}>This year</button>}
        <span style={{ flex: 1 }} />
        <small style={{ color: '#8b949e' }}>{rows.length} {rows.length === 1 ? 'day' : 'days'}</small>
      </div>
      {list && !builtInCoversYear(list, year) && <p role="status" style={{ fontSize: 12, color: '#d29922', margin: '0 0 8px' }}>
        The built-in NSE list has no dates for {year}. Add each closure here until the list is updated in the code.
      </p>}
      {busy && !list && <p role="status" style={{ fontSize: 12, color: '#8b949e' }}>Loading holidays…</p>}
      {list && rows.length === 0 && <p style={{ fontSize: 12, color: '#8b949e' }}>No holidays in {year}.</p>}
      {rows.length > 0 && <div style={{ overflowX: 'auto' }}><table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12, color: '#e6edf3' }}>
        <thead><tr style={{ textAlign: 'left', color: '#8b949e' }}><th style={{ padding: '4px 6px' }}>Date</th><th>Source</th><th>Reason</th><th /></tr></thead>
        <tbody>{rows.map(row => <tr key={row.date} style={{ borderTop: '1px solid #21262d', opacity: row.date < today ? 0.65 : 1 }}>
          <td style={{ padding: '5px 6px', whiteSpace: 'nowrap' }}>{formatHolidayDate(row.date)} <span style={{ color: '#8b949e' }}>{weekdayName(row.date).slice(0, 3)}</span></td>
          <td><span title={row.source === 'nse' ? 'In the built-in NSE list (part of the code): shown, not editable' : 'Added by an admin'}
            style={{ border: `1px solid ${row.source === 'nse' ? '#8b949e' : '#58a6ff'}`, color: row.source === 'nse' ? '#8b949e' : '#58a6ff', borderRadius: 10, padding: '0 7px', fontSize: 10, fontWeight: 700 }}>
            {row.source === 'nse' ? 'NSE list' : 'Added'}</span></td>
          <td>{row.source === 'added'
            ? <NoteEditor note={row.note} disabled={busy} onSave={text => void run(() => apiRef.current.add(row.date, text), 'Note updated.')} />
            : <span style={{ color: '#8b949e' }}>{row.note || '—'}</span>}</td>
          <td style={{ textAlign: 'right' }}>{row.source === 'added' && <button type="button" style={{ ...button, color: '#f85149' }} disabled={busy}
            aria-label={`Remove holiday ${row.date}`} onClick={() => { if (window.confirm(`Remove the holiday on ${formatHolidayDate(row.date)}? It becomes a trading day again.`)) void run(() => apiRef.current.remove(row.date), 'Holiday removed.') }}>Remove</button>}</td>
        </tr>)}</tbody>
      </table></div>}
    </section>
    {message && <p role={message.error ? 'alert' : 'status'} style={{ margin: 0, fontSize: 12, color: message.error ? '#f85149' : '#3fb950' }}>{message.text}</p>}
  </div>
}
