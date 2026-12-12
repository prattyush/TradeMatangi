import { AppWindowControls } from '../AppWindowControls'
import DayJourneyChart from './DayJourneyChart'
import { sessionJourney } from './dayJourney'
import SwingHistory from '../SwingHistory'
import type {SwingChartProps} from '../SwingWorkspace'
import type {ComponentType} from 'react'
import type { AnalysisChartProps, OptionsChartProps, AnalysisChartPanelProps } from './chartProps'
import StoredOrders from './StoredOrders'
import SessionVideos from './SessionVideos'
import { useAnalysisError } from './environment'
import { useAnalysisApi, useAnalysisEnvironment } from './environment'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { SessionSummary, SessionDetail, AnalysisTrade, EventSnapshot } from './api'
import EventSnapshotViewer from './EventSnapshotViewer'
import TradeLabeling from './TradeLabeling'
import DayThemes from './review/DayThemes'
import { useReviewIndex } from './review/useReviewIndex'
import { CardMaximizeContext } from './labeling/useRoundTripView'
import DayNotes from './notes/DayNotes'
import DayScoreBadge from './dayScore/DayScoreBadge'
import { useDayScore } from './dayScore/useDayScore'
import { scoreKey, scoreModeOf } from './dayScore/model'
import type { ScoreRow } from './dayScore/types'
import './maximize.css'
import TradeWalkthrough from './walkthrough/TradeWalkthrough'
import TradeWhatIf from './whatif/TradeWhatIf'
import StatsModal from './StatsModal'
import SummaryModal from './summary/SummaryModal'
import ReviewModal from './review/ReviewModal'
import LabelProgressBadge from './labeling/LabelProgressBadge'
import PatternVsTradeComparison from './PatternVsTradeComparison'
import AnalysisPracticeReview from '../practice/ui/AnalysisPracticeReview'
import { patternName } from './patternName'

interface Props {
  onClose: () => void
  historicalDays?: number
  initialPortfolioId?:string
}

const SYMBOLS = ['NIFTY', 'BSESEN', 'TATPOW', 'TATMOT', 'RELIND']
const INSTRUMENT_TYPES = [
  { value: '', label: 'All' },
  { value: 'equity', label: 'Equity' },
  { value: 'options', label: 'Options' },
]



// ── Session grouping ──────────────────────────────────────────────────────────

export interface SessionGroup {
  key: string
  date: string
  symbol: string
  instrument_type: string
  session_type: string
  trading_style?:string
  portfolio_id?:string
  /** A Strategy Practice run (its strategy); practice runs are grouped apart from ordinary replays of the same day. */
  practice?: { category: string; strategy: string } | null
  sessions: SessionSummary[]
  totalPnl: number
  totalTrades: number
  /** Closed round trips with a positive net P&L; `undefined` when a session came from an older backend. */
  winningTrades?: number
  totalCommission: number
  sessionCapital: number
}

export function groupSessions(sessions: SessionSummary[]): SessionGroup[] {
  const map = new Map<string, SessionGroup>()
  for (const s of sessions) {
    // A practice run is listed even with no trade: staying out of a no-setup day is a result, and the review is on its card.
    if (s.trade_count === 0 && s.session_type !== 'real' && !s.practice) continue
    const key = `${s.user_id}|${s.date}|${s.symbol}|${s.instrument_type}|${s.session_type ?? ''}|${s.trading_style??'intraday'}|${s.portfolio_id??''}|${s.practice ? `practice:${s.practice.category}/${s.practice.strategy}` : ''}`
    if (!map.has(key)) {
      map.set(key, {
        key,
        date: s.date,
        symbol: s.symbol,
        instrument_type: s.instrument_type,
        session_type: s.session_type ?? '',
        trading_style:s.trading_style,portfolio_id:s.portfolio_id,
        practice: s.practice ?? null,
        sessions: [],
        totalPnl: 0,
        totalTrades: 0,
        winningTrades: 0,
        totalCommission: 0,
        sessionCapital: s.session_capital,
      })
    }
    const g = map.get(key)!
    g.sessions.push(s)
    g.totalPnl += s.net_pnl
    g.totalTrades += s.round_trip_count ?? s.trade_count
    g.winningTrades = g.winningTrades === undefined || s.winning_round_trip_count === undefined ? undefined : g.winningTrades + s.winning_round_trip_count
    g.totalCommission += s.total_commission
  }
  return Array.from(map.values()).sort((a, b) => {
    if (b.date !== a.date) return b.date.localeCompare(a.date)
    return a.symbol.localeCompare(b.symbol)
  })
}

export function AnalysisChartPanel(props: AnalysisChartPanelProps) {
  const environment = useAnalysisEnvironment()
  const Override = environment.charts?.AnalysisChartPanel
  if (!Override) throw new Error('Analysis chart renderer AnalysisChartPanel is not configured')
  return <Override {...props} />
}

// ── Trade table ───────────────────────────────────────────────────────────────

function TradeTable({ trades }: { trades: AnalysisTrade[] }) {
  const { onSelectExecution } = useAnalysisEnvironment()
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
        <thead>
          <tr style={{ color: '#484f58', borderBottom: '1px solid #21262d' }}>
            <th style={{ textAlign: 'left', padding: '4px 8px' }}>Time</th>
            <th style={{ textAlign: 'left', padding: '4px 8px' }}>Side</th>
            <th style={{ textAlign: 'right', padding: '4px 8px' }}>Qty</th>
            <th style={{ textAlign: 'right', padding: '4px 8px' }}>Price</th>
            <th style={{ textAlign: 'left', padding: '4px 8px' }}>Right</th>
            <th style={{ textAlign: 'right', padding: '4px 8px' }}>Strike</th>
            <th style={{ textAlign: 'right', padding: '4px 8px' }}>Commission</th>
            <th style={{ textAlign: 'right', padding: '4px 8px' }}>Value</th>
          </tr>
        </thead>
        <tbody>
          {trades.map(t => {
            const time = new Date(t.timestamp * 1000).toLocaleTimeString('en-IN', {
              timeZone: 'UTC', hour: '2-digit', minute: '2-digit', second: '2-digit',
            })
            const value = t.price * t.quantity
            return (
              <tr key={`${t.session_id}:${t.trade_id}`} tabIndex={onSelectExecution ? 0 : undefined} role={onSelectExecution ? 'button' : undefined} aria-label={onSelectExecution ? `Inspect ${t.side} execution at ${time}` : undefined} onClick={() => onSelectExecution?.(t)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectExecution?.(t) } }} style={{ cursor: onSelectExecution ? 'pointer' : undefined, borderBottom: '1px solid #1a1f27' }}>
                <td style={{ padding: '5px 8px', color: '#8b949e', fontVariantNumeric: 'tabular-nums' }}>{time}</td>
                <td style={{ padding: '5px 8px', fontWeight: 600, color: t.side === 'BUY' ? '#26a641' : '#f85149' }}>{t.side}</td>
                <td style={{ padding: '5px 8px', textAlign: 'right', color: '#e6edf3' }}>{t.quantity}</td>
                <td style={{ padding: '5px 8px', textAlign: 'right', color: '#e6edf3', fontVariantNumeric: 'tabular-nums' }}>{t.price.toFixed(2)}</td>
                <td style={{ padding: '5px 8px', color: '#8b949e' }}>{t.right ?? '—'}</td>
                <td style={{ padding: '5px 8px', textAlign: 'right', color: '#8b949e' }}>{t.strike ?? '—'}</td>
                <td style={{ padding: '5px 8px', textAlign: 'right', color: '#484f58', fontVariantNumeric: 'tabular-nums' }}>₹{t.commission.toFixed(2)}</td>
                <td style={{ padding: '5px 8px', textAlign: 'right', color: '#e6edf3', fontVariantNumeric: 'tabular-nums' }}>₹{value.toFixed(0)}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

// ── Group card ────────────────────────────────────────────────────────────────

export function GroupCard({ group, historicalDays = 2, initiallyExpanded = false,onSwingDraftStateChange, storedScore, themeNames, onThemesChanged }: {onSwingDraftStateChange?:(state:{dirty:boolean;saving:boolean})=>void; group: SessionGroup; historicalDays?: number; initiallyExpanded?: boolean; /** The stored score of this date from the list (no computing), shown until the card reads the full one. */ storedScore?: ScoreRow; /** The names of this card's day themes (Phase 28 Review), shown under the date. */ themeNames?: string[]; /** Called after a theme of this card changed, so the list's chips are read again. */ onThemesChanged?: () => void }) {
  const api = useAnalysisApi()
  const environment = useAnalysisEnvironment()

  const swingDraft=useRef({dirty:false,saving:false});
  const [expanded, setExpanded] = useState(false)
  const [details, setDetails] = useState<Map<string, SessionDetail>>(new Map())
  const [loading, setLoading] = useState(false)
  const [viewingSnapshots, setViewingSnapshots] = useState<{ session: SessionSummary; snapshots: EventSnapshot[]; sessionIds: string[] } | null>(null)
  const [snapshotLoading, setSnapshotLoading] = useState(false)
  const [activeTab, setActiveTab] = useState<'trades' | 'labels' | 'walkthrough' | 'whatif' | 'notes'>('trades')
  const [detailError, setDetailError] = useState('')
  const [hasPattern, setHasPattern] = useState(false)
  const [showComparison, setShowComparison] = useState(false)
  const [showPracticeReview, setShowPracticeReview] = useState(false)
  // One Maximize for the whole day card (all four tabs): the card's detail fills the window; Esc or Restore returns to the day list.
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    if (!maximized) return
    const handler = (event: KeyboardEvent) => { if (event.key === 'Escape') setMaximized(false) }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [maximized])

  const handleExpand = async () => {
    if (expanded && group.trading_style==='swing') {
      if(swingDraft.current.saving || (swingDraft.current.dirty && !window.confirm('Discard unsaved trade labels?')))return;
    } else if (expanded && environment.confirmDiscard?.() === false) return
    if (!expanded && details.size === 0) {
      setLoading(true)
      try {
        const fetched = await Promise.all(
          group.sessions.map(s => api.getSessionDetail(s.session_id))
        )
        const m = new Map<string, SessionDetail>()
        fetched.forEach(d => m.set(d.session_id, d))
        setDetails(m)
        api.patternGetChartByDate(group.symbol, group.date, group.instrument_type).then(c => setHasPattern(!!c)).catch(() => {})
      } catch (error) { setDetailError(String(error)) } finally {
        setLoading(false)
      }
    }
    if (expanded) setMaximized(false)
    setExpanded(!expanded)
  }

  useEffect(() => { if (initiallyExpanded) void handleExpand() }, [])
  useEffect(() => {
    if (!expanded || group.session_type !== 'real') return
    let cancelled = false
    void Promise.all(group.sessions.map(session => api.getSessionDetail(session.session_id))).then(rows => {
      if (!cancelled) setDetails(new Map(rows.map(row => [row.session_id, row])))
    }).catch(cause => { if (!cancelled) setDetailError(String(cause)) })
    return () => { cancelled = true }
  }, [group.totalCommission])

  const allTrades = group.sessions.flatMap(s => details.get(s.session_id)?.trades ?? [])
  // The day's score: read when the card is open and again when the tab changes (a label saved in Label Trades is in it by then). Intraday days only.
  const dayScore = useDayScore(group.date, scoreModeOf(group.session_type), expanded && group.trading_style !== 'swing' && !group.sessions.some(s => s.shared), `${activeTab}:${environment.dataRevision ?? 0}`, group.symbol)
  // Stable inputs for Trade Walkthrough (it recomputes its story when these change).
  const dayCycles = useMemo(() => [...details.values()].flatMap(d => d.cycles ?? []), [details])
  const sessionTypes = useMemo(() => new Map(group.sessions.map(s => [s.session_id, s.session_type])), [group.sessions])
  const sessionCapitals = useMemo(() => new Map(group.sessions.map(s => [s.session_id, s.session_capital])), [group.sessions])
  const multiSession = group.sessions.length > 1
  // Review themes (Phase 28): intraday cards of the user's own sessions, where the host provides the source.
  const reviewMode = scoreModeOf(group.session_type)
  const reviewCard = environment.review && reviewMode && group.trading_style !== 'swing' && !group.sessions.some(s => s.shared) ? { date: group.date, mode: reviewMode, symbol: group.symbol } : null

  const pnlColor = group.totalPnl > 0 ? '#26a641' : group.totalPnl < 0 ? '#f85149' : '#8b949e'
  const pnlSign = group.totalPnl >= 0 ? '+' : ''
  const pnlPct = group.sessionCapital > 0 ? (group.totalPnl / group.sessionCapital) * 100 : 0
  const typeLabel = group.instrument_type === 'options' ? 'Options' : 'Equity'
  const sessionTypeLabel = group.session_type === 'paper' ? 'Paper' : group.session_type === 'real' ? 'Real' : group.session_type === 'stepwise' ? 'Stepwise' : 'Sim'
  // The run to review: a group is one practice strategy on one day, so its newest session.
  const practiceSession = group.practice ? [...group.sessions].sort((a, b) => b.session_id.localeCompare(a.session_id))[0] : null

  return (
    <div className={environment.desktop && group.trading_style !== 'swing' && expanded && activeTab === 'trades' ? 'desktop-day-trades-card' : undefined} style={{
      background: '#161b22', border: '1px solid #21262d', borderRadius: 8,
      // `clip`, not `hidden`: still rounds the corners but does not become a scroll container, so the Label Trades phone bar can stay sticky.
      overflow: 'clip', marginBottom: 10,
    }}>
      {/* Summary row */}
      <div
        onClick={handleExpand}
        style={{
          display: 'flex', alignItems: 'center', gap: 16,
          padding: '12px 16px', cursor: 'pointer', userSelect: 'none',
        }}
      >
        <div style={{ minWidth: 90 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: '#e6edf3' }}>{group.date}</div>
          {(group.session_type === 'sim' || group.session_type === 'stepwise') && group.sessions[0]?.created_date && <div data-testid="run-on-date" title="The day this session was run" style={{ fontSize: 10, color: '#484f58' }}>Run {group.sessions[0].created_date}</div>}
          <div style={{ fontSize: 11, color: '#484f58', marginTop: 2 }}>
            {sessionTypeLabel}{group.practice && <span data-testid="practice-badge" title="A practice run: kept out of the Performance totals" style={{ marginLeft: 6, padding: '0 6px', borderRadius: 8, background: '#0d2238', border: '1px solid #1f6feb', color: '#79c0ff', fontSize: 10, fontWeight: 600 }}>Practice: {patternName(group.practice.category, group.practice.strategy)}</span>}{group.trading_style==='swing'?' · Swing':''}{group.sessions[0]?.shared ? ` · Shared by ${group.sessions[0].owner_email ?? group.sessions[0].user_id}` : ''}{multiSession ? ` · ${group.sessions.length} sessions` : ''}
          </div>
          {group.trading_style !== 'swing' && <LabelProgressBadge sessionIds={group.sessions.map(s => s.session_id)} />}
          {group.trading_style !== 'swing' && !group.sessions.some(s => s.shared) && scoreModeOf(group.session_type) && <DayScoreBadge score={dayScore.score?.status === 'scored' ? dayScore.score : dayScore.score ? null : storedScore} />}
          {themeNames && themeNames.length > 0 && <div className="rv-head-chips" data-testid="card-themes">{themeNames.map(name => <span key={name} className="rv-chip">{name}</span>)}</div>}
        </div>

        <div style={{ minWidth: 80 }}>
          <div style={{ fontSize: 12, color: '#8b949e' }}>{group.symbol}</div>
          <div style={{ fontSize: 11, color: '#484f58' }}>{typeLabel}</div>
        </div>

        <div style={{ minWidth: 90 }}>
          <div style={{ fontSize: 12, color: '#8b949e' }}>Capital</div>
          <div style={{ fontSize: 13, color: '#e6edf3', fontVariantNumeric: 'tabular-nums' }}>
            ₹{group.sessionCapital.toLocaleString('en-IN', { maximumFractionDigits: 0 })}
          </div>
        </div>

        <div style={{ minWidth: 110 }}>
          <div style={{ fontSize: 12, color: '#8b949e' }}>Net P&L</div>
          <div style={{ fontSize: 14, fontWeight: 700, color: pnlColor, fontVariantNumeric: 'tabular-nums' }}>
            {pnlSign}₹{Math.abs(group.totalPnl).toFixed(2)}
          </div>
        </div>

        <div style={{ minWidth: 70 }}>
          <div style={{ fontSize: 12, color: '#8b949e' }}>P&L %</div>
          <div style={{ fontSize: 13, color: pnlColor, fontVariantNumeric: 'tabular-nums' }}>
            {pnlSign}{pnlPct.toFixed(2)}%
          </div>
        </div>

        <div style={{ minWidth: 60 }}>
          <div style={{ fontSize: 12, color: '#8b949e' }}>Trades</div>
          <div style={{ fontSize: 13, color: '#e6edf3' }}>{group.totalTrades}</div>
        </div>

        <div style={{ minWidth: 60 }} title="Closed round trips with a positive net P&L, as a share of all closed round trips">
          <div style={{ fontSize: 12, color: '#8b949e' }}>Win %</div>
          <div style={{ fontSize: 13, color: '#e6edf3', fontVariantNumeric: 'tabular-nums' }}>
            {group.winningTrades !== undefined && group.totalTrades > 0 ? `${Math.round((group.winningTrades / group.totalTrades) * 100)}%` : '—'}
          </div>
        </div>

        <div style={{ minWidth: 80 }}>
          <div style={{ fontSize: 12, color: '#8b949e' }}>Commission</div>
          <div style={{ fontSize: 12, color: '#484f58', fontVariantNumeric: 'tabular-nums' }}>
            ₹{group.totalCommission.toFixed(2)}
          </div>
        </div>

        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8 }}>
          {/* Snapshots button — queries all sessions in the group */}
          <button
            onClick={async (e) => {
              e.stopPropagation()
              setSnapshotLoading(true)
              try {
                // Aggregate snapshots from all sessions in this group
                const allSnapshots: EventSnapshot[] = []
                const sessionIds = [...new Set(group.sessions.flatMap(s => s.snapshot_session_ids?.length ? s.snapshot_session_ids : [s.session_id]))]
                const firstSession = group.sessions[0]
                for (const id of sessionIds) {
                  const snaps = await api.getSnapshots(id)
                  allSnapshots.push(...snaps)
                }
                if (firstSession) {
                  setViewingSnapshots({ session: firstSession, snapshots: allSnapshots, sessionIds })
                }
              } catch (error) { setDetailError(String(error)) }
              finally { setSnapshotLoading(false) }
            }}
            title="View event snapshots"
            style={{
              background: '#21262d', border: '1px solid #30363d',
              color: '#d29922', borderRadius: 6, padding: '3px 10px',
              fontSize: 11, cursor: 'pointer', fontWeight: 600,
            }}
          >
            {snapshotLoading ? '...' : '📸 Snapshots'}
          </button>
          {(hasPattern || environment.desktop) && (
            <button
              onClick={(e) => { e.stopPropagation(); setShowComparison(true) }}
              title="Compare trades vs pattern annotations"
              style={{
                background: '#21262d', border: '1px solid #30363d',
                color: '#58a6ff', borderRadius: 6, padding: '3px 10px',
                fontSize: 11, cursor: 'pointer', fontWeight: 600,
              }}
            >
              📊 Compare
            </button>
          )}
          {practiceSession && environment.practice && (
            <button
              onClick={(e) => { e.stopPropagation(); setShowPracticeReview(true) }}
              title="Your trades against the days you recorded for this strategy"
              style={{
                background: '#0d2238', border: '1px solid #1f6feb',
                color: '#79c0ff', borderRadius: 6, padding: '3px 10px',
                fontSize: 11, cursor: 'pointer', fontWeight: 600,
              }}
            >
              🎯 Practice review
            </button>
          )}
          <span style={{ fontSize: 16, color: '#484f58' }}>
            {loading ? '⟳' : expanded ? '▲' : '▼'}
          </span>
        </div>
      </div>

      {/* Event snapshot viewer modal */}
      {viewingSnapshots && (
        <EventSnapshotViewer
          readOnly={group.sessions.some(s => s.shared)}
          session={viewingSnapshots.session}
          snapshots={viewingSnapshots.snapshots}
          onClose={() => setViewingSnapshots(null)}
          onDeleteAll={async () => {
            for (const sid of viewingSnapshots.sessionIds) {
              await api.deleteSnapshots(sid)
            }
            setViewingSnapshots(null)
          }}
        />
      )}

      {/* Strategy Practice review */}
      {showPracticeReview && practiceSession && environment.practice && (
        <div role="dialog" aria-label="Practice review" style={{ position: 'fixed', inset: 0, zIndex: 100, background: '#0d1117', overflow: 'auto', padding: 12 }}>
          <AnalysisPracticeReview host={environment.practice} sessionId={practiceSession.session_id} onBack={() => setShowPracticeReview(false)} />
        </div>
      )}

      {/* Pattern vs Trade comparison modal */}
      {showComparison && (
        <PatternVsTradeComparison
          symbol={group.symbol}
          date={group.date}
          instrumentType={group.instrument_type}
          sessionIds={group.sessions.map(s => s.session_id)}
          allTrades={allTrades}
          historicalDays={historicalDays}
          onClose={() => setShowComparison(false)}
        />
      )}

      {detailError && <div role="alert">{detailError}<button onClick={() => { setDetailError(''); setExpanded(false); void handleExpand() }}>Retry</button></div>}
      {/* Expanded detail */}
      {expanded&&group.trading_style==='swing'&&group.portfolio_id&&!group.sessions[0]?.shared&&environment.swingRequest&&environment.charts?.SwingChart?(environment.active===false?null:<SwingHistory onDraftStateChange={state=>{swingDraft.current=state;onSwingDraftStateChange?.(state);environment.onDirtyChange?.(state.dirty);environment.onLabelSavingChange?.(state.saving)}} request={environment.swingRequest} portfolioId={group.portfolio_id} sessionId={group.sessions[0]?.session_id} Renderer={environment.charts.SwingChart as ComponentType<SwingChartProps>} onClose={()=>setExpanded(false)}/>):expanded && details.size > 0 && (
        <CardMaximizeContext.Provider value={maximized}>
        <div data-testid="analysis-card-detail" className={[environment.desktop && group.trading_style !== 'swing' && activeTab === 'trades' ? 'desktop-day-trades-content' : '', maximized ? `analysis-card-max${environment.desktop ? ' analysis-card-max-desktop' : ''}` : ''].filter(Boolean).join(' ') || undefined} style={maximized ? undefined : { padding: '0 16px 16px', borderTop: '1px solid #21262d' }}>
          {/* Tab bar */}
          <div style={{ display: 'flex', gap: 0, marginTop: 12, marginBottom: 12, alignItems: 'center' }}>
            <button
              onClick={() => { if (environment.confirmDiscard?.() !== false) setActiveTab('trades') }}
              style={{
                padding: '6px 16px', border: 'none',
                borderBottom: activeTab === 'trades' ? '2px solid #58a6ff' : '2px solid transparent',
                background: activeTab === 'trades' ? '#1c2333' : 'transparent',
                color: activeTab === 'trades' ? '#58a6ff' : '#8b949e',
                cursor: 'pointer', fontSize: 13,
                fontWeight: activeTab === 'trades' ? 600 : 400,
                borderRadius: '4px 4px 0 0',
              }}
            >Trades</button>
            <button
              onClick={() => { if (activeTab === 'whatif' && environment.confirmDiscard?.() === false) return; setActiveTab('labels') }}
              style={{
                padding: '6px 16px', border: 'none',
                borderBottom: activeTab === 'labels' ? '2px solid #58a6ff' : '2px solid transparent',
                background: activeTab === 'labels' ? '#1c2333' : 'transparent',
                color: activeTab === 'labels' ? '#58a6ff' : '#8b949e',
                cursor: 'pointer', fontSize: 13,
                fontWeight: activeTab === 'labels' ? 600 : 400,
                borderRadius: '4px 4px 0 0',
              }}
            >Label Trades</button>
            <button
              onClick={() => { if (environment.confirmDiscard?.() !== false) setActiveTab('walkthrough') }}
              style={{
                padding: '6px 16px', border: 'none',
                borderBottom: activeTab === 'walkthrough' ? '2px solid #58a6ff' : '2px solid transparent',
                background: activeTab === 'walkthrough' ? '#1c2333' : 'transparent',
                color: activeTab === 'walkthrough' ? '#58a6ff' : '#8b949e',
                cursor: 'pointer', fontSize: 13,
                fontWeight: activeTab === 'walkthrough' ? 600 : 400,
                borderRadius: '4px 4px 0 0',
              }}
            >Walkthrough</button>
            <button
              onClick={() => { if (environment.confirmDiscard?.() !== false) setActiveTab('whatif') }}
              style={{
                padding: '6px 16px', border: 'none',
                borderBottom: activeTab === 'whatif' ? '2px solid #58a6ff' : '2px solid transparent',
                background: activeTab === 'whatif' ? '#1c2333' : 'transparent',
                color: activeTab === 'whatif' ? '#58a6ff' : '#8b949e',
                cursor: 'pointer', fontSize: 13,
                fontWeight: activeTab === 'whatif' ? 600 : 400,
                borderRadius: '4px 4px 0 0',
              }}
            >What If</button>
            {environment.dayNotes && !group.sessions.some(s => s.shared) && (
              <button
                onClick={() => { if (environment.confirmDiscard?.() !== false) setActiveTab('notes') }}
                style={{
                  padding: '6px 16px', border: 'none',
                  borderBottom: activeTab === 'notes' ? '2px solid #58a6ff' : '2px solid transparent',
                  background: activeTab === 'notes' ? '#1c2333' : 'transparent',
                  color: activeTab === 'notes' ? '#58a6ff' : '#8b949e',
                  cursor: 'pointer', fontSize: 13,
                  fontWeight: activeTab === 'notes' ? 600 : 400,
                  borderRadius: '4px 4px 0 0',
                }}
              >Notes</button>
            )}
            <button type="button" className="analysis-card-maximize" onClick={() => setMaximized(value => !value)} aria-pressed={maximized}
              aria-label={maximized ? 'Restore' : 'Maximize'} title={maximized ? 'Restore (Esc): back to the day list' : 'Maximize: this day fills the window, all four tabs'}
              style={{ marginLeft: 'auto', background: '#21262d', border: '1px solid #30363d', color: '#c9d1d9', borderRadius: 6, padding: '3px 10px', fontSize: 12, cursor: 'pointer' }}>{maximized ? '⤡ Restore' : '⤢ Maximize'}</button>
          </div>

          <SessionVideos sessionIds={group.sessions.map(s => s.session_id)} canAdd={!group.sessions.some(s => s.shared)} />
          {activeTab === 'trades' ? (
            <>
              {reviewCard && <DayThemes card={reviewCard} sessionIds={group.sessions.map(s => s.session_id)} onChanged={onThemesChanged} />}
              <div className={group.trading_style==='swing'?undefined:`analysis-trades-top${environment.desktop ? ' analysis-trades-top-desktop' : ''}`}><div className={group.trading_style==='swing'?undefined:"analysis-trades-list"}>
              {group.sessions.map((s, idx) => {
                const d = details.get(s.session_id)
                if (!d) return null
                return (
                  <div key={s.session_id}>
                    {idx > 0 && (
                      <div style={{
                        margin: '14px 0 8px',
                        display: 'flex', alignItems: 'center', gap: 8,
                      }}>
                        <div style={{ flex: 1, borderTop: '1px dashed #30363d' }} />
                        <span style={{ fontSize: 11, color: '#484f58', whiteSpace: 'nowrap' }}>
                          Session {idx + 1} · {s.start_time?.slice(0, 5) ?? s.session_id.slice(0, 8)}
                        </span>
                        <div style={{ flex: 1, borderTop: '1px dashed #30363d' }} />
                      </div>
                    )}
                    {idx === 0 && multiSession && (
                      <div style={{ fontSize: 11, color: '#484f58', marginTop: 10, marginBottom: 4 }}>
                        Session 1 · {s.start_time?.slice(0, 5) ?? s.session_id.slice(0, 8)}
                      </div>
                    )}
                    <div style={{ marginTop: idx === 0 && !multiSession ? 12 : 4 }}>
                      {d.trades.length === 0 && <p>No executions yet.</p>}
                      <TradeTable trades={d.trades} />
                      {d.orders && <StoredOrders orders={d.orders} />}
                    </div>
                  </div>
                )
              })}

              </div>{group.trading_style!=='swing'&&<DayJourneyChart journey={sessionJourney([...details.values()].flatMap(d=>d.cycles??[]),new Map(group.sessions.map(s=>[s.session_id,s.session_capital])))} />}</div>
              <AnalysisChartPanel
                symbol={group.symbol}
                date={group.date}
                allTrades={allTrades}
                isOptions={group.instrument_type === 'options'}
                historicalDays={historicalDays}
              />
            </>
          ) : activeTab === 'notes' ? (
            <DayNotes date={group.date} score={dayScore.score} scoreLoading={dayScore.loading} scoreError={dayScore.error} card={{ symbol: group.symbol, sessionType: group.session_type, instrumentType: group.instrument_type }} />
          ) : activeTab === 'whatif' ? (
            <TradeWhatIf
              readOnly={group.sessions.some(s => s.shared)}
              symbol={group.symbol}
              date={group.date}
              sessionIds={group.sessions.map(s => s.session_id)}
              allTrades={allTrades}
              historicalDays={historicalDays}
              cycles={dayCycles}
              capitals={sessionCapitals}
              sessionTypes={sessionTypes}
            />
          ) : activeTab === 'walkthrough' ? (
            <TradeWalkthrough
              symbol={group.symbol}
              date={group.date}
              sessionIds={group.sessions.map(s => s.session_id)}
              allTrades={allTrades}
              historicalDays={historicalDays}
              cycles={dayCycles}
              capitals={sessionCapitals}
            />
          ) : (
            <TradeLabeling
              readOnly={group.sessions.some(s => s.shared)}
              card={reviewCard}
              onThemesChanged={onThemesChanged}
              symbol={group.symbol}
              date={group.date}
              sessionIds={group.sessions.map(s => s.session_id)}
              allTrades={allTrades}
              historicalDays={historicalDays}
            />
          )}
        </div>
        </CardMaximizeContext.Provider>
      )}
    </div>
  )
}

// ── Main TradeAnalysis component ─────────────────────────────────────────────

export default function TradeAnalysis({ onClose, historicalDays = 2,initialPortfolioId }: Props) {
  const api = useAnalysisApi()

  const environment = useAnalysisEnvironment()
  const today = environment.desktop ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date()) : new Date().toISOString().slice(0, 10)
  const thirtyDaysAgo = new Date(Date.parse(today + 'T00:00:00Z') - (environment.desktop ? 29 : 30) * 86400 * 1000).toISOString().slice(0, 10)

  const [tradingStyle,setTradingStyle]=useState(initialPortfolioId?'swing':''),[portfolioId,setPortfolioId]=useState(initialPortfolioId??'')
  const [symbol, setSymbol] = useState<string>('')
  const [instrumentType, setInstrumentType] = useState<string>('')
  const [sessionType, setSessionType] = useState<string>('')
  // Strategy Practice runs: listed with the others, left out, or the only ones. Their P&L is never part of the totals below.
  const [practiceFilter, setPracticeFilter] = useState<'include' | 'exclude' | 'only'>('include')
  const [startDate, setStartDate] = useState<string>(thirtyDaysAgo)
  const [endDate, setEndDate] = useState<string>(today)
  // Run on: pick sessions by the (IST) day they were run. Replay and stepwise can replay any older market date; paper and real run on their market date.
  const [createdFrom, setCreatedFrom] = useState<string>('')
  const [createdTo, setCreatedTo] = useState<string>('')
  const runOnApplies = sessionType !== 'paper' && sessionType !== 'real'
  // Choosing a run-on day clears the (default last-30-days) market-date range, otherwise a replay of an older date would be filtered out silently.
  const runOn = (set: (value: string) => void, value: string) => {
    set(value)
    if (value) { setStartDate(''); setEndDate('') }
  }

  const [sessions, setSessions] = useState<SessionSummary[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useAnalysisError(error, 'TradeAnalysis')
  const [hasSearched, setHasSearched] = useState(false)
  const [statsOpen, setStatsOpen] = useState(false)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [reviewOpen, setReviewOpen] = useState(false)

  const searchGeneration = useRef(0)
  const swingDrafts = useRef(
    new Map<string, { dirty: boolean; saving: boolean }>(),
  );
  const [draftReset, setDraftReset] = useState(0);
  const canNavigate = () => {
    const states = [...swingDrafts.current.values()];
    if (states.some((state) => state.saving)) return false;
    if (states.some((state) => state.dirty)) {
      if (!window.confirm("Discard unsaved trade labels?")) return false;
      swingDrafts.current.clear();
      setDraftReset((n) => n + 1);
    }
    return true;
  };
  const handleSearch = useCallback(async () => {
    if(!canNavigate())return;
    const revision = ++searchGeneration.current
    setLoading(true)
    setError(null)
    setHasSearched(true)
    try {
      const data = await api.getAnalysisSessions({
        tradingStyle:tradingStyle||undefined,portfolioId:portfolioId||undefined,
        symbol: symbol || undefined,
        startDate: startDate || undefined,
        endDate: endDate || undefined,
        instrumentType: instrumentType || undefined,
        sessionType: sessionType || undefined,
        createdFrom: (runOnApplies && createdFrom) || undefined,
        createdTo: (runOnApplies && createdTo) || undefined,
      })
      if (revision !== searchGeneration.current) return
      setSessions(data)
    } catch (err: unknown) {
      if (revision !== searchGeneration.current || (err instanceof DOMException && err.name === 'AbortError')) return
      setError(err instanceof Error ? err.message : 'Failed to load analysis data')
      setSessions([])
    } finally {
      if (revision === searchGeneration.current) setLoading(false)
    }
  }, [api, symbol, instrumentType, sessionType, startDate, endDate, createdFrom, createdTo, runOnApplies, tradingStyle,portfolioId])

  useEffect(() => { void handleSearch(); return () => { searchGeneration.current++ } }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Stored day scores for the badges (one cheap read; nothing is computed here: a card computes its own day when it is opened).
  const [storedScores, setStoredScores] = useState<Map<string, ScoreRow>>(new Map())
  const scoreSource = environment.dayScore
  useEffect(() => {
    if (!scoreSource || sessions.length === 0) { setStoredScores(new Map()); return }
    let live = true
    // The whole-type scores (used for a day with one symbol) and the one-symbol scores of the cards that were opened.
    Promise.all([
      scoreSource.range(startDate || undefined, endDate || undefined, false),
      scoreSource.range(startDate || undefined, endDate || undefined, false, undefined, true).catch(() => ({ scores: [] as ScoreRow[], pending: 0 })),
    ]).then(([whole, bySymbol]) => { if (live) setStoredScores(new Map([...whole.scores, ...bySymbol.scores].map(row => [scoreKey(row.date, row.mode, row.symbol), row]))) })
      .catch(() => { if (live) setStoredScores(new Map()) })
    return () => { live = false }
  }, [scoreSource, sessions, startDate, endDate])
  // A card's stored score: its own symbol's, else the whole type's when the date has only that one symbol (then they are the same score).
  const storedScoreOf = (g: SessionGroup) => {
    const mode = scoreModeOf(g.session_type)
    const own = storedScores.get(scoreKey(g.date, mode, g.symbol))
    if (own || !mode) return own
    const symbols = new Set(sessions.filter(s => s.date === g.date && scoreModeOf(s.session_type) === mode && !s.shared && !s.practice && s.trading_style !== 'swing').map(s => s.symbol))
    return symbols.size <= 1 ? storedScores.get(scoreKey(g.date, mode)) : undefined
  }
  const groups = groupSessions(sessions.filter(s => practiceFilter === 'include' || (practiceFilter === 'only' ? Boolean(s.practice) : !s.practice)))
  // The day themes shown under each card's date (Phase 28 Review); read again after a theme is changed on a card.
  const reviewIndex = useReviewIndex(startDate || undefined, endDate || undefined, sessions)
  // The totals leave practice runs out (as the Performance dashboard does), unless only practice runs are shown.
  const counted = practiceFilter === 'only' ? groups : groups.filter(g => !g.practice)
  const totalPnl = counted.reduce((s, g) => s + g.totalPnl, 0)
  const totalTrades = counted.reduce((s, g) => s + g.totalTrades, 0)
  const winningGroups = counted.filter(g => g.totalPnl > 0).length

  const inputStyle: React.CSSProperties = {
    background: '#0d1117', border: '1px solid #30363d', color: '#e6edf3',
    borderRadius: 6, padding: '5px 10px', fontSize: 13,
  }

  return (
    <div style={{
      position: 'fixed', inset: 0,
      background: 'rgba(0,0,0,0.7)',
      display: 'flex', flexDirection: 'column',
      zIndex: 1000,
    }}>
      <div style={{
        flex: 1,
        background: '#0d1117',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
      }}>
        {/* Modal header */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 12,
          padding: '14px 20px', background: '#161b22',
          borderBottom: '1px solid #30363d',
        }}>
          <span style={{ fontSize: 16, fontWeight: 700, color: '#58a6ff' }}>Trade Analysis</span>
          <AppWindowControls />
          <div style={{ flex: 1 }} />
          <button
            onClick={()=>{if(canNavigate())onClose();}}
            style={{ background: 'none', border: 'none', color: '#8b949e', cursor: 'pointer', fontSize: 18 }}
          >✕</button>
        </div>

        <div className="swing-stat-filters"><label>Trading style <select aria-label="Analysis trading style" value={tradingStyle} onChange={e=>{setTradingStyle(e.target.value);setPortfolioId('')}}><option value="">All styles</option><option value="intraday">Day trading</option><option value="swing">Swing trading</option></select></label>{tradingStyle==='swing'&&<label>Portfolio <select aria-label="Analysis portfolio" value={portfolioId} onChange={e=>setPortfolioId(e.target.value)}><option value="">All portfolios</option>{[...new Set([portfolioId,...sessions.map(s=>s.portfolio_id)].filter(Boolean))].map(id=><option key={id} value={id}>{id}</option>)}</select></label>}</div>
        {/* Filters */}
        <div style={{
          display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
          padding: '12px 20px', background: '#161b22',
          borderBottom: '1px solid #21262d',
        }}>
          <label style={{ fontSize: 12, color: '#484f58', display: 'flex', alignItems: 'center', gap: 6 }}>
            Symbol:
            <select value={symbol} onChange={e => setSymbol(e.target.value)} style={inputStyle}>
              <option value="">All</option>
              {[...new Set([...SYMBOLS,...sessions.map(s=>s.symbol)])].map(s => <option key={s} value={s}>{s}</option>)}
            </select>
          </label>

          <label style={{ fontSize: 12, color: '#484f58', display: 'flex', alignItems: 'center', gap: 6 }}>
            Type:
            <select value={instrumentType} onChange={e => setInstrumentType(e.target.value)} style={inputStyle}>
              {INSTRUMENT_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </label>

          <label style={{ fontSize: 12, color: '#484f58', display: 'flex', alignItems: 'center', gap: 6 }}>
            Session:
            <select value={sessionType} onChange={e => { const value = e.target.value; setSessionType(value); if (value === 'paper' || value === 'real') { setCreatedFrom(''); setCreatedTo('') } }} style={inputStyle}>
              <option value="">All</option>
              <option value="sim">Simulated</option>
              <option value="stepwise">Stepwise</option>
              <option value="paper">Paper</option>
              <option value="real">Real</option>
            </select>
          </label>

          <label style={{ fontSize: 12, color: '#484f58', display: 'flex', alignItems: 'center', gap: 6 }}>
            Practice:
            <select aria-label="Practice runs" value={practiceFilter} onChange={e => setPracticeFilter(e.target.value as 'include' | 'exclude' | 'only')} style={inputStyle}>
              <option value="include">Include</option>
              <option value="exclude">Exclude</option>
              <option value="only">Only</option>
            </select>
          </label>

          <label style={{ fontSize: 12, color: '#484f58', display: 'flex', alignItems: 'center', gap: 6 }}>
            From:
            <input type="date" value={startDate} onChange={e => setStartDate(e.target.value)} style={inputStyle} />
          </label>

          <label style={{ fontSize: 12, color: '#484f58', display: 'flex', alignItems: 'center', gap: 6 }}>
            To:
            <input type="date" value={endDate} onChange={e => setEndDate(e.target.value)} style={inputStyle} />
          </label>

          <label
            style={{ fontSize: 12, color: '#484f58', display: 'flex', alignItems: 'center', gap: 6 }}
            title="Pick sessions by the day you ran them (replay and stepwise sessions can replay any older market date). Choosing a day clears From and To. Paper and Real run on their market date, so use From and To for them."
          >
            Run on: from
            <input type="date" aria-label="Session run on, from" disabled={!runOnApplies} value={createdFrom} onChange={e => runOn(setCreatedFrom, e.target.value)} style={inputStyle} />
          </label>

          <label style={{ fontSize: 12, color: '#484f58', display: 'flex', alignItems: 'center', gap: 6 }}>
            to
            <input type="date" aria-label="Session run on, through" disabled={!runOnApplies} value={createdTo} onChange={e => runOn(setCreatedTo, e.target.value)} style={inputStyle} />
          </label>

          <button
            onClick={handleSearch}
            disabled={loading}
            style={{
              background: '#238636', border: 'none', color: '#fff',
              borderRadius: 6, padding: '5px 16px', fontSize: 13,
              cursor: loading ? 'not-allowed' : 'pointer', fontWeight: 600,
              opacity: loading ? 0.7 : 1,
            }}
          >
            {loading ? 'Loading…' : 'Search'}
          </button>

          <button
            onClick={() => {if(canNavigate())setStatsOpen(true)}}
            style={{
              background: '#21262d', border: '1px solid #30363d',
              color: '#d29922', borderRadius: 6,
              padding: '5px 16px', fontSize: 13,
              cursor: 'pointer', fontWeight: 600,
            }}
          >
            📊 Stats
          </button>

          {environment.daySummary && <button
            onClick={() => {if(canNavigate())setSummaryOpen(true)}}
            style={{
              background: '#21262d', border: '1px solid #30363d',
              color: '#a5b4fc', borderRadius: 6,
              padding: '5px 16px', fontSize: 13,
              cursor: 'pointer', fontWeight: 600,
            }}
          >
            🧾 Summary
          </button>}
          {environment.review && <button
            onClick={() => {if(canNavigate())setReviewOpen(true)}}
            style={{
              background: '#21262d', border: '1px solid #30363d',
              color: '#d2a8ff', borderRadius: 6,
              padding: '5px 16px', fontSize: 13,
              cursor: 'pointer', fontWeight: 600,
            }}
          >
            🏷 Review
          </button>}

          {hasSearched && groups.length > 0 && (
            <div style={{ marginLeft: 'auto', display: 'flex', gap: 20 }}>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 11, color: '#484f58' }}>Days</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#e6edf3' }} title={practiceFilter === 'only' ? 'Practice runs' : counted.length < groups.length ? `${groups.length - counted.length} practice run${groups.length - counted.length === 1 ? '' : 's'} not counted` : undefined}>{counted.length}</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 11, color: '#484f58' }}>Win Rate</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#e6edf3' }}>
                  {counted.length > 0 ? Math.round(winningGroups / counted.length * 100) : 0}%
                </div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 11, color: '#484f58' }}>Total Trades</div>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#e6edf3' }}>{totalTrades}</div>
              </div>
              <div style={{ textAlign: 'right' }}>
                <div style={{ fontSize: 11, color: '#484f58' }}>Total P&L</div>
                <div style={{
                  fontSize: 14, fontWeight: 700,
                  color: totalPnl > 0 ? '#26a641' : totalPnl < 0 ? '#f85149' : '#8b949e',
                  fontVariantNumeric: 'tabular-nums',
                }}>
                  {totalPnl >= 0 ? '+' : ''}₹{totalPnl.toFixed(2)}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Group list */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px' }}>
          {error && !environment.reportError && (
            <div style={{
              padding: '10px 14px', background: '#3d1f1f',
              border: '1px solid #f85149', borderRadius: 6,
              color: '#f85149', fontSize: 13, marginBottom: 12,
            }}>
              {error}
            </div>
          )}

          {!loading && hasSearched && groups.length === 0 && !error && (
            <div style={{ color: '#484f58', fontSize: 14, textAlign: 'center', marginTop: 40 }}>
              No sessions with trades found for the selected filters.
            </div>
          )}

          {groups.map(g => (
            <GroupCard key={`${g.key}:${draftReset}`} storedScore={storedScoreOf(g)} themeNames={scoreModeOf(g.session_type) ? reviewIndex.namesOf({ date: g.date, mode: scoreModeOf(g.session_type)!, symbol: g.symbol }) : undefined} onThemesChanged={reviewIndex.reload} onSwingDraftStateChange={state=>{if(state.dirty||state.saving)swingDrafts.current.set(g.key,state);else swingDrafts.current.delete(g.key)}} group={g} historicalDays={historicalDays} />
          ))}
        </div>
      </div>

      {summaryOpen && (
        <SummaryModal
          onClose={() => setSummaryOpen(false)}
          defaultSymbol={symbol}
          defaultStartDate={startDate}
          defaultEndDate={endDate}
          defaultInstrumentType={instrumentType}
          defaultSessionType={sessionType}
        />
      )}

      {reviewOpen && (
        <ReviewModal
          onClose={() => { setReviewOpen(false); reviewIndex.reload() }}
          defaultSymbol=""
          defaultMode={['sim', 'stepwise', 'paper', 'real'].includes(sessionType) ? sessionType : ''}
        />
      )}

      {statsOpen && (
        <StatsModal
          onClose={() => setStatsOpen(false)}
          defaultSymbol={symbol}
          defaultStartDate={startDate}
          defaultEndDate={endDate}
          defaultInstrumentType={instrumentType}
          defaultSessionType={sessionType}
          defaultTradingStyle={tradingStyle||undefined} defaultPortfolioId={portfolioId||undefined}
          onChargesChanged={() => void handleSearch()}
        />
      )}
    </div>
  )
}

export function AnalysisChart(props: AnalysisChartProps) {
  const environment = useAnalysisEnvironment()
  const Override = environment.charts?.AnalysisChart
  if (environment.desktop && environment.active === false) return null
  if (!Override) throw new Error('Analysis chart renderer AnalysisChart is not configured')
  return <Override {...props} />
}

export function OptionsChart(props: OptionsChartProps) {
  const environment = useAnalysisEnvironment()
  const Override = environment.charts?.OptionsChart
  if (environment.desktop && environment.active === false) return null
  if (!Override) throw new Error('Analysis chart renderer OptionsChart is not configured')
  return <Override {...props} />
}
