import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { cleanFilters, filterProblem, filterSummary, filtersEqual } from '../../shared/playbook/model'
import { BUCKET_TEXT, BUCKETS, DEFAULT_STEP_FILTER, DRIFT_GLYPH, NOTE_CARDS, bucketBanner, cumulativeR, exampleCount, daysSince, driftText, leaks, readiness, readinessText, sortAddable, sortCards, sparkPath, staleness, stepList, stepTitle, topStrip } from '../../shared/playbook/model'
import { createPlaybookSource, filterQuery } from '../../shared/playbook/source'
import type { PlaybookCard, Readiness, StrategyTrade } from '../../shared/playbook/types'

// The same fixture as backend/tests/test_playbook.py: the badge here and the server's answer must agree figure for figure.
const fixture: { with_outcome: number; failed: number; ready: boolean; needed_failed: number; more_examples: number; more_failed: number }[] =
  JSON.parse(readFileSync(new URL('../../shared/playbook/readinessFixture.json', import.meta.url), 'utf8'))

const card = (name: string, extra: Partial<PlaybookCard> & { ready?: boolean; last?: string | null; meanR?: number | null; measured?: number } = {}): PlaybookCard => ({
  category: 'Breakout', strategy: name, added_at: null, updated_at: null, retired: false,
  notes_enter: '', notes_thesis_failed: '', notes_add: '', notes_trim: '', sides: ['buy'],
  readiness: { ...readiness(extra.ready ? 20 : 5, extra.ready ? 2 : 0) },
  deep_dive: { days: 0, setups: 0, success: 0, failed: 0, with_outcome: 0, success_pct: null, strength: { ideal: 0, average: 0, poor: 0, ungraded: 0 }, planned_r: { median: null, mean: null, expected_r: null } },
  trades: { trades: 0, wins: 0, win_pct: null, net_pnl: 0, mean_r: extra.meanR ?? null, r_measured: extra.measured ?? 0, last_run_date: extra.last ?? null, spark: [], drift: { last: null, prior: null, direction: null } },
  ...extra,
})

describe('readiness', () => {
  it.each(fixture)('matches the shared fixture: $with_outcome examples, $failed failed', row => {
    const got = readiness(row.with_outcome, row.failed)
    expect(got.ready).toBe(row.ready)
    expect(got.needed_failed).toBe(row.needed_failed)
    expect(got.more_examples).toBe(row.more_examples)
    expect(got.more_failed).toBe(row.more_failed)
  })

  it('says what is still needed', () => {
    expect(readinessText(readiness(20, 2))).toBe('Ready')
    expect(readinessText(readiness(18, 0))).toBe('2 more examples, 2 more failed')
    expect(readinessText(readiness(21, 2))).toBe('1 more failed')
    expect(readinessText(readiness(1, 5))).toBe('19 more examples')
    expect(readinessText(readiness(1, 0))).toBe('19 more examples, 2 more failed')
  })

  it('never goes negative or fractional on odd input', () => {
    const r: Readiness = readiness(-3, 2.7)
    expect(r.examples).toBe(0)
    expect(r.failed).toBe(2)
  })
})

describe('practice recency and drift', () => {
  it('counts whole days and picks a tone', () => {
    expect(daysSince('2026-12-01', '2026-12-04')).toBe(3)
    expect(daysSince(null, '2026-12-04')).toBeNull()
    expect(daysSince('2026-12-10', '2026-12-04')).toBe(0) // a date in the future is today, not negative
    expect([null, 0, 3, 4, 10, 11].map(d => staleness(d))).toEqual(['never', 'fresh', 'fresh', 'warm', 'warm', 'stale'])
  })

  it('words the drift', () => {
    expect(DRIFT_GLYPH.up).toBe('↗')
    expect(driftText({ last: 1.2, prior: 0.4, direction: 'up' })).toContain('better than')
    expect(driftText({ last: 0.1, prior: 0.9, direction: 'down' })).toContain('worse than')
    expect(driftText({ last: null, prior: null, direction: null })).toContain('Not enough')
  })
})

describe('Quiver order and strip', () => {
  const cards = [card('B', { last: '2026-12-01', meanR: 0.2, measured: 8 }), card('A', { ready: true, last: '2026-11-01', meanR: 1.5, measured: 12 }),
    card('C', { last: '2026-12-09', meanR: -0.6, measured: 9 }), card('D', { last: null })]

  it('sorts by readiness, last practised and expectancy, ties by name', () => {
    expect(sortCards(cards, 'ready').map(c => c.strategy)).toEqual(['A', 'B', 'C', 'D'])
    expect(sortCards(cards, 'practiced').map(c => c.strategy)).toEqual(['C', 'B', 'A', 'D'])
    expect(sortCards(cards, 'expectancy').map(c => c.strategy)).toEqual(['A', 'B', 'C', 'D'])
  })

  it('counts Ready, Developing, strategies not practised this week and the weakest', () => {
    const strip = topStrip(cards, '2026-12-10')
    expect(strip.ready).toBe(1)
    expect(strip.developing).toBe(3)
    expect(strip.notThisWeek.map(c => c.strategy).sort()).toEqual(['A', 'B', 'D'])
    expect(strip.weakest?.strategy).toBe('C')
    expect(topStrip([cards[0]], '2026-12-10').weakest).toBeNull() // one strategy has nothing to be weaker than
  })

  it('lists addable strategies closest to Ready first', () => {
    const list = sortAddable([
      { category: 'X', strategy: 'far', readiness: readiness(2, 0) }, { category: 'X', strategy: 'near', readiness: readiness(19, 2) },
      { category: 'X', strategy: 'done', readiness: readiness(20, 2) }])
    expect(list.map(a => a.strategy)).toEqual(['done', 'near', 'far'])
  })
})

describe('sparkline', () => {
  it('scales into the box, marks zero and breaks at gaps', () => {
    const { path, zeroY, last } = sparkPath([1, null, -1, 2], 100, 30)
    expect(path.startsWith('M')).toBe(true)
    expect(path.match(/M/g)).toHaveLength(2) // a lone point (a dash), then the gap, then a line of two points
    expect(zeroY).not.toBeNull()
    expect(last?.x).toBe(98)
  })

  it('draws nothing for no data and no zero line for one-sided data', () => {
    expect(sparkPath([], 100, 30).path).toBe('')
    expect(sparkPath([null, null], 100, 30).path).toBe('')
    expect(sparkPath([1, 2, 3], 100, 30).zeroY).toBeNull()
  })
})

describe('source', () => {
  it('builds the exact paths and queries', async () => {
    const calls: [string, string, unknown][] = []
    const source = createPlaybookSource((async (path: string, method: string, body?: unknown) => { calls.push([path, method, body]); return {} }) as never)
    await source.overview({ created_from: '2026-12-01', session_types: ['real', 'paper'], include_practice: false })
    await source.strategy('A B', 'C&D', { side: 'buy' })
    await source.add('Cat', 'Strat')
    await source.saveNotes('Cat', 'Strat', { notes_enter: 'x' })
    await source.remove('Cat', 'Str at')
    expect(calls).toEqual([
      ['playbook?created_from=2026-12-01&session_types=real,paper&include_practice=false', 'GET', undefined],
      ['playbook/strategy?category=A%20B&strategy=C%26D&side=buy', 'GET', undefined],
      ['playbook', 'POST', { category: 'Cat', strategy: 'Strat' }],
      ['playbook/notes', 'POST', { category: 'Cat', strategy: 'Strat', notes_enter: 'x' }],
      ['playbook?category=Cat&strategy=Str%20at', 'DELETE', undefined],
    ])
    expect(filterQuery({})).toBe('')
  })

  it('treats an empty answer as an empty Playbook', async () => {
    const source = createPlaybookSource((async () => ({})) as never)
    expect(await source.overview()).toEqual({ entries: [], addable: [], totals: { strategies: 0, ready: 0, developing: 0 } })
  })
})

describe('notes and the examples they are about', () => {
  const setups = [
    { outcome: 'success', strength: 'ideal' }, { outcome: 'success', strength: 'average' }, { outcome: 'success', strength: 'poor' },
    { outcome: 'success', strength: null }, { outcome: 'failed' }, { outcome: null },
  ]

  it('has the four notes in the owner\'s order, each on its own examples', () => {
    expect(NOTE_CARDS.map(c => c.field)).toEqual(['notes_enter', 'notes_thesis_failed', 'notes_add', 'notes_trim'])
    expect(NOTE_CARDS.map(c => c.title)).toEqual(['When to enter', 'Where the thesis failed', 'Where to add', 'Where to trim'])
    expect(NOTE_CARDS.map(c => exampleCount(setups, c.outcome))).toEqual([4, 1, 1, 2])
  })

  it('says the number in the singular or the plural', () => {
    expect(NOTE_CARDS.every(c => c.one && c.examples && c.one !== c.examples)).toBe(true)
  })

  it('explains every bucket of expected against actual', () => {
    expect(BUCKETS).toEqual(['matched', 'misjudged', 'unexpected', 'unlabelled'])
    for (const name of BUCKETS) expect(BUCKET_TEXT[name].label).toBeTruthy()
    expect(BUCKET_TEXT.misjudged.feeds).toBe('Where the thesis failed')
    expect(BUCKET_TEXT.unexpected.feeds).toBe('When to enter')
  })
})

describe('the strategy trade stepper', () => {
  const row = (id: string, over: Partial<StrategyTrade> = {}): StrategyTrade => ({
    cycle_id: id, session_id: `s-${id}`, round_trip_index: 1, date: '2026-11-10', run_date: '2026-12-01', mode: 'sim', practice: false, symbol: 'NIFTY', right: null,
    direction: 'LONG', state: 'closed', entry_time: 1000, exit_time: 2000, net_pnl: 100, pnl_pct: 1, matched_as: 'both', side: 'buy', bucket: 'matched',
    expected: { category: 'Breakout', strategy: 'ORB' }, actual: { category: 'Breakout', strategy: 'ORB' }, r: 1, risk: null, ...over,
  })
  const rows = [
    row('a', { date: '2026-11-10', run_date: '2026-12-01', entry_time: 1 }),
    row('b', { date: '2026-11-12', run_date: '2026-12-01', entry_time: 2, bucket: 'misjudged', net_pnl: -300, r: -1.4, risk: { has_stop: true, flags: ['widened', 'beyond_stop'] } }),
    row('c', { date: '2026-11-11', run_date: '2026-12-05', bucket: 'unexpected', net_pnl: 50, r: 0.4, risk: { has_stop: true, flags: ['small_win_big_risk'] } }),
    row('d', { date: '2026-11-13', run_date: '2026-12-06', bucket: 'unlabelled', net_pnl: 10, r: null }),
    row('e', { date: '2026-11-14', run_date: '2026-12-06', state: 'open', net_pnl: 0, r: null }),
  ]

  it('steps newest run first by default, and leaves out the unlabelled', () => {
    expect(stepList(rows, DEFAULT_STEP_FILTER).map(r => r.cycle_id)).toEqual(['e', 'c', 'b', 'a'])
  })

  it('can order by the market day instead', () => {
    expect(stepList(rows, { ...DEFAULT_STEP_FILTER, order: 'market_date' }).map(r => r.cycle_id)).toEqual(['e', 'b', 'c', 'a'])
  })

  it('filters by bucket and by one risk flag', () => {
    expect(stepList(rows, { ...DEFAULT_STEP_FILTER, buckets: ['misjudged'] }).map(r => r.cycle_id)).toEqual(['b'])
    expect(stepList(rows, { ...DEFAULT_STEP_FILTER, buckets: BUCKETS, flag: 'small_win_big_risk' }).map(r => r.cycle_id)).toEqual(['c'])
    expect(stepList(rows, { ...DEFAULT_STEP_FILTER, buckets: BUCKETS }).map(r => r.cycle_id)).toEqual(['e', 'd', 'c', 'b', 'a'])
  })

  it('totals Realized R over the closed trades that have a stop, oldest first', () => {
    expect(cumulativeR(rows)).toEqual([1, -0.4, 0])
  })

  it('finds the leaks and puts the costliest first', () => {
    const found = leaks(rows)
    expect(found.map(l => l.key)).toEqual(['widened', 'beyond_stop', 'misjudged', 'small_win_big_risk', 'unexpected'])
    expect(found.find(l => l.key === 'misjudged')).toMatchObject({ trades: 1, net_pnl: -300, win_pct: 0 })
    expect(found.slice(0, 3).every(l => l.net_pnl === -300)).toBe(true)
    expect(found.find(l => l.key === 'unexpected')).toMatchObject({ net_pnl: 50, mean_r: 0.4 })
  })

  it('titles a step and explains a wrong guess', () => {
    expect(stepTitle(rows[1], 1, 4)).toBe('Trade 2 of 4 of this strategy · 2026-11-12 · Replay · long')
    expect(stepTitle({ ...rows[0], mode: 'real', practice: true, direction: 'SHORT', right: 'PE' }, 0, 1)).toBe('Trade 1 of 1 of this strategy · 2026-11-10 · Real (practice) · short PE')
    expect(bucketBanner(row('x'))).toBe('')
    expect(bucketBanner(rows[1])).toBe('You expected this strategy, it was Breakout · ORB.')
    expect(bucketBanner(rows[2])).toBe('It was this strategy, you expected Breakout · ORB.')
    expect(bucketBanner({ ...rows[2], bucket: 'unlabelled' })).toMatch(/not labelled yet/)
  })
})

describe('the filters of Measure and Improve', () => {
  it('writes the same filters one way, so staged choices compare equal to what is applied', () => {
    expect(filtersEqual({}, { include_practice: true, session_types: [] })).toBe(true)
    expect(filtersEqual({ session_types: ['paper', 'real'] }, { session_types: ['real', 'paper'] })).toBe(true)
    expect(filtersEqual({ session_types: ['real', 'paper', 'stepwise', 'sim'] }, {})).toBe(true) // every kind is no filter
    expect(filtersEqual({ created_from: '' }, {})).toBe(true)
    expect(filtersEqual({ include_practice: false }, {})).toBe(false)
    expect(filtersEqual({ side: 'buy' }, { side: 'sell' })).toBe(false)
    expect(filtersEqual({ created_to: '2026-12-01' }, {})).toBe(false)
    expect(cleanFilters({ session_types: ['sim', 'real'], created_from: '2026-12-01', include_practice: true })).toEqual({ session_types: ['real', 'sim'], created_from: '2026-12-01' })
  })
  it('refuses a start date after the end date before asking the server', () => {
    expect(filterProblem({ created_from: '2026-12-10', created_to: '2026-12-01' })).toMatch(/after the end date/)
    expect(filterProblem({ created_from: '2026-12-01', created_to: '2026-12-01' })).toBeNull()
    expect(filterProblem({ created_from: '2026-12-10' })).toBeNull()
  })
  it('says what the numbers are made of', () => {
    expect(filterSummary({}, 42)).toBe('Showing 42 trades · all session types')
    expect(filterSummary({}, 1)).toBe('Showing 1 trade · all session types')
    expect(filterSummary({ session_types: ['paper', 'real'], created_from: '2026-12-01', created_to: '2026-12-10', side: 'buy', include_practice: false }, 12))
      .toBe('Showing 12 trades · Real + Paper · sessions run 2026-12-01 to 2026-12-10 · Buy side · without practice runs')
    expect(filterSummary({ created_from: '2026-12-01' }, 6)).toBe('Showing 6 trades · all session types · sessions run from 2026-12-01')
    expect(filterSummary({ created_to: '2026-12-01', session_types: ['sim'], side: 'sell' }, 0)).toBe('Showing 0 trades · Replay · sessions run up to 2026-12-01 · Sell side')
  })
})
