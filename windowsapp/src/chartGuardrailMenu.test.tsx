import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import ChartGuardrailMenu, { averagingAvailable, chartGuardrailKey } from '../../shared/ChartGuardrailMenu'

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
    const off = renderToStaticMarkup(<ChartGuardrailMenu chart="CE" optionsSession state={{}} onSetAveraging={noop} />)
    expect(off).toContain('Guards ▾')
    expect(off).not.toContain('Guards (1)')
    expect(off).not.toContain('role="menu"')
    const on = renderToStaticMarkup(<ChartGuardrailMenu chart="CE" optionsSession state={{ averaging: { CE: { mode: 'block' } } }} onSetAveraging={noop} />)
    expect(on).toContain('Guards (1) ▾')
  })

  it('does not count another chart\'s guardrail', () => {
    const html = renderToStaticMarkup(<ChartGuardrailMenu chart="PE" optionsSession state={{ averaging: { CE: { mode: 'cap' } } }} onSetAveraging={noop} />)
    expect(html).not.toContain('Guards (1)')
  })

  it('renders nothing on the underlying chart of an options session', () => {
    expect(renderToStaticMarkup(<ChartGuardrailMenu chart="UL" optionsSession state={{}} onSetAveraging={noop} />)).toBe('')
  })
})
