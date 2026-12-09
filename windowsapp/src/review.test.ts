import { describe, expect, it, vi } from 'vitest'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createReviewSource } from '../../shared/analysis/review/source'
import { addable, cardKey, cardOf, findByName, themeName, tripThemeKey } from '../../shared/analysis/review/model'
import type { Theme } from '../../shared/analysis/review/types'

const theme = (id: string, name: string, extra: Partial<Theme> = {}): Theme => ({ theme_id: id, name, status: 'active', system: false, days: 0, trades: 0, ...extra })
const themes = [theme('sys:crossed_ban', 'Crossed the BAN limit', { system: true }), theme('a', 'Chased'), theme('b', 'Old idea', { status: 'archived' })]
const ref = { date: '2026-12-01', mode: 'paper' as const, symbol: 'NIFTY' }

describe('Review themes source', () => {
  it('uses exact paths with GET and POST only', async () => {
    const request = vi.fn(async (path: string) => (path.startsWith('review/themes') ? { themes: [] } : path.startsWith('review/cards') ? { cards: [] } : {}))
    const source = createReviewSource(request as never)
    await source.themes(false); await source.cards('2026-12-01', '2026-12-09'); await source.cards(); await source.card({ ...ref, symbol: 'BANK NIFTY' })
    await source.createTheme('x'); await source.changeDay(ref, ['a'], []); await source.changeTrades(ref, [{ session_id: 's1', round_trip_index: 2 }], ['a'], ['b'])
    expect(request.mock.calls.map(([path, method, body]) => [path, method ?? 'GET', body])).toEqual([
      ['review/themes?include_archived=false', 'GET', undefined],
      ['review/cards?start_date=2026-12-01&end_date=2026-12-09', 'GET', undefined],
      ['review/cards', 'GET', undefined],
      ['review/card?date=2026-12-01&mode=paper&symbol=BANK%20NIFTY', 'GET', undefined],
      ['review/themes', 'POST', { name: 'x' }],
      ['review/day', 'POST', { ...ref, add: ['a'], remove: [] }],
      ['review/trades', 'POST', { ...ref, trades: [{ session_id: 's1', round_trip_index: 2 }], add: ['a'], remove: ['b'] }],
    ])
  })

  it('asks for the days of the chosen themes with Any or All and the filters, and reads a bare answer as empty', async () => {
    const request = vi.fn(async () => ({}))
    const source = createReviewSource(request as never)
    expect(await source.days({ themes: ['a', 'sys:crossed_ban'], match: 'all', start_date: '2026-12-01', mode: 'paper', symbol: 'NIFTY' })).toEqual({ days: [], total: 0, truncated: false, missing: 0 })
    await source.days({ themes: ['a'], match: 'any' })
    expect(request.mock.calls.map(([path, method]) => [path, method ?? 'GET'])).toEqual([
      ['review/days?themes=a,sys%3Acrossed_ban&match=all&start_date=2026-12-01&mode=paper&symbol=NIFTY', 'GET'],
      ['review/days?themes=a&match=any', 'GET'],
    ])
  })

  it('turns an answer without the expected fields into empty lists and an empty card', async () => {
    const source = createReviewSource((async () => ({})) as never)
    expect(await source.themes()).toEqual([])
    expect(await source.cards()).toEqual([])
    expect(await source.card(ref)).toEqual({ ...ref, day: [], auto: [], details: {}, suppressed: [], trades: {} })
    expect((await source.changeDay(ref, ['a'], [])).day).toEqual([])
  })
})

describe('Review themes model', () => {
  it('offers active themes that are not taken, system ones only for a day', () => {
    expect(addable(themes, new Set(), true).map(t => t.theme_id)).toEqual(['sys:crossed_ban', 'a'])
    expect(addable(themes, new Set(), false).map(t => t.theme_id)).toEqual(['a'])
    expect(addable(themes, new Set(['a']), true).map(t => t.theme_id)).toEqual(['sys:crossed_ban'])
  })

  it('finds a theme by name ignoring case and spaces, and never an archived one', () => {
    expect(findByName(themes, '  chased ')?.theme_id).toBe('a')
    expect(findByName(themes, 'crossed  the ban limit')?.theme_id).toBe('sys:crossed_ban')
    expect(findByName(themes, 'old idea')).toBeUndefined()
    expect(findByName(themes, '   ')).toBeUndefined()
  })

  it('names, keys and cards', () => {
    expect(themeName(themes, 'a')).toBe('Chased')
    expect(themeName(themes, 'gone')).toBe('gone')
    expect(tripThemeKey('s1', 3)).toBe('s1#3')
    expect(cardKey(ref)).toBe('2026-12-01|paper|NIFTY')
    const stored = { ...ref, day: ['a'], auto: [], details: {}, suppressed: [], trades: {} }
    expect(cardOf([stored], ref)).toBe(stored)
    expect(cardOf([stored], { ...ref, mode: 'real' }).day).toEqual([])
  })
})

describe('Review in the hosts', () => {
  const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
  it('the Windows app gives the source and a Review view beside Summary; the phone gives none', () => {
    const desktop = read('./DesktopAnalysis.tsx')
    expect(desktop).toContain('createReviewSource(notesRequest)')
    expect(desktop).toContain("'Sessions' | 'Stats' | 'Summary' | 'Review'")
    expect(desktop).toContain('reviewVisited &&')
    expect(desktop).toContain('<ReviewView />')
    const sources = (dir: string): string[] => readdirSync(dir).flatMap(name => { const path = join(dir, name); return statSync(path).isDirectory() ? sources(path) : /\.tsx?$/.test(name) ? [path] : [] })
    const phone = sources(fileURLToPath(new URL('../../mobile/src', import.meta.url)))
    expect(phone.filter(file => /createReviewSource|environment\.review|\breview:/.test(readFileSync(file, 'utf8')))).toEqual([])
  })
  it('the website offers Review beside Summary only when the host gives the source', () => {
    expect(read('../../shared/analysis/TradeAnalysis.tsx')).toContain('environment.review && <button')
    expect(read('../../frontend/src/services/analysisEnvironment.tsx')).toContain('createReviewSource(notesRequest)')
  })
})
