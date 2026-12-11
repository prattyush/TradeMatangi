import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { filterSetups, keepPosition, NO_VIEW_FILTERS, setupId, toDiveSetup, viewFiltersActive, viewSymbols, withSetups } from '../../../../shared/deepdive/model'
import type { DeepDiveSetup, DeepDiveTag, Dive } from '../../../../shared/deepdive/types'
import { AnalysisProvider } from '../../../../shared/analysis/environment'
import DeepDiveView from '../../../../shared/deepdive/ui/DeepDiveView'
import DiveHome from '../../../../shared/deepdive/ui/DiveHome'
import { WithHost, stubHost } from './testHost'

const tag = (id: string, name: string, status: 'active' | 'archived' = 'active'): DeepDiveTag => ({ tag_id: id, name, status, sort_order: 0, created_at: '', archived_at: null })
const day = (date: string, side: 'buy' | 'sell', tag_values: Record<string, boolean>, extra: Partial<DeepDiveSetup> = {}): DeepDiveSetup => ({
  category: 'Breakout', strategy: 'ORB', symbol: 'NIFTY', date, side, strike_ce: null, strike_pe: null, strike_mode: null, interval_minutes: 3,
  annotations: [], outcome: null, tag_values, notes: '', created_at: '', updated_at: '', ...extra,
})
const tags = [tag('t1', 'Second leg'), tag('t2', 'Double top'), tag('old', 'Retired', 'archived')]
const build = (setups: DeepDiveSetup[]): Dive => withSetups({
  category: 'Breakout', strategy: 'ORB', owner_id: 'u', can_edit: true, setups: [], tags, incomplete_days: 0, unmarked_total: 0,
}, setups.map(s => toDiveSetup(s, tags)))

const setups = [
  day('2026-10-06', 'buy', { t1: true, t2: false }, { outcome: 'success', strength: 'ideal', notes: 'clean break' }),
  day('2026-10-06', 'buy', { t1: false }, { setup_no: 2, outcome: 'failed' }),
  day('2026-10-07', 'sell', { t1: true, t2: true }, { outcome: 'success', strength: 'poor' }),
  day('2026-10-08', 'buy', {}, { symbol: 'BSESEN' }),
]

describe('View filters', () => {
  const ids = (list: DeepDiveSetup[]) => list.map(setupId)

  it('keeps everything with no filter and says when one is on', () => {
    expect(filterSetups(setups, NO_VIEW_FILTERS)).toHaveLength(4)
    expect(viewFiltersActive(NO_VIEW_FILTERS)).toBe(false)
    expect(viewFiltersActive({ ...NO_VIEW_FILTERS, side: 'buy' })).toBe(true)
    expect(viewFiltersActive({ ...NO_VIEW_FILTERS, tagId: 't1' })).toBe(true)
  })

  it('filters by side and symbol', () => {
    expect(ids(filterSetups(setups, { ...NO_VIEW_FILTERS, side: 'sell' }))).toEqual(['2026-10-07|NIFTY|sell'])
    expect(ids(filterSetups(setups, { ...NO_VIEW_FILTERS, symbol: 'BSESEN' }))).toEqual(['2026-10-08|BSESEN|buy'])
    expect(viewSymbols(setups)).toEqual(['BSESEN', 'NIFTY'])
  })

  it('filters by outcome and grade', () => {
    const outcome = (value: Parameters<typeof filterSetups>[1]['outcome']) => ids(filterSetups(setups, { ...NO_VIEW_FILTERS, outcome: value }))
    expect(outcome('success')).toEqual(['2026-10-06|NIFTY|buy', '2026-10-07|NIFTY|sell'])
    expect(outcome('ideal')).toEqual(['2026-10-06|NIFTY|buy'])
    expect(outcome('poor')).toEqual(['2026-10-07|NIFTY|sell'])
    expect(outcome('average')).toEqual([])
    expect(outcome('failed')).toEqual(['2026-10-06|NIFTY|buy|2'])
    expect(outcome('open')).toEqual(['2026-10-08|BSESEN|buy'])
    // Average or poor (the Playbook's "Where to trim" examples): poor here, and an average would join it.
    expect(outcome('average_poor')).toEqual(['2026-10-07|NIFTY|sell'])
  })

  it('filters by one tag being valid, not valid or not marked', () => {
    const byTag = (tagValue: 'valid' | 'not_valid' | 'unmarked') => ids(filterSetups(setups, { ...NO_VIEW_FILTERS, tagId: 't2', tagValue }))
    expect(byTag('valid')).toEqual(['2026-10-07|NIFTY|sell'])
    expect(byTag('not_valid')).toEqual(['2026-10-06|NIFTY|buy'])
    expect(byTag('unmarked')).toEqual(['2026-10-06|NIFTY|buy|2', '2026-10-08|BSESEN|buy'])
  })

  it('combines filters', () => {
    expect(ids(filterSetups(setups, { ...NO_VIEW_FILTERS, side: 'buy', tagId: 't1', tagValue: 'valid', outcome: 'success' }))).toEqual(['2026-10-06|NIFTY|buy'])
  })

  it('stays on the same setup when the list changes, else the nearest one', () => {
    const second = setups[1]
    expect(keepPosition(second, [setups[0], second], 0)).toBe(1)
    expect(keepPosition(setups[3], [setups[0], setups[1]], 5)).toBe(1)
    expect(keepPosition(setups[3], [], 3)).toBe(0)
    expect(keepPosition(null, [setups[0], setups[1]], 0)).toBe(0)
  })
})

describe('DeepDiveView', () => {
  const render = (dive: Dive) => renderToStaticMarkup(<AnalysisProvider value={{} as never}><WithHost><DeepDiveView dive={dive} /></WithHost></AnalysisProvider>)

  it('shows the first setup with its tag choices beside the strategy-wide percentages, and no edit control', () => {
    const html = render(build(setups))
    expect(html).toContain('Buy setup')
    expect(html).toContain('clean break') // notes are shown
    expect(html).toContain('Ideal') // the grade
    // Second leg: Valid on this setup; over the strategy 2 valid of 3 marked (66.7%).
    const row = html.split('<li ').find(part => part.startsWith('data-state') && part.includes('Second leg')) ?? ''
    expect(row).toContain('Valid')
    expect(row).toContain('66.7%')
    expect(row).toContain('n=3')
    expect(html).not.toContain('Retired') // an archived tag is left out
    expect(html).not.toContain('<textarea')
    expect(html).not.toMatch(/>Valid<\/button>|>Failed<\/button>|Clear marks|Undo/)
    expect(html).toContain('aria-label="Previous day"')
    expect(html).toContain('aria-label="Next day"')
  })

  it('offers the filters, with the symbol filter only when there are several symbols', () => {
    const html = render(build(setups))
    for (const name of ['Side', 'Outcome', 'Tag', 'Symbol']) expect(html).toContain(`aria-label="${name}"`)
    expect(html).not.toContain('aria-label="Tag value"') // only once a tag is chosen
    expect(render(build(setups.slice(0, 3)))).not.toContain('aria-label="Symbol"')
  })

  it('says so when nothing is marked', () => {
    expect(render(build([]))).toContain('nothing to look at')
  })
})

describe('DiveHome View button', () => {
  it('has no View button unless the host screen supports it', async () => {
    const api = { listDives: async () => [] } as never
    expect(renderToStaticMarkup(<WithHost host={stubHost({ api })}><DiveHome loading={false} error={null} onOpen={vi.fn()} onView={vi.fn()} /></WithHost>)).toContain('Start a deep dive')
  })
})
