import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import GuardrailMenu, { GUARDRAIL_MENU_ITEMS } from '../../shared/GuardrailMenu'

describe('in-session guardrail menu', () => {
  it('lists every guardrail, and only Order timing is switchable in a session', () => {
    // backend/app/services/guardrail_service.py FLAG_NAMES and DYNAMIC
    expect(GUARDRAIL_MENU_ITEMS.map(item => item.name)).toEqual(['cooldown', 'ban', 'maxsize', 'maxentry', 'mingap', 'timing'])
    expect(GUARDRAIL_MENU_ITEMS.filter(item => item.dynamic).map(item => item.name)).toEqual(['timing'])
  })

  it('shows how many guardrails are on, and starts closed', () => {
    const html = renderToStaticMarkup(<GuardrailMenu flags={{ ban: true, timing: true, mingap: false }} onToggle={() => undefined} />)
    expect(html).toContain('Guardrails (2)')
    expect(html).not.toContain('role="menu"')
  })

  it('is empty-safe before the session flags have loaded', () => {
    expect(renderToStaticMarkup(<GuardrailMenu flags={{}} onToggle={() => undefined} />)).toContain('Guardrails (0)')
  })
})
