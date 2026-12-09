import { useId, useState } from 'react'
import { addable, themeName } from './model'
import type { Theme } from './types'

interface Props {
  /** Every theme of the user (the picker offers the active ones). */
  themes: readonly Theme[]
  /** The ids already on the day or the trades. */
  selected: readonly string[]
  /** Only for a day: the automatic ones among the selected, and why each was found. */
  auto?: readonly string[]
  details?: Readonly<Record<string, string>>
  /** The four system themes can be picked (a day), not on a trade. */
  system?: boolean
  disabled?: boolean
  placeholder?: string
  label: string
  onAdd(text: string): void | Promise<void>
  onRemove(id: string): void | Promise<void>
}

/** A row of theme chips with a small box that adds one: type a name (the list suggests yours; a new name makes a new theme) and press Enter. */
export default function ThemePicker({ themes, selected, auto = [], details = {}, system = false, disabled = false, placeholder = 'Add theme', label, onAdd, onRemove }: Props) {
  const [text, setText] = useState('')
  const list = useId()
  const taken = new Set(selected)
  const submit = () => { const value = text.trim(); if (!value) return; setText(''); void onAdd(value) }
  return (
    <div className="rv-picker" role="group" aria-label={label}>
      {selected.map(id => {
        const isAuto = auto.includes(id)
        const isSystem = id.startsWith('sys:')
        const why = details[id] || themes.find(theme => theme.theme_id === id)?.description
        return (
          <span key={id} className={`rv-chip${isSystem ? ' rv-chip-system' : ''}`} title={why || undefined} data-theme-id={id}>
            {themeName(themes, id)}{isAuto && <em className="rv-auto" title="Found by the system. Remove it if it is wrong.">auto</em>}
            {!disabled && <button type="button" className="rv-chip-x" aria-label={`Remove ${themeName(themes, id)}`} onClick={() => void onRemove(id)}>×</button>}
          </span>
        )
      })}
      {!disabled && (
        <span className="rv-add">
          <input value={text} list={list} placeholder={placeholder} aria-label={`${label}: add a theme`} maxLength={60}
            onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); submit() } }} />
          <datalist id={list}>{addable(themes, taken, system).map(theme => <option key={theme.theme_id} value={theme.name} />)}</datalist>
          <button type="button" className="rv-add-btn" disabled={!text.trim()} onClick={submit}>Add</button>
        </span>
      )}
    </div>
  )
}
