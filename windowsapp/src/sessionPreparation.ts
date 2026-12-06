export interface PreparationTile {
  id: string; kind: 'spot' | 'option'; symbol: string; interval: string; tradingDate: string; expiry: string; strike: string; right: string
  selection_mode?: 'manual' | 'max_price'; max_price?: number | null
}
export interface PreparedSession {
  version: number; date: string; reference_time: string
  panes: Array<{ pane: PreparationTile; availability: 'available' | 'waiting' | 'unavailable' | 'error'; reason: string | null; premium: number | null; premium_above_cap?: boolean }>
}
export function retainedPanes(result: PreparedSession): PreparationTile[] {
  if (!Array.isArray(result.panes)) throw new Error('Update the backend to support desktop session preparation')
  const failed = result.panes.find(item => item.availability === 'error')
  if (failed) throw new Error(`${failed.pane.symbol}: ${failed.reason ?? 'Provider unavailable; retry'}`)
  const tiles = result.panes.filter(item => item.availability === 'available' || item.availability === 'waiting').map(item => item.pane)
  if (!tiles.length) throw new Error(result.panes.map(item => item.reason).filter(Boolean).join('; ') || 'No valid charts remain; choose another date or instrument')
  return tiles
}
/** Panes whose Max Price search found no strike at or below the cap, so the closest strike was chosen: one line each for the notice. */
export function aboveCapNotices(result: PreparedSession): string[] {
  return (Array.isArray(result.panes) ? result.panes : [])
    .filter(item => item.premium_above_cap && item.premium != null)
    .map(item => `Max Price ${item.pane.right}: no strike at or below ${item.pane.max_price}; using the closest, ${item.pane.strike} at ${item.premium}.`)
}
export const compactLayout = (count: number) => (['1', '2-side', '3-wide-top', '4-grid', '5-equal'] as const)[Math.max(0, Math.min(4, count - 1))]
