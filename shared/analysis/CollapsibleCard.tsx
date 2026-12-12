import { useState, type ReactNode } from 'react'

/** Cards the user minimized, remembered by title for the life of the page so a tab switch does not reopen them. */
const closed = new Set<string>()

/** Forget every minimized card (tests). */
export function resetCollapsedCards() { closed.clear() }

/**
 * A Stats card with a Minimize / Expand button. It starts open; minimized, only the title row stays.
 * `note` (the line under the title) and `children` are the part that folds; `actions` (a sort select,
 * a switch) stay in the header, so they remain reachable only while open to avoid acting on hidden data.
 */
export default function CollapsibleCard({ title, note, actions, children, className = '', memoryKey, heading: Heading = 'h3', ...rest }: {
  title: ReactNode
  note?: ReactNode
  actions?: ReactNode
  children?: ReactNode
  className?: string
  /** Defaults to the title when that is a string. */
  memoryKey?: string
  /** Heading level of the title (small sub-cards use h4). */
  heading?: 'h3' | 'h4'
  'aria-label'?: string
}) {
  const key = memoryKey ?? (typeof title === 'string' ? title : undefined)
  const [open, setOpen] = useState(() => !(key && closed.has(key)))
  const name = typeof title === 'string' ? title : (memoryKey ?? 'section')
  const toggle = () => {
    const next = !open
    if (key) { if (next) closed.delete(key); else closed.add(key) }
    setOpen(next)
  }
  return (
    <section className={`pa-card pa-collapsible${open ? '' : ' pa-collapsed'} ${className}`.trim()} {...rest}>
      <div className="pa-card-title">
        <div>
          <Heading>{title}</Heading>
          {open && note}
        </div>
        {open && actions}
        <button type="button" className="pa-collapse" aria-expanded={open}
          aria-label={`${open ? 'Minimize' : 'Expand'} ${name}`} title={open ? 'Minimize' : 'Expand'}
          onClick={toggle}>{open ? '▾' : '▸'}</button>
      </div>
      {open && children}
    </section>
  )
}
