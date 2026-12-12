import { useCallback, useEffect, useRef, useState } from 'react'
import { useAnalysisEnvironment } from '../environment'
import { EMPTY_CARD, findByName, tripRef } from './model'
import type { CardRef, CardThemes, Theme, TripRef } from './types'

export interface CardThemesApi {
  /** False until the themes and the card have loaded (or when the host has no Review source). */
  ready: boolean
  themes: Theme[]
  card: CardThemes
  error: string
  busy: boolean
  /** Add a theme to the whole day: an existing theme's name, or a new name (the theme is created first). */
  addToDay(text: string): Promise<void>
  removeFromDay(id: string): Promise<void>
  addToTrips(trips: TripRef[], text: string): Promise<void>
  removeFromTrips(trips: TripRef[], id: string): Promise<void>
  reload(): Promise<void>
}

const NONE = { ready: false, themes: [] as Theme[], card: null as unknown as CardThemes, error: '', busy: false }

/**
 * The themes of one day card and the actions that change them. Every change goes to the server first and the card is replaced by what
 * the server answers, so what is shown is what is stored. `ref` null (no Review source on the host, or a card without themes) loads nothing.
 */
export function useCardThemes(ref: CardRef | null, onChanged?: () => void): CardThemesApi {
  const source = useAnalysisEnvironment().review
  const key = ref ? `${ref.date}|${ref.mode}|${ref.symbol}` : ''
  const [state, setState] = useState(NONE)
  const live = useRef(true)
  const refKey = useRef(key)
  refKey.current = key
  const refValue = useRef(ref)
  refValue.current = ref
  useEffect(() => { live.current = true; return () => { live.current = false } }, [])

  const load = useCallback(async () => {
    const current = refValue.current
    if (!source || !current) { setState(NONE); return }
    const wanted = refKey.current
    try {
      const [themes, card] = await Promise.all([source.themes(true), source.card(current)])
      if (live.current && wanted === refKey.current) setState(s => ({ ...s, ready: true, themes, card, error: '' }))
    } catch (cause) {
      if (live.current && wanted === refKey.current) setState(s => ({ ...s, ready: false, error: cause instanceof Error ? cause.message : String(cause) }))
    }
  }, [source])
  useEffect(() => { setState(NONE); void load() }, [key, load])

  const run = useCallback(async (work: (current: CardRef) => Promise<CardThemes | void>) => {
    const current = refValue.current
    if (!source || !current) return
    setState(s => ({ ...s, busy: true, error: '' }))
    try {
      const card = await work(current)
      if (live.current && refKey.current === `${current.date}|${current.mode}|${current.symbol}`) setState(s => ({ ...s, busy: false, ...(card ? { card } : {}) }))
      onChanged?.()
    } catch (cause) {
      if (live.current) setState(s => ({ ...s, busy: false, error: cause instanceof Error ? cause.message : String(cause) }))
    }
  }, [source, onChanged])

  /** The id of the theme called `text`, creating it when there is none. */
  const resolve = useCallback(async (text: string): Promise<string | null> => {
    const name = text.trim()
    if (!source || !name) return null
    const known = findByName(state.themes, name)
    if (known) return known.theme_id
    const created = await source.createTheme(name)
    if (live.current) setState(s => ({ ...s, themes: [...s.themes, created] }))
    return created.theme_id
  }, [source, state.themes])

  return {
    ready: Boolean(source && ref) && state.ready, themes: state.themes, card: state.card ?? (ref ? EMPTY_CARD(ref) : (null as unknown as CardThemes)),
    error: state.error, busy: state.busy,
    addToDay: text => run(async current => { const id = await resolve(text); return id ? source!.changeDay(current, [id], []) : undefined }),
    removeFromDay: id => run(current => source!.changeDay(current, [], [id])),
    addToTrips: (trips, text) => run(async current => { const id = await resolve(text); return id && trips.length ? source!.changeTrades(current, trips, [id], []) : undefined }),
    removeFromTrips: (trips, id) => run(current => source!.changeTrades(current, trips, [], [id])),
    reload: load,
  }
}

export { tripRef }
