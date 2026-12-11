import { useEffect, useState, type ReactNode } from 'react'
import VideoMaker from './VideoMaker'
import PatternLibrary from './PatternLibrary'
import ChartStructures from './ChartStructures'
import type { PracticeLaunch } from './practice/launch'
import './videoTools.css'

interface ToolsViewProps {
  viewSelector: ReactNode
  baseUrl: string
  token: string
  onUnauthorized: () => void
  active: boolean
  /** Strategy Practice (Pattern Library > Practice): starts a replay on the visible workspace screen. */
  onStartPractice?: (launch: PracticeLaunch) => Promise<void>
  /** A practice run to review: opens the Pattern Library on its review. */
  practiceReviewId?: string | null
  onPracticeReviewOpened?: () => void
  /** The Playbook's Drill this: opens the Pattern Library on Practice with this strategy chosen. */
  practiceDrill?: { category: string; strategy: string } | null
  onPracticeDrillUsed?: () => void
}

const LIST_HIDDEN_KEY = 'tm.tools.listHidden'
/** The tools list can be hidden to give a tool the whole window; remembered locally. */
export function readToolsListHidden(): boolean {
  try { return localStorage.getItem(LIST_HIDDEN_KEY) === '1' } catch { return false }
}
function saveToolsListHidden(hidden: boolean) {
  try { localStorage.setItem(LIST_HIDDEN_KEY, hidden ? '1' : '0') } catch { /* Optional local UI preference. */ }
}

const TOOLS = [{ id: 'video', label: 'Trading Video Maker' }, { id: 'patterns', label: 'Pattern Library' }, { id: 'structures', label: 'Chart Structures' }] as const
type ToolId = (typeof TOOLS)[number]['id']

/** Desktop "Tools" view: a list of tools on the left, the chosen tool on the right. */
export default function ToolsView({ viewSelector, baseUrl, token, onUnauthorized, active, onStartPractice, practiceReviewId = null, onPracticeReviewOpened, practiceDrill = null, onPracticeDrillUsed }: ToolsViewProps) {
  const [tool, setTool] = useState<ToolId>(practiceReviewId || practiceDrill ? 'patterns' : 'video')
  useEffect(() => { if (practiceReviewId || practiceDrill) setTool('patterns') }, [practiceReviewId, practiceDrill])
  const [listHidden, setListHidden] = useState(readToolsListHidden)
  const toggleList = () => setListHidden(current => { saveToolsListHidden(!current); return !current })
  const current = TOOLS.find(item => item.id === tool)
  return <div className={`tools-view${listHidden ? ' list-collapsed' : ''}`} hidden={!active}>
    <nav className="tools-nav" aria-label="Tools">{viewSelector}
      <button type="button" className="tools-list-toggle" aria-expanded={!listHidden} aria-controls="tools-list" title={listHidden ? 'Show the tools list' : 'Hide the tools list'} aria-label={listHidden ? 'Show the tools list' : 'Hide the tools list'} onClick={toggleList}>☰</button>
      <span className="tools-title">Tools{listHidden && current ? ` · ${current.label}` : ''}</span></nav>
    <div className="tools-body">
      <aside id="tools-list" className="tools-list" aria-label="Available tools" hidden={listHidden}>
        <h3>Tools</h3>
        {TOOLS.map(item => <button key={item.id} aria-pressed={tool === item.id} onClick={() => setTool(item.id)}>{item.label}</button>)}
      </aside>
      <section className="tools-content">
        {tool === 'video' && <VideoMaker baseUrl={baseUrl} token={token} onUnauthorized={onUnauthorized} />}
        {tool === 'patterns' && <PatternLibrary baseUrl={baseUrl} token={token} onUnauthorized={onUnauthorized} active={active} onStartPractice={onStartPractice} practiceReviewId={practiceReviewId} onPracticeReviewOpened={onPracticeReviewOpened} practiceDrill={practiceDrill} onPracticeDrillUsed={onPracticeDrillUsed} />}
        {tool === 'structures' && <ChartStructures baseUrl={baseUrl} token={token} onUnauthorized={onUnauthorized} active={active} />}
      </section>
    </div>
  </div>
}
