import { useEffect, useMemo, useState } from 'react'
import { useAnalysisApi, useAnalysisEnvironment } from '../environment'
import { contractName, fmtHHMM, orderRoundTrips, pnlText, type LabeledRoundTrip } from '../labeling/model'
import ThemePicker from './ThemePicker'
import { tripRef, tripThemeKey } from './model'
import { useCardThemes } from './useCardThemes'
import type { CardRef } from './types'
import './review.css'

interface Props { card: CardRef; sessionIds: string[]; onChanged?: () => void }

/**
 * The themes of a day card, on its Trades tab: the whole day (suggested system themes can be removed, and any theme added), and the
 * round trips, each with its own themes; tick several trips and add one theme to all of them. A trade's own themes are listed here,
 * the day's apply to every trade of the day when you look in Review.
 */
export default function DayThemes({ card, sessionIds, onChanged }: Props) {
  const environment = useAnalysisEnvironment()
  const api = useAnalysisApi()
  const themes = useCardThemes(card, onChanged)
  const [open, setOpen] = useState(false)
  const [trips, setTrips] = useState<LabeledRoundTrip[]>([])
  const [loadError, setLoadError] = useState('')
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const sessionKey = sessionIds.join('|')

  useEffect(() => {
    if (!open) return
    let live = true
    Promise.all(sessionIds.map(id => api.getRoundTrips(id))).then(pages => {
      if (live) { setTrips(orderRoundTrips(pages.flatMap((rows, i) => rows.map(rt => ({ ...rt, session_id: sessionIds[i] }))), sessionIds)); setLoadError('') }
    }).catch(cause => { if (live) setLoadError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { live = false }
  }, [open, sessionKey]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setTicked(new Set()) }, [sessionKey])

  const chosen = useMemo(() => trips.filter(rt => ticked.has(tripThemeKey(rt.session_id, rt.index))).map(rt => tripRef(rt.session_id, rt.index)), [trips, ticked])
  // A host or server without the Review routes (an older backend) shows nothing at all: the cards work as before.
  if (!environment.review || !themes.ready) return null
  const toggle = (key: string) => setTicked(current => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next })
  const allKeys = trips.map(rt => tripThemeKey(rt.session_id, rt.index))

  return (
    <section className="rv-panel" data-testid="day-themes" aria-label="Themes">
      <div className="rv-row">
        <strong>Day</strong>
        <ThemePicker label="Day themes" themes={themes.themes} selected={themes.card.day} auto={themes.card.auto} details={themes.card.details} system disabled={themes.busy}
          onAdd={text => themes.addToDay(text)} onRemove={id => themes.removeFromDay(id)} />
      </div>
      <div className="rv-row">
        <button type="button" className="rv-add-btn" aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? '▾' : '▸'} Trades ({Object.keys(themes.card.trades).length} with themes)</button>
        {themes.error && <span className="rv-error" role="alert">{themes.error}</span>}
      </div>
      {open && (
        <>
          {loadError && <p className="rv-error" role="alert">{loadError}</p>}
          {chosen.length > 0 && (
            <div className="rv-row" data-testid="trip-bulk">
              <strong>{chosen.length} ticked</strong>
              <ThemePicker label="Themes for the ticked trades" themes={themes.themes} selected={[]} disabled={themes.busy} placeholder="Add to ticked"
                onAdd={async text => { await themes.addToTrips(chosen, text) }} onRemove={() => undefined} />
            </div>
          )}
          <table className="rv-trips">
            <thead><tr>
              <th><input type="checkbox" aria-label="Tick every trade" checked={allKeys.length > 0 && allKeys.every(key => ticked.has(key))} onChange={event => setTicked(event.target.checked ? new Set(allKeys) : new Set())} /></th>
              <th>#</th><th>Entry</th><th>Contract</th><th>P&amp;L</th><th>Themes</th>
            </tr></thead>
            <tbody>
              {trips.map(rt => {
                const key = tripThemeKey(rt.session_id, rt.index)
                const own = themes.card.trades[key] ?? []
                return (
                  <tr key={key} data-testid="trip-row">
                    <td><input type="checkbox" aria-label={`Tick trade ${rt.index + 1}`} checked={ticked.has(key)} onChange={() => toggle(key)} /></td>
                    <td>{rt.index + 1}</td>
                    <td>{rt.entry_trades[0] ? fmtHHMM(rt.entry_trades[0].timestamp) : ''}</td>
                    <td>{contractName(rt)}</td>
                    <td>{pnlText(rt, environment.pnlDisplayMode)}</td>
                    <td><ThemePicker label={`Themes of trade ${rt.index + 1}`} themes={themes.themes} selected={own} disabled={themes.busy}
                      onAdd={text => themes.addToTrips([tripRef(rt.session_id, rt.index)], text)} onRemove={id => themes.removeFromTrips([tripRef(rt.session_id, rt.index)], id)} /></td>
                  </tr>
                )
              })}
              {trips.length === 0 && !loadError && <tr><td colSpan={6}>No trades yet.</td></tr>}
            </tbody>
          </table>
        </>
      )}
    </section>
  )
}
