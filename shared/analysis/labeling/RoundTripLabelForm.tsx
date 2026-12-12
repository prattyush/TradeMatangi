import type { CSSProperties } from 'react'
import PatternNameSelect from '../PatternNameSelect'
import type { BehaviorQuestion, TradeLabel } from '../api'
import BehaviorChecklist from '../behavior/BehaviorChecklist'
import StatsPanel from '../../deepdive/ui/StatsPanel'
import type { StatsAllEntry } from '../../deepdive/types'
import ThemePicker from '../review/ThemePicker'
import type { Theme } from '../review/types'
import '../review/review.css'

interface Props {
  idPrefix: string
  label: TradeLabel
  disabled: boolean
  categories: string[]
  strategies: string[]
  entryTags: string[]
  exitTags: string[]
  onChange: (patch: Partial<TradeLabel>) => void
  /** Persists a new registry name immediately and resolves to the stored name. */
  onCreateName: (kind: 'category' | 'strategy', name: string) => Promise<string>
  /** Behavior questions and this trade's yes-marks; absent when behavior labeling is unavailable. */
  behavior?: { questions: BehaviorQuestion[]; marked: ReadonlySet<string>; disabled: boolean; onToggle: (questionId: string, showed: boolean) => void }
  /** The user's Deep Dive percentages and the position being labelled; the panel shows under the Expected Pattern once its strategy has a deep dive. */
  deepDive?: { entries: readonly StatsAllEntry[]; trade: { right?: string | null; action?: string | null } }
  /** Review themes (Phase 28) of this trade, saved at once; absent when the host has no Review source. */
  themes?: { themes: readonly Theme[]; selected: readonly string[]; disabled: boolean; error: string; onAdd: (text: string) => void | Promise<void>; onRemove: (id: string) => void | Promise<void> }
}

const selectStyle: CSSProperties = {
  background: 'var(--tl-bg, #0d1117)', border: '1px solid var(--tl-border, #30363d)', color: 'var(--tl-text, #e6edf3)',
  borderRadius: 4, padding: '4px 6px', fontSize: 12, maxWidth: 160,
}

/** Category / strategy / tag fields of one round trip; shared by the one-at-a-time panel and the all-together list. */
export default function RoundTripLabelForm({ idPrefix, label, disabled, categories, strategies, entryTags, exitTags, onChange, onCreateName, behavior, deepDive, themes }: Props) {
  const patternRow = (kind: 'expected' | 'actual') => (
    <div className="tl-field-row">
      <PatternNameSelect noun="category" placeholder="— Category —" disabled={disabled} value={label[`${kind}_category`]}
        options={categories} style={selectStyle} onChange={value => onChange({ [`${kind}_category`]: value })} onCreate={name => onCreateName('category', name)} />
      <PatternNameSelect noun="strategy" placeholder="— Strategy —" disabled={disabled} value={label[`${kind}_strategy`]}
        options={strategies} style={selectStyle} onChange={value => onChange({ [`${kind}_strategy`]: value })} onCreate={name => onCreateName('strategy', name)} />
    </div>
  )
  return (
    <div className="tl-form">
      <div className="tl-field"><span className="tl-label">Expected Pattern</span>{patternRow('expected')}
        {deepDive && label.expected_category && label.expected_strategy && <StatsPanel entries={deepDive.entries} category={label.expected_category} strategy={label.expected_strategy} trade={deepDive.trade} />}
      </div>
      <div className="tl-field"><span className="tl-label">Actual Pattern</span>{patternRow('actual')}</div>
      <div className="tl-field">
        <label htmlFor={`et-in-${idPrefix}`}>Entry Tag</label>
        <input id={`et-in-${idPrefix}`} className="tl-input" disabled={disabled} list={`et-${idPrefix}`} value={label.entry_tag}
          placeholder="AS_PER_PATTERN" onChange={event => onChange({ entry_tag: event.target.value })} />
        <datalist id={`et-${idPrefix}`}>{entryTags.map(tag => <option key={tag} value={tag} />)}</datalist>
        {behavior && <BehaviorChecklist kind="entry" {...behavior} />}
      </div>
      <div className="tl-field">
        <label htmlFor={`xt-in-${idPrefix}`}>Exit Tag</label>
        <input id={`xt-in-${idPrefix}`} className="tl-input" disabled={disabled} list={`xt-${idPrefix}`} value={label.exit_tag}
          placeholder="AS_PER_PATTERN" onChange={event => onChange({ exit_tag: event.target.value })} />
        <datalist id={`xt-${idPrefix}`}>{exitTags.map(tag => <option key={tag} value={tag} />)}</datalist>
        {behavior && <BehaviorChecklist kind="exit" {...behavior} />}
      </div>
      {themes && (
        <div className="tl-field rv-label-field" data-testid="label-themes">
          <span className="tl-label">Themes</span>
          <ThemePicker label="Themes of this trade" themes={themes.themes} selected={themes.selected} disabled={themes.disabled || disabled} onAdd={themes.onAdd} onRemove={themes.onRemove} />
          {themes.error && <span className="rv-error" role="alert">{themes.error}</span>}
        </div>
      )}
    </div>
  )
}
