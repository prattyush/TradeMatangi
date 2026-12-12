import { formatPct, riskRatioLabel } from '../model'
import type { RiskRatioStats } from '../types'

const fmt = (value: number | null) => (value === null ? '—' : riskRatioLabel(value))

/**
 * The Risk : Reward chosen on the successes: the headline figures and a bar per value, with how many reached at least that
 * ratio. A failed setup has no ratio; it is counted beside the bars, and brought back in by the expected result per setup
 * (a loss costs 1R) and the break-even ratio the successes need to pay for the failures.
 */
export default function RiskRewardSection({ stats }: { stats?: RiskRatioStats }) {
  if (!stats) return null
  if (!stats.n) return <>
    <h4>Risk : Reward</h4>
    <p className="pl-muted">No Risk : Reward chosen yet{stats.missing ? ` (${stats.missing} ${stats.missing === 1 ? 'success has' : 'successes have'} none)` : ''}. Pick it under Outcome in the in-depth step.{stats.failed ? ` ${stats.failed} failed ${stats.failed === 1 ? 'setup has' : 'setups have'} no ratio.` : ''}</p>
  </>
  const tiles: Array<[string, string, string]> = [
    ['Median', fmt(stats.median), 'The middle ratio of the successes'],
    ['Mean', fmt(stats.mean), 'The average ratio of the successes'],
    ['Most common', `${fmt(stats.mode)} · ${formatPct(stats.mode_pct)}`, 'The ratio most successes had, and their share (ties go to the larger)'],
    ['Highest', fmt(stats.highest), 'The best ratio chosen'],
    ['Lowest', fmt(stats.lowest), 'The smallest ratio chosen'],
    ['Expected per setup', stats.expected_r === null ? '—' : `${stats.expected_r}R`, 'A win pays its ratio and a failure costs 1R (the whole risk), over the successes with a ratio and the failures'],
    ['Break-even ratio', stats.break_even === null ? '—' : fmt(stats.break_even), 'The average ratio the successes would need for the failures to be paid back; above it the setup makes money'],
  ]
  return <section className="dd-rr-section" aria-label="Risk : Reward">
    <h4>Risk : Reward <span className="pl-muted">(n={stats.n} {stats.n === 1 ? 'success' : 'successes'}{stats.missing ? `, ${stats.missing} not marked yet` : ''} · {stats.failed} failed, no ratio)</span></h4>
    <div className="dd-rr-tiles">{tiles.map(([name, value, hint]) => <div key={name} title={hint}><span className="pl-muted">{name}</span><strong>{value}</strong></div>)}</div>
    {stats.few_days && <span className="dd-thin">Only {stats.n} {stats.n === 1 ? 'success has' : 'successes have'} a ratio</span>}
    <ul className="dd-freq dd-rr-bars">
      {stats.distribution.map(row => <li key={row.value} className={row.count ? '' : 'empty'}>
        <span className="dd-freq-name">{fmt(row.value)}</span>
        <span className="dd-bar" role="img" aria-label={`${fmt(row.value)}: ${row.count} setups, ${formatPct(row.pct)}`}><span style={{ width: `${row.pct ?? 0}%` }} className={stats.few_days ? 'thin' : ''} /></span>
        <span className="dd-freq-pct">{formatPct(row.pct)} <span className="pl-muted">({row.count})</span></span>
        <span className="pl-muted dd-freq-counts" title="Successes that reached at least this ratio">at least {formatPct(row.at_least_pct)}</span>
      </li>)}
    </ul>
  </section>
}
