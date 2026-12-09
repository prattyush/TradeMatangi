import { isWeekend, lastPickableDay, monthGrid, monthLabel, monthOf, pickableDay, shiftMonth, type MonthRef } from '../calendar'
import type { DayMarks } from '../model'
import type { Side } from '../types'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

interface Props {
  month: MonthRef
  onMonthChange: (month: MonthRef) => void
  today: string
  marks: Map<string, DayMarks>
  selected: string | null
  onSelect: (date: string) => void
  onToggle: (date: string, side: Side) => void
  /** How many setups each side has on each date; a count above one is shown on the button. */
  counts?: Map<string, { buy: number; sell: number }>
  /** Add another setup of that side to a marked day. */
  onAddSetup?: (date: string, side: Side) => void
  readOnly?: boolean
  /** Market holiday dates: shown closed, like weekends, and cannot be selected or marked. */
  holidays?: ReadonlySet<string>
  /** `date|side` of a save in flight: that button waits. */
  busy?: string | null
}

/**
 * A month of weekdays. A day's number selects it (the chart beside shows it); its B and S buttons mark a Buy or a Sell
 * setup, independently, so one stray click can never swap a side. Weekends, market holidays, today and later days cannot hold a setup (holidays are struck through and tinted).
 */
export default function DiveCalendar({ month, onMonthChange, today, marks, selected, onSelect, onToggle, counts, onAddSetup, readOnly, holidays, busy }: Props) {
  const weeks = monthGrid(month)
  return <div className="dd-cal">
    <div className="dd-cal-head">
      <button onClick={() => onMonthChange(shiftMonth(month, -1))} aria-label="Previous month">‹</button>
      <strong aria-live="polite">{monthLabel(month)}</strong>
      <button onClick={() => onMonthChange(shiftMonth(month, 1))} aria-label="Next month">›</button>
      <button onClick={() => onMonthChange(monthOf(lastPickableDay(today, holidays)))} title="Jump to the latest trading day">Latest</button>
    </div>
    <div className="dd-cal-grid" role="grid" aria-label={`Days of ${monthLabel(month)}`}>
      {WEEKDAYS.map(name => <div key={name} className="dd-cal-dow" role="columnheader">{name}</div>)}
      {weeks.flat().map(cell => {
        const holiday = cell.inMonth && !isWeekend(cell.date) && cell.date < today && Boolean(holidays?.has(cell.date))
        const pickable = cell.inMonth && pickableDay(cell.date, today, holidays)
        const day = marks.get(cell.date) ?? { buy: false, sell: false }
        const count = counts?.get(cell.date) ?? { buy: 0, sell: 0 }
        const classes = ['dd-cal-cell', pickable ? 'pickable' : holiday ? 'off holiday' : 'off', day.buy || day.sell ? 'marked' : '', selected === cell.date ? 'selected' : ''].filter(Boolean).join(' ')
        return <div key={cell.date} className={classes} role="gridcell" hidden={!cell.inMonth}>
          <button className="dd-cal-day" disabled={!pickable} aria-pressed={selected === cell.date} onClick={() => onSelect(cell.date)}
            title={holiday ? 'Market holiday: no trading, so it cannot hold a setup' : undefined}
            aria-label={`${cell.date}${holiday ? ', market holiday' : ''}${day.buy ? ', Buy setup' : ''}${day.sell ? ', Sell setup' : ''}`}>{cell.day}</button>
          {pickable && <span className="dd-cal-sides">
            {(['buy', 'sell'] as const).map(side => <span key={side} className="dd-side-group">
              <button className={`dd-side ${side}`} aria-pressed={day[side]}
                disabled={readOnly || busy === `${cell.date}|${side}`}
                title={count[side] > 1 ? `${count[side]} ${side === 'buy' ? 'Buy' : 'Sell'} setups on this day: remove them one by one from the Marked days list`
                  : side === 'buy' ? 'Buy setup (long / bullish) on this day' : 'Sell setup (short / bearish) on this day'}
                onClick={() => onToggle(cell.date, side)}>{side === 'buy' ? 'B' : 'S'}{count[side] > 1 ? `×${count[side]}` : ''}</button>
              {day[side] && onAddSetup && !readOnly && <button className={`dd-side-add ${side}`} disabled={busy === `${cell.date}|${side}`}
                aria-label={`Add another ${side === 'buy' ? 'Buy' : 'Sell'} setup on ${cell.date}`}
                title={`This day has another ${side === 'buy' ? 'Buy' : 'Sell'} setup: add it, then mark its tags in the in-depth step`}
                onClick={() => onAddSetup(cell.date, side)}>+</button>}
            </span>)}
          </span>}
        </div>
      })}
    </div>
  </div>
}
