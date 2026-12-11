import type { RiskBlock } from './performance'
import { riskChips } from './riskText'
import './riskChips.css'

/** The Risk : Reward chips of one round trip. Renders nothing when the server sent no risk block. */
export default function RiskChips({ risk, className = '' }: { risk?: RiskBlock | null; className?: string }) {
  const chips = riskChips(risk)
  if (!chips.length) return null
  return (
    <span className={`rr-chips ${className}`} aria-label="Risk reward">
      {chips.map(chip => (
        <span key={chip.key} className={`rr-chip ${chip.tone}`} title={chip.title}>{chip.text}</span>
      ))}
    </span>
  )
}
