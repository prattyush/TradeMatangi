import { useCallback, useState } from 'react'
import type { ChartLayout } from './inDepthModel'

/** The Deep Dive in-depth step keeps its own choice. */
export const DEEPDIVE_LAYOUT_KEY = 'tm.deepdive.chartLayout'
/** The Pattern Library screens that show an underlying and a contract chart (From your trades, Practice review, Annotate, Saved charts) share one choice. */
export const PATTERN_LAYOUT_KEY = 'tm.patterns.chartLayout'

const read = (key: string, fallback: ChartLayout): ChartLayout => {
  try {
    const stored = localStorage.getItem(key)
    return stored === 'side' || stored === 'stacked' ? stored : fallback
  } catch { return fallback }
}

/**
 * A chart layout (stacked, or the two charts side by side), remembered in this browser. `fallback` is what the screen shows until the user
 * has chosen, so each screen keeps its own look; once chosen it stays as chosen.
 */
export function useChartLayout(fallback: ChartLayout = 'stacked', key: string = DEEPDIVE_LAYOUT_KEY) {
  const [layout, setLayout] = useState<ChartLayout>(() => read(key, fallback))
  const choose = useCallback((next: ChartLayout) => {
    setLayout(next)
    try { localStorage.setItem(key, next) } catch { /* the choice just is not remembered */ }
  }, [key])
  return [layout, choose] as const
}

/** The layout of the Pattern Library's two-chart screens; `fallback` is the screen's look before the user chooses. */
export const usePatternChartLayout = (fallback: ChartLayout) => useChartLayout(fallback, PATTERN_LAYOUT_KEY)
