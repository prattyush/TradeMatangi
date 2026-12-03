import { useEffect, useMemo, useRef, useState } from 'react'

/** The admin Scripts page: what each script in scripts/ does and how to run it. It only lists; nothing here runs a script.
 * The host passes `load` (website and webapp: GET /api/admin/scripts; Windows app: settings route admin/scripts). */
export type ScriptEntry = {
  file: string
  category: string
  title: string
  summary: string
  details: string
  safety: 'read-only' | 'writes' | 'destructive'
  needs: string[]
  examples: string[]
  docs: string[]
  status: string
  status_note?: string
}
export type Catalogue = { version: number; updated: string; note?: string; scripts: ScriptEntry[] }

export const CATEGORY_ORDER = ['Run the stack', 'Database and backups', 'Data and caches', 'Probes and tests', 'Browser acceptance checks', 'Build and release']
const SAFETY_COLOR: Record<string, string> = { 'read-only': '#3fb950', writes: '#d29922', destructive: '#f85149' }
const STATUS_COLOR: Record<string, string> = { current: '#8b949e', fixed: '#8b949e', 'needs update': '#d29922', 'not run': '#58a6ff', superseded: '#d29922', obsolete: '#f85149' }

export function matchesQuery(entry: ScriptEntry, query: string): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  return [entry.file, entry.title, entry.summary, entry.details, entry.category, entry.safety, entry.status, ...entry.needs, ...entry.examples]
    .some(text => text.toLowerCase().includes(q))
}

export function groupByCategory(scripts: ScriptEntry[], query = ''): { category: string; scripts: ScriptEntry[] }[] {
  const shown = scripts.filter(entry => matchesQuery(entry, query))
  const names = [...CATEGORY_ORDER, ...[...new Set(shown.map(s => s.category))].filter(c => !CATEGORY_ORDER.includes(c))]
  return names
    .map(category => ({ category, scripts: shown.filter(s => s.category === category).sort((a, b) => a.file.localeCompare(b.file)) }))
    .filter(group => group.scripts.length > 0)
}

function Badge({ text, color, title }: { text: string; color: string; title?: string }) {
  return <span title={title} style={{ border: `1px solid ${color}`, color, borderRadius: 10, padding: '0 7px', fontSize: 10, fontWeight: 700, whiteSpace: 'nowrap' }}>{text}</span>
}

function Row({ entry, open, onToggle }: { entry: ScriptEntry; open: boolean; onToggle: () => void }) {
  const [copied, setCopied] = useState('')
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => { setCopied(text); setTimeout(() => setCopied(''), 1200) }).catch(() => undefined)
  }
  return (
    <div style={{ border: '1px solid #30363d', borderRadius: 6, background: '#0d1117' }}>
      <button type="button" onClick={onToggle} aria-expanded={open} title={entry.summary}
        style={{ all: 'unset', boxSizing: 'border-box', width: '100%', cursor: 'pointer', padding: '8px 10px', display: 'flex', gap: 8, alignItems: 'center' }}>
        <span aria-hidden style={{ color: '#8b949e', width: 10 }}>{open ? '▾' : '▸'}</span>
        <code style={{ color: '#79c0ff', fontSize: 12 }}>{entry.file}</code>
        <span style={{ color: '#c9d1d9', fontSize: 12, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{entry.title}</span>
        {entry.status !== 'current' && <Badge text={entry.status} color={STATUS_COLOR[entry.status] ?? '#8b949e'} title={entry.status_note} />}
        <Badge text={entry.safety} color={SAFETY_COLOR[entry.safety] ?? '#8b949e'} />
      </button>
      {open && (
        <div style={{ padding: '0 12px 12px 28px', display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, color: '#c9d1d9' }}>
          <div>{entry.summary}</div>
          {entry.details !== entry.summary && <div style={{ color: '#8b949e' }}>{entry.details}</div>}
          {entry.status_note && <div style={{ color: STATUS_COLOR[entry.status] ?? '#8b949e' }}>Status ({entry.status}): {entry.status_note}</div>}
          {entry.needs.length > 0 && <div><strong style={{ color: '#8b949e' }}>Needs: </strong>{entry.needs.join(' · ')}</div>}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <strong style={{ color: '#8b949e' }}>Examples (run from a terminal)</strong>
            {entry.examples.map(example => (
              <div key={example} style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                <pre style={{ margin: 0, flex: 1, minWidth: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-all', background: '#161b22', border: '1px solid #21262d', borderRadius: 4, padding: '4px 8px', fontSize: 11 }}>{example}</pre>
                <button type="button" onClick={() => copy(example)} aria-label={`Copy: ${example}`}
                  style={{ background: 'none', border: '1px solid #30363d', color: copied === example ? '#3fb950' : '#8b949e', borderRadius: 4, fontSize: 10, cursor: 'pointer', padding: '2px 6px' }}>
                  {copied === example ? 'Copied' : 'Copy'}
                </button>
              </div>
            ))}
          </div>
          {entry.docs.length > 0 && <div><strong style={{ color: '#8b949e' }}>Docs: </strong>{entry.docs.map(doc => <code key={doc} style={{ marginRight: 8 }}>{doc}</code>)}</div>}
        </div>
      )}
    </div>
  )
}

export default function ScriptsCatalogue({ load }: { load: () => Promise<Catalogue> }) {
  const loadRef = useRef(load)
  loadRef.current = load
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [openFile, setOpenFile] = useState('')
  useEffect(() => {
    let active = true
    void loadRef.current().then(value => { if (active) setCatalogue(value) }).catch(e => { if (active) setError(String(e)) })
    return () => { active = false }
  }, [])
  const groups = useMemo(() => groupByCategory(catalogue?.scripts ?? [], query), [catalogue, query])
  const total = catalogue?.scripts.length ?? 0
  const shown = groups.reduce((n, g) => n + g.scripts.length, 0)
  return (
    <section aria-label="Scripts" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div role="note" style={{ border: '1px solid #9e6a03', background: '#2d2200', color: '#e3b341', borderRadius: 6, padding: '8px 10px', fontSize: 12 }}>
        Run these from a terminal. This page only lists them and never runs one: several change or delete data (see the safety badge).
      </div>
      <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="Search scripts (name, what it does, a command...)" aria-label="Search scripts"
        style={{ background: '#0d1117', border: '1px solid #30363d', borderRadius: 6, color: '#c9d1d9', padding: '6px 10px', fontSize: 12 }} />
      {error && <div role="alert" style={{ color: '#f85149', fontSize: 12 }}>Could not load the scripts: {error}</div>}
      {!error && !catalogue && <div style={{ color: '#8b949e', fontSize: 12 }}>Loading...</div>}
      {catalogue && <div style={{ color: '#8b949e', fontSize: 11 }}>{shown} of {total} scripts · reviewed {catalogue.updated}</div>}
      {groups.map(group => (
        <div key={group.category} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <div style={{ color: '#f0f6fc', fontSize: 12, fontWeight: 700 }}>{group.category} <span style={{ color: '#8b949e', fontWeight: 400 }}>({group.scripts.length})</span></div>
          {group.scripts.map(entry => (
            <Row key={entry.file} entry={entry} open={openFile === entry.file} onToggle={() => setOpenFile(openFile === entry.file ? '' : entry.file)} />
          ))}
        </div>
      ))}
      {catalogue && shown === 0 && <div style={{ color: '#8b949e', fontSize: 12 }}>No script matches "{query}".</div>}
    </section>
  )
}
