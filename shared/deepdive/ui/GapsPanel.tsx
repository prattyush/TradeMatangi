import { formatDay, gaps, setupId, sideLabel } from '../model'
import type { DeepDiveTag, DiveSetup } from '../types'

interface Props { setups: DiveSetup[]; tags: DeepDiveTag[]; onJump: (index: number) => void }

/**
 * Every day that still has open work, with what: tags nobody has marked (a tag added late shows up on all earlier days) and a
 * success whose Risk : Reward has not been chosen. Both are treated the same way.
 */
export default function GapsPanel({ setups, tags, onJump }: Props) {
  const list = gaps(setups, tags)
  if (!list.length) return <p className="pl-ok" role="status">Every tag and Risk : Reward is marked on every day.</p>
  return <div className="dd-gaps">
    <h4>Needs marking ({list.length} {list.length === 1 ? 'day' : 'days'})</h4>
    <ul>{list.map(gap => <li key={gap.id}>
      <button onClick={() => onJump(setups.findIndex(s => setupId(s) === gap.id))}>
        {formatDay(gap.date)} · {sideLabel(gap.side)}{gap.setup_no > 1 ? ` ${gap.setup_no}` : ''}
      </button>
      <span className="pl-muted">{[gap.missing ? `${gap.missing} ${gap.missing === 1 ? 'tag' : 'tags'}` : '', gap.riskRatio ? 'Risk : Reward' : ''].filter(Boolean).join(' · ')}</span>
    </li>)}</ul>
  </div>
}
