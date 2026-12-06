import { AnalysisProvider } from '../../shared/analysis/environment'
import { previousCalendarDay } from '../../shared/charts/historyTools'
import '../../shared/analysis/kline/desktopAnalysis.css'
import DesktopAnalysisChart from './AnalysisChart'
import { usePatternsRuntime } from './tools/usePatternsRuntime'

/**
 * The History view of a trading tile on the Windows app (Phase 28 Sprint 12d), the same view the website shows (`TradingHistoryView`): Day and
 * Week candles of the underlying with scroll-back, indicators and the drawing tools of the Analysis chart. It is a separate chart laid over the
 * tile, not a candle size of the live chart: the live tile, its ticks, order lines and the order ticket keep running underneath, and nothing
 * here feeds them. Never live: it ends at the day before the session (so a replay never shows the rest of its own day), and "Back to live"
 * removes it. Loaded lazily, so with "History tools on trading charts" off none of this code runs.
 */
export default function TileHistoryView({ baseUrl, token, onUnauthorized, symbol, sessionDate, historicalDays, onBack }: {
  baseUrl: string; token: string; onUnauthorized: () => void; symbol: string; sessionDate: string; historicalDays: number; onBack: () => void
}) {
  const { environment } = usePatternsRuntime(baseUrl, token, onUnauthorized, true)
  const anchor = previousCalendarDay(sessionDate)
  return (
    <AnalysisProvider value={environment}>
      <div role="region" aria-label="History view" style={{ position: 'absolute', inset: 0, zIndex: 30, display: 'flex', flexDirection: 'column', background: '#0d1117' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '3px 8px', background: '#3a2a00', borderBottom: '1px solid #9e6a03', flexShrink: 0 }}>
          <span role="status" style={{ fontSize: 11, color: '#e3b341', fontWeight: 700 }}>History · {symbol} · up to {anchor} · not live</span>
          <span style={{ flex: 1 }} />
          <button type="button" onClick={onBack} aria-label="Back to live chart" style={{ background: '#1f6feb', border: 'none', color: '#fff', borderRadius: 4, cursor: 'pointer', fontSize: 11, fontWeight: 700, padding: '2px 10px' }}>Back to live</button>
        </div>
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <DesktopAnalysisChart symbol={symbol} date={anchor} historicalDays={historicalDays} title="History" historyView />
        </div>
      </div>
    </AnalysisProvider>
  )
}
