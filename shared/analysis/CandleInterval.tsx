import { useAnalysisEnvironment } from './environment'
import { DAY, intervalLabel, WEEK } from '../charts/chartInterval'
export const ANALYSIS_INTERVALS = [1, 3, 5, 10, 15, 30, 60] as const
/**
 * `onCoarse` makes the list end with Day and Week: those are this chart's own choice (`coarse`), the minute choices stay the shared
 * environment value and clear it.
 */
export function CandleInterval({ coarse = null, onCoarse, coarseOnly = false }: { coarse?: number | null; onCoarse?: (interval: number | null) => void; coarseOnly?: boolean } = {}) {
  const { intervalMinutes = 3, setIntervalMinutes } = useAnalysisEnvironment()
  // `coarseOnly` (the trading charts' History view): Day and Week alone, so the shared minute interval is never touched from there.
  const choices: number[] = coarseOnly ? [DAY, WEEK] : onCoarse ? [...ANALYSIS_INTERVALS, DAY, WEEK] : [...ANALYSIS_INTERVALS]
  const change = (value: number) => {
    if (value >= DAY) { onCoarse?.(value); return }
    onCoarse?.(null)
    setIntervalMinutes?.(value)
  }
  return <select aria-label="Candle interval" title="Candle interval" value={coarse ?? (coarseOnly ? DAY : intervalMinutes)} onChange={event => change(Number(event.target.value))} style={{background:'#161b22',color:'#e6edf3',border:'1px solid #30363d',borderRadius:4,fontSize:11,padding:'3px 5px'}}>
    {choices.map(value => <option key={value} value={value}>{intervalLabel(value)}</option>)}
  </select>
}
