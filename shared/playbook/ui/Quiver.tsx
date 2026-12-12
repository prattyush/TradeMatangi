import { useMemo } from 'react'
import { DRIFT_GLYPH, daysSince, driftText, pct, practicedText, r2, readinessText, sortCards, sparkPath, staleness, strategyName, type SortMode } from '../model'
import type { PlaybookCard } from '../types'

/** The ring: examples against the 20 needed (outer) and failed examples against the failed count needed (inner). */
export function ReadinessRing({ card, size = 64 }: { card: Pick<PlaybookCard, 'readiness'>; size?: number }) {
  const r = card.readiness
  const outer = size / 2 - 4, inner = outer - 7
  const arc = (radius: number, fraction: number) => {
    const length = 2 * Math.PI * radius
    return { strokeDasharray: `${Math.max(Math.min(fraction, 1), 0) * length} ${length}`, transform: `rotate(-90 ${size / 2} ${size / 2})` }
  }
  return (
    <svg className="pb-ring" width={size} height={size} viewBox={`0 0 ${size} ${size}`} role="img"
      aria-label={`${r.examples} of ${r.needed_examples} examples, ${r.failed} of ${r.needed_failed} failed examples`}>
      <circle cx={size / 2} cy={size / 2} r={outer} className="pb-ring-track" />
      <circle cx={size / 2} cy={size / 2} r={outer} className={`pb-ring-arc ${r.ready ? 'pb-ring-ready' : 'pb-ring-dev'}`} {...arc(outer, r.examples / r.needed_examples)} />
      <circle cx={size / 2} cy={size / 2} r={inner} className="pb-ring-track" />
      <circle cx={size / 2} cy={size / 2} r={inner} className="pb-ring-arc pb-ring-fail" {...arc(inner, r.needed_failed ? r.failed / r.needed_failed : 0)} />
      <text x="50%" y="50%" dy=".35em" textAnchor="middle" className="pb-ring-num">{r.examples}</text>
    </svg>
  )
}

export function Spark({ values, width = 150, height = 34 }: { values: (number | null)[]; width?: number; height?: number }) {
  const { path, zeroY, last } = useMemo(() => sparkPath(values, width, height), [values, width, height])
  if (!path) return <div className="pb-spark pb-spark-empty" style={{ width, height }}>No measured trades yet</div>
  const up = (values.filter((v): v is number => v !== null).slice(-1)[0] ?? 0) >= 0
  return (
    <svg className="pb-spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Realized R of the latest trades">
      {zeroY !== null && <line x1="0" x2={width} y1={zeroY} y2={zeroY} className="pb-spark-zero" />}
      <path d={path} className={up ? 'pb-spark-up' : 'pb-spark-down'} />
      {last && <circle cx={last.x} cy={last.y} r="2.4" className={up ? 'pb-spark-dot-up' : 'pb-spark-dot-down'} />}
    </svg>
  )
}

export function StrategyCard({ card, today, onOpen, onRemove }: { card: PlaybookCard; today: string; onOpen: () => void; onRemove: () => void }) {
  const t = card.trades
  const days = daysSince(t.last_run_date, today)
  const tone = staleness(days)
  const name = strategyName(card.category, card.strategy)
  return (
    <article className={`pb-card${card.readiness.ready ? ' pb-card-ready' : ''}`} data-testid="pb-card" data-strategy={name}>
      <div className="pb-card-top">
        <ReadinessRing card={card} />
        <div className="pb-card-title">
          <span className="pb-cat">{card.category}</span>
          <h3>{card.strategy}</h3>
          <div className="pb-badges">
            <span className={`pb-badge ${card.readiness.ready ? 'pb-badge-ready' : 'pb-badge-dev'}`} title={card.readiness.ready ? 'At least 20 examples with an outcome and at least 10% of them failed' : `Needs ${readinessText(card.readiness)}`}>
              {card.readiness.ready ? 'Ready' : 'Developing'}
            </span>
            {card.sides.map(side => <span key={side} className={`pb-side pb-side-${side}`}>{side === 'buy' ? 'Buy' : 'Sell'}</span>)}
          </div>
        </div>
      </div>
      <p className="pb-need">{card.readiness.ready ? `${card.readiness.examples} examples, ${card.readiness.failed} failed` : readinessText(card.readiness)}</p>
      <div className="pb-spark-row">
        <Spark values={t.spark} />
        {t.drift.direction && <span className={`pb-drift pb-drift-${t.drift.direction}`} title={driftText(t.drift)} aria-label={driftText(t.drift)}>{DRIFT_GLYPH[t.drift.direction]}</span>}
      </div>
      <dl className="pb-nums">
        <div><dt>Trades</dt><dd>{t.trades}</dd></div>
        <div><dt>Win</dt><dd>{pct(t.win_pct)}</dd></div>
        <div><dt>Avg R</dt><dd className={t.mean_r === null ? '' : t.mean_r >= 0 ? 'pb-pos' : 'pb-neg'}>{r2(t.mean_r)}</dd></div>
        <div><dt>Planned R</dt><dd>{card.deep_dive.planned_r.median === null ? '—' : `1 : ${card.deep_dive.planned_r.median}`}</dd></div>
      </dl>
      <div className="pb-card-foot">
        <span className={`pb-practiced pb-practiced-${tone}`}><i />{practicedText(days)}</span>
        <span className="pb-actions">
          <button type="button" className="pb-link" onClick={onRemove} aria-label={`Remove ${name} from the Playbook`}>Remove</button>
          <button type="button" className="pb-open" onClick={onOpen}>Open</button>
        </span>
      </div>
    </article>
  )
}

export default function Quiver({ cards, sort, today, onOpen, onRemove }: { cards: PlaybookCard[]; sort: SortMode; today: string; onOpen: (c: PlaybookCard) => void; onRemove: (c: PlaybookCard) => void }) {
  const ordered = useMemo(() => sortCards(cards, sort), [cards, sort])
  return (
    <div className="pb-quiver" data-testid="pb-quiver">
      {ordered.map(card => <StrategyCard key={`${card.category}::${card.strategy}`} card={card} today={today} onOpen={() => onOpen(card)} onRemove={() => onRemove(card)} />)}
    </div>
  )
}
