import { useEffect, useState } from 'react'
import { useAnalysisApi, useAnalysisEnvironment } from '../environment'
import { contractName, fmtHHMM, pnlText, type LabeledRoundTrip } from '../labeling/model'
import { themeName, tripThemeKey } from './model'
import type { ReviewDay, Theme } from './types'

/** What matched on a Review card: the day's themes (the automatic ones with the reason) and the matching trades with their own themes. */
export default function ReviewDayExtra({ day, themes }: { day: ReviewDay; themes: readonly Theme[] }) {
  const api = useAnalysisApi()
  const environment = useAnalysisEnvironment()
  const { review } = day
  const [trips, setTrips] = useState<LabeledRoundTrip[]>([])
  const [error, setError] = useState('')
  const sessionIds = [...new Set(day.symbols.flatMap(symbol => symbol.session_ids))]
  const wanted = new Set(review.trades.map(trade => tripThemeKey(trade.session_id, trade.round_trip_index)))
  const key = `${day.key}|${[...wanted].join(',')}`
  useEffect(() => {
    if (!wanted.size) { setTrips([]); return }
    let live = true
    Promise.all(sessionIds.filter(id => review.trades.some(trade => trade.session_id === id)).map(id => api.getRoundTrips(id).then(rows => rows.map(rt => ({ ...rt, session_id: id })))))
      .then(pages => { if (live) { setTrips(pages.flat().filter(rt => wanted.has(tripThemeKey(rt.session_id, rt.index)))); setError('') } })
      .catch(cause => { if (live) setError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { live = false }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  const own = new Map(review.trades.map(trade => [tripThemeKey(trade.session_id, trade.round_trip_index), trade.themes]))
  return (
    <section className="rv-extra" data-testid="review-extra" aria-label="Themes of this day">
      <div className="rv-row">
        <strong>{review.whole_day ? 'Whole day' : 'Day'}</strong>
        <span className="rv-head-chips">
          {review.day_themes.map(id => (
            <span key={id} className={`rv-chip${id.startsWith('sys:') ? ' rv-chip-system' : ''}`} title={review.details[id] || undefined}>{themeName(themes, id)}{review.auto.includes(id) && <em className="rv-auto">auto</em>}</span>
          ))}
          {review.day_themes.length === 0 && <span className="sm-muted">no day theme</span>}
        </span>
        {review.whole_day && <span className="sm-muted">every trade of the day matches</span>}
      </div>
      {review.trades.length > 0 && (
        <table className="rv-trips" aria-label="Trades with their own themes">
          <thead><tr><th>#</th><th>Entry</th><th>Contract</th><th>P&amp;L</th><th>Themes of the trade</th></tr></thead>
          <tbody>
            {(trips.length ? trips : review.trades.map(trade => ({ session_id: trade.session_id, index: trade.round_trip_index } as LabeledRoundTrip))).map(rt => (
              <tr key={tripThemeKey(rt.session_id, rt.index)} data-testid="review-trip">
                <td>{rt.index + 1}</td>
                <td>{rt.entry_trades?.[0] ? fmtHHMM(rt.entry_trades[0].timestamp) : ''}</td>
                <td>{rt.entry_trades ? contractName(rt) : ''}</td>
                <td>{rt.entry_trades ? pnlText(rt, environment.pnlDisplayMode) : ''}</td>
                <td><span className="rv-head-chips">{(own.get(tripThemeKey(rt.session_id, rt.index)) ?? []).map(id => <span key={id} className="rv-chip">{themeName(themes, id)}</span>)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {error && <p className="rv-error" role="alert">{error}</p>}
    </section>
  )
}
