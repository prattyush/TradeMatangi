import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAnalysisEnvironment, useAnalysisError } from '../../analysis/environment'
import { SORT_LABELS, r2, readinessText, sortAddable, strategyName, topStrip, type SortMode } from '../model'
import type { DeepDiveHost } from '../../deepdive/ui/host'
import type { Overview, PlaybookCard } from '../types'
import Quiver from './Quiver'
import StrategyPage from './StrategyPage'
import './playbook.css'

/** Today in India (the market's calendar), as YYYY-MM-DD. */
export const todayIST = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' })
const read = (key: string, fallback: string) => { try { return localStorage.getItem(key) ?? fallback } catch { return fallback } }
const write = (key: string, value: string) => { try { localStorage.setItem(key, value) } catch { /* only a convenience */ } }

/**
 * The Playbook: the strategies the trader has researched, each with how ready it is, how it is going and when it was last practised.
 * Home is the Quiver (a card per strategy); a card opens the strategy page.
 */
export default function PlaybookScreen({ onClose, deepDiveHost, historicalDays, onDrill }: { onClose?: () => void; historicalDays?: number; /** Starts a Strategy Practice run of a strategy (the host opens its Pattern Library's Practice tab). */ onDrill?: (category: string, strategy: string) => void; /** What the Deep Dive's own view needs from the host (charts, strikes). Without it the strategy page has no example charts. */ deepDiveHost?: DeepDiveHost }) {
  const environment = useAnalysisEnvironment()
  const source = environment.playbook
  const account = environment.accountKey ?? 'local'
  const sortKey = `playbook-sort:${account}`
  const [overview, setOverview] = useState<Overview | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [sort, setSort] = useState<SortMode>(() => { const v = read(sortKey, 'ready'); return v in SORT_LABELS ? (v as SortMode) : 'ready' })
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState<PlaybookCard | null>(null)
  const generation = useRef(0)
  const today = useMemo(todayIST, [])
  useAnalysisError(error, 'Playbook')

  const load = useCallback(async () => {
    if (!source) return
    const mine = ++generation.current
    setLoading(true)
    try {
      const next = await source.overview()
      if (mine === generation.current) { setOverview(next); setError('') }
    } catch (e) {
      if (mine === generation.current) setError(e instanceof Error ? e.message : 'The Playbook could not be read')
    } finally {
      if (mine === generation.current) setLoading(false)
    }
  }, [source])
  useEffect(() => { void load() }, [load])

  if (!source) return <div className="pb-screen"><p className="pb-empty">The Playbook is not available on this server.</p></div>

  const act = async (work: () => Promise<unknown>) => {
    try { await work(); await load() } catch (e) { setError(e instanceof Error ? e.message : 'The change could not be saved') }
  }
  const cards = overview?.entries ?? []
  const strip = topStrip(cards, today)

  if (open) return <StrategyPage card={open} today={today} deepDiveHost={deepDiveHost} historicalDays={historicalDays} onDrill={onDrill} onBack={() => { setOpen(null); void load() }} />

  return (
    <div className="pb-screen" data-testid="playbook">
      <header className="pb-head">
        <div>
          <h2>Playbook</h2>
          <p className="pb-sub">The strategies you have researched: define them, measure them, improve them.</p>
        </div>
        <div className="pb-head-actions">
          <label className="pb-sort">Sort
            <select value={sort} onChange={e => { setSort(e.target.value as SortMode); write(sortKey, e.target.value) }}>
              {(Object.keys(SORT_LABELS) as SortMode[]).map(mode => <option key={mode} value={mode}>{SORT_LABELS[mode]}</option>)}
            </select>
          </label>
          <button type="button" className="pb-primary" onClick={() => setAdding(true)}>Add strategy</button>
          {onClose && <button type="button" className="pb-open" onClick={onClose}>Close</button>}
        </div>
      </header>
      {error && <div className="pb-error" role="alert">{error}</div>}
      {cards.length > 0 && (
        <div className="pb-strip" data-testid="pb-strip">
          <div className="pb-stat"><b>{strip.ready}</b><span>Ready</span></div>
          <div className="pb-stat"><b>{strip.developing}</b><span>Developing</span></div>
          <div className={`pb-stat${strip.notThisWeek.length ? ' pb-stat-warn' : ''}`} title={strip.notThisWeek.map(c => strategyName(c.category, c.strategy)).join(', ')}>
            <b>{strip.notThisWeek.length}</b><span>Not practised this week</span>
          </div>
          <div className="pb-stat pb-stat-wide"><b>{strip.weakest ? strategyName(strip.weakest.category, strip.weakest.strategy) : '—'}</b>
            <span>{strip.weakest ? `Weakest: ${r2(strip.weakest.trades.mean_r)}R average over ${strip.weakest.trades.r_measured} measured trades` : 'Weakest strategy (needs 5 measured trades in 2 strategies)'}</span></div>
        </div>
      )}
      {loading && !overview && <p className="pb-empty">Reading your Playbook…</p>}
      {overview && cards.length === 0 && (
        <div className="pb-welcome" data-testid="pb-welcome">
          <h3>Your Playbook is empty</h3>
          <p>Add a strategy you have studied in the Pattern Library's Deep Dive. A strategy becomes <b>Ready</b> at 20 examples, at least 10% of them failed, so you know how it breaks as well as how it works.</p>
          <button type="button" className="pb-primary" onClick={() => setAdding(true)}>Add your first strategy</button>
        </div>
      )}
      {cards.length > 0 && <Quiver cards={cards} sort={sort} today={today} onOpen={setOpen}
        onRemove={card => { if (window.confirm(`Remove ${strategyName(card.category, card.strategy)} from the Playbook? Its notes are kept if you add it again; the Deep Dive and your trades are not touched.`)) void act(() => source.remove(card.category, card.strategy)) }} />}
      {adding && <AddStrategy list={overview?.addable ?? []} onClose={() => setAdding(false)}
        onAdd={(category, strategy) => { setAdding(false); void act(() => source.add(category, strategy)) }} />}
    </div>
  )
}

function AddStrategy({ list, onAdd, onClose }: { list: Overview['addable']; onAdd: (category: string, strategy: string) => void; onClose: () => void }) {
  const [category, setCategory] = useState('')
  const [strategy, setStrategy] = useState('')
  const sorted = useMemo(() => sortAddable(list), [list])
  return (
    <div className="pb-modal" role="dialog" aria-modal="true" aria-label="Add a strategy to the Playbook">
      <div className="pb-modal-body">
        <h3>Add a strategy</h3>
        {sorted.length > 0 ? (
          <ul className="pb-addable">
            {sorted.map(a => (
              <li key={`${a.category}::${a.strategy}`}>
                <div><b>{a.strategy}</b><span>{a.category}</span></div>
                <span className={`pb-badge ${a.readiness.ready ? 'pb-badge-ready' : 'pb-badge-dev'}`}>{a.readiness.ready ? 'Ready' : readinessText(a.readiness)}</span>
                <button type="button" className="pb-open" onClick={() => onAdd(a.category, a.strategy)} aria-label={`Add ${a.category} ${a.strategy}`}>Add</button>
              </li>
            ))}
          </ul>
        ) : <p className="pb-empty">Every strategy with a Deep Dive is already here.</p>}
        <details className="pb-manual">
          <summary>Add by name (no Deep Dive yet)</summary>
          <div className="pb-manual-row">
            <input aria-label="Category" placeholder="Category" value={category} onChange={e => setCategory(e.target.value)} />
            <input aria-label="Strategy" placeholder="Strategy" value={strategy} onChange={e => setStrategy(e.target.value)} />
            <button type="button" className="pb-open" disabled={!category.trim() || !strategy.trim()} onClick={() => onAdd(category.trim(), strategy.trim())}>Add</button>
          </div>
        </details>
        <div className="pb-modal-foot"><button type="button" className="pb-open" onClick={onClose}>Cancel</button></div>
      </div>
    </div>
  )
}
