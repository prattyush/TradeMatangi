import type { DayNotesRequest } from '../analysis/notes/source'
import type { Notes, Overview, PlaybookEntry, PlaybookFilters, PlaybookSource, StrategyDetail } from './types'

const q = encodeURIComponent

/** The query of the shared filters: run-date range, session types, practice switch and side. */
export function filterQuery(filters: PlaybookFilters = {}): string {
  const parts: string[] = []
  if (filters.created_from) parts.push(`created_from=${q(filters.created_from)}`)
  if (filters.created_to) parts.push(`created_to=${q(filters.created_to)}`)
  if (filters.session_types?.length) parts.push(`session_types=${filters.session_types.map(q).join(',')}`)
  if (filters.include_practice === false) parts.push('include_practice=false')
  if (filters.side) parts.push(`side=${q(filters.side)}`)
  return parts.join('&')
}

const withQuery = (path: string, query: string) => (query ? `${path}${path.includes('?') ? '&' : '?'}${query}` : path)

/** An overview with every list present (an answer without one is an empty Playbook, never a crash). */
function normalise(body: Partial<Overview> | null | undefined): Overview {
  const entries = Array.isArray(body?.entries) ? body.entries : []
  return {
    entries, addable: Array.isArray(body?.addable) ? body.addable : [],
    totals: body?.totals ?? { strategies: entries.length, ready: entries.filter(e => e.readiness?.ready).length, developing: entries.filter(e => !e.readiness?.ready).length },
  }
}

/** The Playbook over any transport (the website's fetch, the desktop's analysis command). */
export function createPlaybookSource(request: DayNotesRequest): PlaybookSource {
  return {
    overview: async filters => normalise(await request<Partial<Overview>>(withQuery('playbook', filterQuery(filters)), 'GET')),
    strategy: (category, strategy, filters) => request<StrategyDetail>(withQuery(`playbook/strategy?category=${q(category)}&strategy=${q(strategy)}`, filterQuery(filters)), 'GET'),
    add: (category, strategy) => request<PlaybookEntry>('playbook', 'POST', { category, strategy }),
    saveNotes: (category, strategy, notes: Partial<Notes>) => request<PlaybookEntry>('playbook/notes', 'POST', { category, strategy, ...notes }),
    remove: async (category, strategy) => { await request(`playbook?category=${q(category)}&strategy=${q(strategy)}`, 'DELETE') },
  }
}
