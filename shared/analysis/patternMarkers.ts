import type { PatternAnnotation, TopPatterns } from './api'
interface PatternMarker { time: number; position: 'aboveBar' | 'belowBar'; color: string; shape: 'arrowUp' | 'arrowDown'; text: string; size: number }

export const MARKER_COLORS: Record<string, { color: string; shape: 'arrowUp' | 'arrowDown' }> = {
  'entry-underlying': { color: '#3b82f6', shape: 'arrowUp' },
  'exit-underlying':  { color: '#f97316', shape: 'arrowDown' },
  'entry-CE':         { color: '#22c55e', shape: 'arrowUp' },
  'exit-CE':          { color: '#ef4444', shape: 'arrowDown' },
  'entry-PE':         { color: '#14b8a6', shape: 'arrowUp' },
  'exit-PE':          { color: '#7c3aed', shape: 'arrowDown' },
}

/** The colour of a mark that is an actual order, not a marked pattern. */
export const TRADED_MARK_COLOR = '#d29922'

/**
 * Where a mark of a real order (`source: 'traded'`) is drawn: at the price it was filled, not on the bar's low or high. A BUY's arrow
 * sits below that price and points up at it, a SELL's sits above and points down at it. Both chart renderers use this.
 */
export function tradedPlacement(mark: Pick<PatternAnnotation, 'action' | 'type' | 'price' | 'text'>) {
  const buy = mark.action === 'BUY'
  return { price: mark.price, position: buy ? 'belowBar' as const : 'aboveBar' as const, shape: buy ? 'arrowUp' as const : 'arrowDown' as const, color: TRADED_MARK_COLOR, text: mark.text || `${mark.action ?? mark.type}` }
}

/** The line from a trade's entry fill to its exit fill, for each trade whose marks include both (`traded:<session>:<index>:entry|exit`). */
export function tradedSegments(marks: readonly Pick<PatternAnnotation, 'id' | 'time' | 'price' | 'type' | 'source'>[]): Array<{ id: string; from: { time: number; price: number }; to: { time: number; price: number } }> {
  const byTrade = new Map<string, { entry?: { time: number; price: number }; exit?: { time: number; price: number } }>()
  for (const m of marks) {
    if (m.source !== 'traded' || (m.type !== 'entry' && m.type !== 'exit')) continue
    const trade = m.id.replace(/:(entry|exit)$/, '')
    byTrade.set(trade, { ...byTrade.get(trade), [m.type]: { time: m.time, price: m.price } })
  }
  return [...byTrade].flatMap(([id, legs]) => (legs.entry && legs.exit ? [{ id, from: legs.entry, to: legs.exit }] : []))
}

export function markerKey(type: string, instrument: string) { return `${type}-${instrument}` }

export function patternIdentity(ann: { strategy_name: string; category?: string }): string {
  return `${ann.strategy_name}::${ann.category || ''}`
}

export function rankingForIdentity(topPatterns: TopPatterns | undefined, identity: string): 'top_1' | 'top_2' | 'bottom_1' | null {
  if (!topPatterns) return null
  for (const rank of ['top_1', 'top_2', 'bottom_1'] as const) {
    const tp = topPatterns[rank]
    if (tp && `${tp.strategy_name}::${tp.category}` === identity) return rank
  }
  return null
}

export const TOP_RANK_STYLE: Record<string, { color: string; badge: string }> = {
  top_1: { color: '#FFD700', badge: '🥇' },
  top_2: { color: '#C0C0C0', badge: '🥈' },
  bottom_1: { color: '#ff4444', badge: '❌' },
}

export function buildMarkers(
  annotations: PatternAnnotation[],
  activeStrategy: string | null,
  activeCategory: string | null,
  topPatterns?: TopPatterns,
  riskRewardRatios?: Record<string, string>,
): PatternMarker[] {
  return annotations
    .slice()
    .sort((a, b) => a.time - b.time)
    .map(ann => {
      // Phase 26: a mark drawn from an order the user really placed. Gold, with the order in the text, so it cannot be taken for
      // an ideal pattern mark (and it never dims: it is always the trade being looked at).
      if (ann.source === 'traded') {
        const buy = ann.action === 'BUY'
        return { time: ann.time, position: buy ? 'belowBar' : 'aboveBar', color: TRADED_MARK_COLOR, shape: buy ? 'arrowUp' : 'arrowDown', text: `⚑ ${ann.action ?? ann.type}`, size: 2 } as PatternMarker
      }
      const cfg = MARKER_COLORS[markerKey(ann.type, ann.instrument)] ?? { color: '#8b949e', shape: 'arrowUp' as const }
      const matchedStrategy = activeStrategy === null || ann.strategy_name === activeStrategy
      const matchedCategory = activeCategory === null || ann.category === activeCategory
      const dimmed = !matchedStrategy || !matchedCategory

      const rank = rankingForIdentity(topPatterns, patternIdentity(ann))
      const rankStyle = rank ? TOP_RANK_STYLE[rank] : null

      const rr = riskRewardRatios?.[`${ann.category || ''}::${ann.strategy_name}`]

      const displayText = dimmed
        ? ''
        : [
            rr ? `(1:${rr}) ` : '',
            rankStyle ? rankStyle.badge : '',
            ann.category ? ann.category.slice(0, 5) + '/' : '',
            ann.strategy_name.slice(0, 10),
          ].join('')

      return {
        time: ann.time,
        position: ann.type === 'entry' ? 'belowBar' : 'aboveBar',
        color: dimmed ? '#3d4450' : rankStyle ? rankStyle.color : cfg.color,
        shape: cfg.shape,
        text: displayText,
        size: rankStyle ? 3 : dimmed ? 1 : 2,
      } as PatternMarker
    })
}

export function cleanTopPatterns(tp: TopPatterns): TopPatterns {
  const cleaned: TopPatterns = {}
  for (const rank of ['top_1', 'top_2', 'bottom_1'] as const) {
    const item = tp[rank]
    if (item) cleaned[rank] = { strategy_name: item.strategy_name, category: item.category }
  }
  return cleaned
}
