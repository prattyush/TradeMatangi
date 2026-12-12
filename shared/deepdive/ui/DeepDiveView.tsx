import { useEffect, useMemo, useRef, useState } from 'react'
import { AnalysisIntervalScope } from '../../analysis/environment'
import {
  activeTags, computeStats, filterSetups, formatDay, formatPct, keepPosition, nLabel, NO_VIEW_FILTERS, optionRight, outcomeText, positionLabel, riskRatioLabel, riskRatioLine, setupId,
  setupNo, setupTimings, sideLabel, stepIndex, strengthLine, strikeLabel, successLine, tagState, thinNote, viewFiltersActive, viewSymbols, VIEW_OUTCOMES,
  type ViewFilters, type ViewOutcome, type ViewTagValue,
} from '../model'
import type { Dive, Side } from '../types'
import ChartFrame, { useMaximizedChart } from './ChartFrame'
import { ChartLayoutSwitch } from './ChartLayoutSwitch'
import HeaderPortal from './HeaderPortal'
import { useDeepDiveHost } from './host'
import { dayChartMarks, markCount, optionEligible, strikeForSide } from './inDepthModel'
import { useChartLayout } from './useChartLayout'
import { useFillWindow } from './useFillWindow'
import { useViewStrikes } from './useViewStrikes'
import './deepdive.css'

const STATE_TEXT = { valid: 'Valid', not_valid: 'Not valid', unmarked: 'Not marked' } as const
const isTyping = (target: EventTarget | null) => target instanceof HTMLElement && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)

/**
 * The View of a deep dive: its marked setups one after the other (Previous and Next, or the arrow keys), read only. Each setup shows
 * its charts with the day's marks, its own Valid / Not valid choice for every tag beside how often that tag was valid over the whole
 * strategy, its outcome, entry and exit times and notes. Filters narrow what Previous and Next walk through (side, symbol, outcome,
 * and one tag's value); the percentages always stay those of the whole strategy. Nothing here can change or save anything.
 */
export default function DeepDiveView({ dive, initialFilters, initialFocus }: { dive: Dive; /** The example to open on (a day, symbol and side); the Playbook's Missed list opens the day you did not trade. */ initialFocus?: { date: string; symbol: string; side: Side; setup_no?: number }; /** Where the filters start (the Playbook opens it on one kind of example); the user can change them. */ initialFilters?: Partial<ViewFilters> }) {
  const { settings, Chart } = useDeepDiveHost()
  const [filters, setFilters] = useState<ViewFilters>({ ...NO_VIEW_FILTERS, ...initialFilters })
  const [index, setIndex] = useState(() => {
    if (!initialFocus) return 0
    const at = filterSetups(dive.setups, { ...NO_VIEW_FILTERS, ...initialFilters }).findIndex(s => s.date === initialFocus.date && s.symbol === initialFocus.symbol && s.side === initialFocus.side && (initialFocus.setup_no == null || (s.setup_no ?? 1) === initialFocus.setup_no))
    return Math.max(at, 0)
  })
  const [statsSide, setStatsSide] = useState<Side | 'all'>('all')
  const tags = useMemo(() => activeTags(dive.tags), [dive.tags])
  const list = useMemo(() => filterSetups(dive.setups, filters), [dive.setups, filters])
  const position = stepIndex(index, 0, list.length)
  const setup = list[position] ?? null
  const symbols = useMemo(() => viewSymbols(dive.setups), [dive.setups])

  const change = (next: ViewFilters) => { setFilters(next); setIndex(keepPosition(setup, filterSetups(dive.setups, next), position)) }
  const go = (to: number) => setIndex(stepIndex(to, 0, list.length))

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (isTyping(event.target) || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key === 'ArrowLeft') { event.preventDefault(); setIndex(i => stepIndex(i, -1, list.length)) }
      else if (event.key === 'ArrowRight') { event.preventDefault(); setIndex(i => stepIndex(i, 1, list.length)) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [list.length])

  const right = setup ? optionRight(setup.side) : 'CE'
  const hasOption = !!setup && optionEligible(setup.symbol)
  const strikes = useViewStrikes(setup, hasOption)
  const [layout, setLayout] = useChartLayout()
  const { maximized, toggle } = useMaximizedChart<'underlying' | 'option'>('view', hasOption ? ['underlying', 'option'] : ['underlying'])
  const area = useRef<HTMLDivElement>(null)
  useFillWindow(area, { minHeight: 640 })

  const stats = useMemo(() => computeStats(dive.setups, dive.tags, statsSide === 'all' ? null : statsSide), [dive.setups, dive.tags, statsSide])
  const counts = { all: dive.setups.length, buy: dive.setups.filter(s => s.side === 'buy').length, sell: dive.setups.filter(s => s.side === 'sell').length }

  if (!dive.setups.length) return <p className="pl-muted dd-empty" role="status">No days are marked in this deep dive yet, so there is nothing to look at.</p>

  const filterBar = <div className="pl-bar dd-view-filters" role="group" aria-label="Filters">
    <label className="pl-muted">Side <select aria-label="Side" value={filters.side} onChange={e => change({ ...filters, side: e.target.value as Side | 'all' })}>
      <option value="all">All</option><option value="buy">Buy</option><option value="sell">Sell</option></select></label>
    {symbols.length > 1 && <label className="pl-muted">Symbol <select aria-label="Symbol" value={filters.symbol} onChange={e => change({ ...filters, symbol: e.target.value })}>
      <option value="all">All</option>{symbols.map(symbol => <option key={symbol} value={symbol}>{symbol}</option>)}</select></label>}
    <label className="pl-muted">Outcome <select aria-label="Outcome" value={filters.outcome} onChange={e => change({ ...filters, outcome: e.target.value as ViewOutcome })}>
      {VIEW_OUTCOMES.map(choice => <option key={choice.value} value={choice.value}>{choice.label}</option>)}</select></label>
    {tags.length > 0 && <>
      <label className="pl-muted">Tag <select aria-label="Tag" value={filters.tagId ?? ''} onChange={e => change({ ...filters, tagId: e.target.value || null })}>
        <option value="">Any</option>{tags.map(tag => <option key={tag.tag_id} value={tag.tag_id}>{tag.name}</option>)}</select></label>
      {filters.tagId && <label className="pl-muted">is <select aria-label="Tag value" value={filters.tagValue} onChange={e => change({ ...filters, tagValue: e.target.value as ViewTagValue })}>
        <option value="valid">Valid</option><option value="not_valid">Not valid</option><option value="unmarked">Not marked</option></select></label>}
    </>}
    {viewFiltersActive(filters) && <button onClick={() => change(NO_VIEW_FILTERS)}>Clear filters</button>}
    {hasOption && <ChartLayoutSwitch layout={layout} onChange={setLayout} />}
  </div>

  const header = <HeaderPortal>
    <button onClick={() => go(position - 1)} disabled={position === 0 || !setup} aria-label="Previous day" title="Previous (left arrow)">‹</button>
    <strong aria-live="polite">{setup ? positionLabel(position, list, new Date().getFullYear()) : 'No setup matches'}</strong>
    <button onClick={() => go(position + 1)} disabled={!setup || position === list.length - 1} aria-label="Next day" title="Next (right arrow)">›</button>
    {viewFiltersActive(filters) && <span className="pl-muted">{list.length} of {dive.setups.length}</span>}
  </HeaderPortal>

  if (!setup) return <div className="dd-view-screen">
    {header}{filterBar}
    <p className="pl-muted dd-empty" role="status">No marked setup matches these filters. <button onClick={() => change(NO_VIEW_FILTERS)}>Clear filters</button></p>
  </div>

  const times = setupTimings(setup.annotations)
  const strikeText = strikes.state === 'ready' ? `${right} ${strikeForSide(setup.side, strikes)}` : ''
  const label = `${sideLabel(setup.side)} setup${setupNo(setup) > 1 ? ` ${setupNo(setup)}` : ''}`
  const chartFor = (instrument: 'underlying' | 'option') => instrument === 'underlying'
    ? <Chart key={`${setupId(setup)}-ul`} symbol={setup.symbol} date={setup.date} title={`${setup.symbol} · ${formatDay(setup.date)} · ${markCount(setup, 'underlying')} marks`}
      historicalDays={settings.historicalDays} dayWeek annotations={dayChartMarks(setup, dive.setups, 'underlying')} activeStrategy={dive.strategy} activeCategory={dive.category} />
    : strikes.state === 'ready'
      ? <Chart key={`${setupId(setup)}-${right}-${strikeForSide(setup.side, strikes)}`} symbol={setup.symbol} date={setup.date} title={`${strikeText} · ${markCount(setup, right)} marks`}
        strike={strikeForSide(setup.side, strikes)} right={right} expiry={strikes.expiry} historicalDays={settings.historicalDays}
        annotations={dayChartMarks(setup, dive.setups, right)} activeStrategy={dive.strategy} activeCategory={dive.category} />
      : strikes.state === 'error'
        ? <p className="pl-error" role="alert">Could not pick the {right} strike: {strikes.error}</p>
        : <p className="pl-muted dd-empty">Picking the {right} strike…</p>

  return <div className="dd-view-screen">
    {header}
    {filterBar}
    <div className="dd-day" ref={area}>
      <div className="dd-day-main">
        <AnalysisIntervalScope key={setupId(setup)} initial={setup.interval_minutes}>
          <div className="dd-charts" data-layout={layout}>
            <ChartFrame className="dd-chartbox" label={setup.symbol} isMaximized={maximized === 'underlying'} isHidden={maximized === 'option'} onToggle={() => toggle('underlying')}>
              {chartFor('underlying')}
            </ChartFrame>
            {hasOption && <ChartFrame className="dd-chartbox" label={strikeText || `${right} chart`} isMaximized={maximized === 'option'} isHidden={maximized === 'underlying'} onToggle={() => toggle('option')}>
              {chartFor('option')}
            </ChartFrame>}
          </div>
        </AnalysisIntervalScope>
        <p className="pl-muted dd-compare-note">
          {label} · candle {setup.interval_minutes}m
          {strikes.state === 'ready' && hasOption ? ` · ${strikeText} (CE ${strikes.ce} / PE ${strikes.pe}${setup.strike_mode ? `, ${strikeLabel(setup.strike_mode)}` : ''}${strikes.source === 'saved' ? '' : ', picked for a look'})` : ''}
        </p>
      </div>
      <aside className="dd-day-side dd-view-side">
        <div className="dd-outcome">
          <h4>{label} · {setup.symbol} · {formatDay(setup.date)}</h4>
          <p className="dd-view-outcome">{setup.outcome === 'failed' ? <span className="dd-bad">Failed</span> : setup.outcome === 'success' ? <span className="dd-ok">{outcomeText(setup)}</span> : <span className="pl-muted">No outcome marked</span>}
            {setup.outcome === 'success' && setup.risk_ratio != null ? <span className="pl-muted"> · {riskRatioLabel(setup.risk_ratio)}</span> : null}</p>
          <p className="pl-muted dd-times" aria-label="Entry and exit times from the marks">
            {times.entry || times.exit ? <>Entry {times.entry ? times.entry.clock : '—'} · Exit {times.exit ? times.exit.clock : '—'}</> : 'No Entry or Exit mark.'}
          </p>
        </div>
        <div className="dd-view-tags">
          <div className="pl-bar">
            <h4>Tags</h4>
            <span className="dd-stats-sides" role="group" aria-label="Percentages of">
              {(['all', 'buy', 'sell'] as const).map(choice => <button key={choice} type="button" aria-pressed={statsSide === choice} className={choice}
                title={`How often each tag was valid over all ${choice === 'all' ? 'Buy and Sell' : sideLabel(choice)} setups of the strategy`}
                onClick={() => setStatsSide(choice)}>{choice === 'all' ? 'All' : sideLabel(choice)} ({counts[choice]})</button>)}
            </span>
          </div>
          {tags.length === 0 ? <p className="pl-muted">This deep dive has no tags yet.</p> : <ul className="dd-freq dd-view-freq">
            {tags.map(tag => {
              const state = tagState(setup, tag.tag_id)
              const row = stats.tags.find(r => r.tag_id === tag.tag_id)
              return <li key={tag.tag_id} data-state={state}>
                <span className="dd-freq-name">{tag.name}</span>
                <span className={`dd-view-state ${state}`} title="This setup's choice">{STATE_TEXT[state]}</span>
                <span className="dd-freq-pct" title="How often this tag was valid over the strategy">{formatPct(row?.pct ?? null)} <span className="pl-muted">({nLabel(row?.marked ?? 0)})</span></span>
                {row && thinNote(row.marked) && <span className="dd-thin">{thinNote(row.marked)}</span>}
              </li>
            })}
          </ul>}
          <p className="pl-muted dd-stats-success">{successLine(stats)}{strengthLine(stats) ? ` · ${strengthLine(stats)}` : ''}</p>
          {riskRatioLine(stats) && <p className="pl-muted dd-stats-success" title="Risk : Reward chosen on the successes">{riskRatioLine(stats)}</p>}
        </div>
        {setup.notes && <div className="pl-notes"><h4>Notes</h4><p className="dd-view-notes">{setup.notes}</p></div>}
      </aside>
    </div>
  </div>
}
