import type { CardRef, CardThemes, Theme, TripRef } from './types'

export const tripThemeKey = (sessionId: string, index: number) => `${sessionId}#${index}`
export const cardKey = (ref: CardRef) => `${ref.date}|${ref.mode}|${ref.symbol}`

/** The themes that can be added: active ones, the system themes only where `system` (a day), not already in `taken`. */
export function addable(themes: readonly Theme[], taken: ReadonlySet<string>, system: boolean): Theme[] {
  return themes.filter(theme => theme.status === 'active' && (system || !theme.system) && !taken.has(theme.theme_id))
}

/** The theme whose name is `text` (any case, extra spaces ignored), or undefined. */
export function findByName(themes: readonly Theme[], text: string): Theme | undefined {
  const folded = text.trim().replace(/\s+/g, ' ').toLowerCase()
  return folded ? themes.find(theme => theme.status === 'active' && theme.name.toLowerCase() === folded) : undefined
}

/** A theme's name for a chip; an id that is not in the list (an older one) shows as it is. */
export function themeName(themes: readonly Theme[], id: string): string {
  return themes.find(theme => theme.theme_id === id)?.name ?? id
}

export const EMPTY_CARD = (ref: CardRef): CardThemes => ({ ...ref, day: [], auto: [], details: {}, suppressed: [], trades: {} })

export const tripRef = (sessionId: string, index: number): TripRef => ({ session_id: sessionId, round_trip_index: index })

/** The card of a list for `ref`, or an empty one. */
export const cardOf = (cards: readonly CardThemes[], ref: CardRef): CardThemes => cards.find(card => cardKey(card) === cardKey(ref)) ?? EMPTY_CARD(ref)
