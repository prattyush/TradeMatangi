import { useAnalysisEnvironment } from '../../../shared/analysis/environment'
import { withWebsiteAnalysis } from '../services/analysisEnvironment'
import { previousCalendarDay } from '../../../shared/charts/historyTools'

/**
 * The trading charts' History view (Phase 28 Sprint 12b): Day and Week candles of the underlying, with scroll-back, indicators and the
 * drawing tools of the Analysis chart (the previous week's high and low can be drawn here and show on the live chart: drawings belong to the
 * instrument, not to the candle size). It is a separate chart laid over the pane, not a candle size of the live chart: the live chart, its ticks,
 * order lines and the order ticket keep running underneath, and nothing here feeds them. Never live: it ends at the day before the session
 * (so a replay never shows the rest of its own day), and "Back to live" removes it.
 */
function HistoryChart({ symbol, sessionDate, historicalDays, onBack }: { symbol: string; sessionDate: string; historicalDays: number; onBack: () => void }) {
  const Chart = useAnalysisEnvironment().charts?.AnalysisChart
  const anchor = previousCalendarDay(sessionDate)
  return (
    <div role="region" aria-label="History view" style={{ position: 'absolute', inset: 0, zIndex: 30, display: 'flex', flexDirection: 'column', background: '#0d1117' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '3px 8px', background: '#3a2a00', borderBottom: '1px solid #9e6a03', flexShrink: 0 }}>
        <span role="status" style={{ fontSize: 11, color: '#e3b341', fontWeight: 700 }}>History · {symbol} · up to {anchor} · not live</span>
        <span style={{ flex: 1 }} />
        <button type="button" onClick={onBack} aria-label="Back to live chart" style={{ background: '#1f6feb', border: 'none', color: '#fff', borderRadius: 4, cursor: 'pointer', fontSize: 11, fontWeight: 700, padding: '2px 10px' }}>Back to live</button>
      </div>
      <div style={{ flex: 1, minHeight: 0 }}>
        {Chart ? <Chart symbol={symbol} date={anchor} trades={[]} historicalDays={historicalDays} fill title="History" historyView /> : null}
      </div>
    </div>
  )
}

const TradingHistoryView = withWebsiteAnalysis(HistoryChart)
export default TradingHistoryView
