import type { ChartLayout } from './inDepthModel'
import './deepdive.css'

/** "Charts: Stacked | Side by side" for a screen that shows two charts (an underlying and a contract). */
export function ChartLayoutSwitch({ layout, onChange }: { layout: ChartLayout; onChange: (next: ChartLayout) => void }) {
  return <span className="dd-layout" role="group" aria-label="Chart layout">
    <span className="pl-muted">Charts:</span>
    <button aria-pressed={layout === 'stacked'} onClick={() => onChange('stacked')} title="The underlying above the contract chart">Stacked</button>
    <button aria-pressed={layout === 'side'} onClick={() => onChange('side')} title="The underlying and the contract chart next to each other">Side by side</button>
  </span>
}
