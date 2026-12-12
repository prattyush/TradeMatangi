import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import ChartGuardrailMenu, { averagingAvailable, barLockLabel, chartGuardrailKey } from '../../shared/ChartGuardrailMenu'

const noop = () => undefined

describe('per-chart guardrail dropdown', () => {
  it('maps a pane to its chart key', () => {
    expect(chartGuardrailKey('CE')).toBe('CE')
    expect(chartGuardrailKey('PE')).toBe('PE')
    expect(chartGuardrailKey(null)).toBe('UL')
    expect(chartGuardrailKey(undefined)).toBe('UL')
  })

  it('offers BAN Averaging on CE, PE and an equity chart but not on the underlying of an options session', () => {
    expect(averagingAvailable('CE', true)).toBe(true)
    expect(averagingAvailable('PE', true)).toBe(true)
    expect(averagingAvailable('UL', false)).toBe(true)
    expect(averagingAvailable('UL', true)).toBe(false)
  })

  it('renders a closed Guards button, red with a count only when something is on', () => {
    const off = renderToStaticMarkup(<ChartGuardrailMenu chart="CE" optionsSession state={{}} onSetAveraging={noop} onArmBarLock={noop} />)
    expect(off).toContain('Guards ▾')
    expect(off).not.toContain('Guards (1)')
    expect(off).not.toContain('role="menu"')
    const on = renderToStaticMarkup(<ChartGuardrailMenu chart="CE" optionsSession state={{ averaging: { CE: { mode: 'block' } } }} onSetAveraging={noop} onArmBarLock={noop} />)
    expect(on).toContain('Guards (1) ▾')
  })

  it('does not count another chart\'s guardrail', () => {
    const html = renderToStaticMarkup(<ChartGuardrailMenu chart="PE" optionsSession state={{ averaging: { CE: { mode: 'cap' } } }} onSetAveraging={noop} onArmBarLock={noop} />)
    expect(html).not.toContain('Guards (1)')
  })

  it('still offers the Guards button on the underlying chart of an options session (the bar lock), just without BAN Averaging', () => {
    const html = renderToStaticMarkup(<ChartGuardrailMenu chart="UL" optionsSession state={{}} onSetAveraging={noop} onArmBarLock={noop} />)
    expect(html).toContain('Guards ▾')
  })

  it('counts a lock on this chart and the underlying lock that holds this chart back', () => {
    const own = renderToStaticMarkup(<ChartGuardrailMenu chart="CE" optionsSession state={{ bar_locks: { CE: { want: 'bear', interval_secs: 300 } } }} onSetAveraging={noop} onArmBarLock={noop} />)
    expect(own).toContain('Guards (1) ▾')
    const underlying = renderToStaticMarkup(<ChartGuardrailMenu chart="PE" optionsSession state={{ bar_locks: { UL: { want: 'bull', interval_secs: 180 } } }} onSetAveraging={noop} onArmBarLock={noop} />)
    expect(underlying).toContain('Guards (1) ▾')
    const other = renderToStaticMarkup(<ChartGuardrailMenu chart="PE" optionsSession state={{ bar_locks: { CE: { want: 'bear', interval_secs: 300 } } }} onSetAveraging={noop} onArmBarLock={noop} />)
    expect(other).not.toContain('Guards (1)')
  })

  it('labels a lock with its colour and candle length', () => {
    expect(barLockLabel({ want: 'bear', interval_secs: 900 })).toBe('Waiting for a bear bar (15 min)')
  })
})
