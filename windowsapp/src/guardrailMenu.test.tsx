import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import GuardrailMenu, { GUARDRAIL_MENU_ITEMS } from '../../shared/GuardrailMenu'

describe('in-session guardrail menu', () => {
  it('lists exactly the guardrails the backend lets a session toggle', () => {
    // backend/app/services/guardrail_service.py TOGGLEABLE
    expect(GUARDRAIL_MENU_ITEMS.map(item => item.name)).toEqual(['cooldown', 'ban', 'maxsize', 'maxentry', 'mingap', 'timing'])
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
