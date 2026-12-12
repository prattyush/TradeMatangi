import type { DayNotesRequest } from '../notes/source'
import type { CardRef, CardThemes, ReviewDays, ReviewSource, Theme } from './types'

const q = encodeURIComponent

/** A card as the server sent it, with every field present (an answer without them is an empty card, never a crash). */
const normalise = (ref: CardRef, body: Partial<CardThemes> | null | undefined): CardThemes => ({
  ...ref, day: Array.isArray(body?.day) ? body.day : [], auto: Array.isArray(body?.auto) ? body.auto : [], details: body?.details ?? {},
  suppressed: Array.isArray(body?.suppressed) ? body.suppressed : [], trades: body?.trades ?? {},
})

/** The Review themes over any transport (the website's fetch, the desktop's analysis command): exact paths, GET and POST only. */
export function createReviewSource(request: DayNotesRequest): ReviewSource {
  const cardQuery = (ref: CardRef) => `date=${q(ref.date)}&mode=${q(ref.mode)}&symbol=${q(ref.symbol)}`
  return {
    themes: async (includeArchived = true) => { const body = await request<{ themes?: Theme[] }>(`review/themes?include_archived=${includeArchived}`, 'GET'); return Array.isArray(body?.themes) ? body.themes : [] },
    createTheme: name => request<Theme>('review/themes', 'POST', { name }),
    card: async ref => normalise(ref, await request<Partial<CardThemes>>(`review/card?${cardQuery(ref)}`, 'GET')),
    cards: async (start, end) => {
      const query = [start ? `start_date=${q(start)}` : '', end ? `end_date=${q(end)}` : ''].filter(Boolean).join('&')
      const body = await request<{ cards?: CardThemes[] }>(`review/cards${query ? `?${query}` : ''}`, 'GET')
      return Array.isArray(body?.cards) ? body.cards : []
    },
    days: async query => {
      const parts = [`themes=${query.themes.map(q).join(',')}`, `match=${q(query.match)}`, ...(['start_date', 'end_date', 'mode', 'symbol'] as const).filter(key => query[key]).map(key => `${key}=${q(query[key]!)}`)]
      const body = await request<Partial<ReviewDays>>(`review/days?${parts.join('&')}`, 'GET')
      return { days: Array.isArray(body?.days) ? body.days : [], total: body?.total ?? 0, truncated: Boolean(body?.truncated), missing: body?.missing ?? 0 }
    },
    changeDay: async (ref, add, remove) => normalise(ref, await request<Partial<CardThemes>>('review/day', 'POST', { ...ref, add, remove })),
    changeTrades: async (ref, trades, add, remove) => normalise(ref, await request<Partial<CardThemes>>('review/trades', 'POST', { ...ref, trades, add, remove })),
  }
}
