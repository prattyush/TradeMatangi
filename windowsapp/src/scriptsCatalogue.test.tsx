import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import ScriptsCatalogue, { CATEGORY_ORDER, groupByCategory, matchesQuery, type Catalogue, type ScriptEntry } from '../../shared/admin/ScriptsCatalogue'

const real: Catalogue = JSON.parse(readFileSync(resolve(__dirname, '../../scripts/catalogue.json'), 'utf8'))
const entry = (over: Partial<ScriptEntry>): ScriptEntry => ({
  file: 'x.py', category: 'Data and caches', title: 'Title', summary: 'Summary', details: 'Details', safety: 'read-only',
  needs: [], examples: ['python scripts/x.py'], docs: [], status: 'current', ...over,
})

describe('admin Scripts page', () => {
  it('groups the real catalogue by the known categories, in order, with every script once', () => {
    const groups = groupByCategory(real.scripts)
    expect(groups.map(g => g.category)).toEqual(CATEGORY_ORDER.filter(c => real.scripts.some(s => s.category === c)))
    expect(groups.flatMap(g => g.scripts).length).toBe(real.scripts.length)
    for (const group of groups) {
      const files = group.scripts.map(s => s.file)
      expect(files).toEqual([...files].sort((a, b) => a.localeCompare(b)))
    }
  })

  it('searches name, summary, safety and example commands, case-insensitively', () => {
    const reset = real.scripts.find(s => s.file === 'reset-sessions.py')!
    expect(matchesQuery(reset, 'RESET-SESSIONS')).toBe(true)
    expect(matchesQuery(reset, 'destructive')).toBe(true)
    expect(matchesQuery(reset, '--backend-stopped')).toBe(true)
    expect(matchesQuery(reset, 'kotak probe')).toBe(false)
    expect(groupByCategory(real.scripts, 'zzz-no-such-script')).toEqual([])
    expect(groupByCategory(real.scripts, 'reset-sessions').flatMap(g => g.scripts.map(s => s.file))).toContain('reset-sessions.py')
  })

  it('keeps an unknown category rather than hiding the script', () => {
    const groups = groupByCategory([entry({ file: 'a.py', category: 'Brand new' }), entry({ file: 'b.py' })])
    expect(groups.map(g => g.category)).toEqual(['Data and caches', 'Brand new'])
  })

  it('marks every destructive script and none of them runs from the page (no run control)', () => {
    expect(real.scripts.filter(s => s.safety === 'destructive').map(s => s.file).sort())
      .toEqual(['cleanup-real-session.py', 'reset-sessions.py'])
    const html = renderToStaticMarkup(<ScriptsCatalogue load={() => Promise.resolve(real)} />)
    expect(html).toContain('never runs one')
    expect(html).toContain('Search scripts')
    expect(html).not.toMatch(/>\s*Run\s*</)
  })

  it('is shown on the Windows Settings only for an admin, and reads the same route as the website', () => {
    const source = readFileSync(resolve(__dirname, 'DesktopSettingsModal.tsx'), 'utf8')
    expect(source).toContain("...(profile?.is_admin ? ['Admin', 'Holidays', 'Scripts'] : [])")
    expect(source).toContain("tab === 'Scripts' && profile?.is_admin")
    expect(source).toContain("accountRequest('admin/scripts', 'GET')")
    const web = readFileSync(resolve(__dirname, '../../frontend/src/components/SettingsModal.tsx'), 'utf8')
    expect(web).toContain("activeTab === 'scripts' && isAdmin")
    expect(readFileSync(resolve(__dirname, '../../frontend/src/services/api.ts'), 'utf8')).toContain('/api/admin/scripts')
  })
})
