import { useCallback, useEffect, useMemo, useState } from 'react'
import { useAnalysisEnvironment } from '../environment'
import { cardKey, themeName } from './model'
import type { CardRef, CardThemes, Theme } from './types'

/**
 * The theme names shown on the Analysis day cards: one read of every card with a theme in the list's date range, and the themes' names.
 * Nothing here is required: without a Review source, or when a read fails, the cards simply show no chips.
 */
export function useReviewIndex(start: string | undefined, end: string | undefined, refreshKey: unknown) {
  const source = useAnalysisEnvironment().review
  const [themes, setThemes] = useState<Theme[]>([])
  const [cards, setCards] = useState<CardThemes[]>([])
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!source) { setThemes([]); setCards([]); return }
    let live = true
    Promise.all([source.themes(true), source.cards(start || undefined, end || undefined)])
      .then(([t, c]) => { if (live) { setThemes(t); setCards(c) } })
      .catch(() => { if (live) { setThemes([]); setCards([]) } })
    return () => { live = false }
  }, [source, start, end, refreshKey, revision])
  const byKey = useMemo(() => new Map(cards.map(card => [cardKey(card), card])), [cards])
  /** The names of the day themes of a card, system ones first. */
  const namesOf = useCallback((ref: CardRef): string[] => (byKey.get(cardKey(ref))?.day ?? []).slice().sort((a, b) => Number(b.startsWith('sys:')) - Number(a.startsWith('sys:')) || a.localeCompare(b)).map(id => themeName(themes, id)), [byKey, themes])
  return { namesOf, reload: useCallback(() => setRevision(value => value + 1), []) }
}
