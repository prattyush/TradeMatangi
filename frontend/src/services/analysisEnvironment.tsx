import SwingChart from '../components/SwingChart'
import {BACKEND_URL} from '../config'
import {_authHeaders} from './api'
import type {SwingRequest} from '../../../shared/SwingPortfolioPanel'
import { WebsiteAnalysisChart, WebsiteOptionsChart, WebsiteAnalysisChartPanel } from '../components/analysis/AnalysisCharts'
import { WebsiteSnapshotChart, WebsiteSnapshotOptionsChart } from '../components/analysis/SnapshotCharts'
import { WebsiteTradesChart, WebsitePatternChart } from '../components/analysis/ComparisonCharts'
import { useMemo, type ComponentType, type ComponentProps } from 'react'
import { AnalysisProvider } from '../../../shared/analysis/environment'
import api, { practiceApi, getVideoLinks, saveVideoLink, removeVideoLink, getWhatIfScenarios, getWhatIfRange, saveWhatIfScenario, removeWhatIfScenario } from './api'
import { flashError } from './notifications'
import * as performance from './performanceApi'
import { useAnalysisChartRenderer } from '../hooks/useAnalysisChartRenderer'
import { useAnalysisPnlMode } from '../hooks/useAnalysisPnlMode'
import { useAnalysisLabelView } from '../hooks/useAnalysisLabelView'
import { KLineAnalysisScope, klineAnalysisCharts } from '../components/analysis/KLineAnalysis'
import { desktopDrawingRequest, resolveSymbolInstrument } from './desktopDrawingRequest'
import { rendererAccountKey } from './websiteChartPreferences'
import DeepDiveLightChart from '../components/deepdive/DeepDiveLightChart'
import { loadHistoricalDays } from '../components/SettingsModal'
import { createDayNotesSource } from '../../../shared/analysis/notes/source'
import { createDayScoreSource } from '../../../shared/analysis/dayScore/source'
import { createReviewSource } from '../../../shared/analysis/review/source'
import { createPlaybookSource } from '../../../shared/playbook/source'
import { createDaySummarySource } from '../../../shared/analysis/summary/source'
const swingRequest:SwingRequest=async<T,>(path:string,method:string,body?:Record<string,unknown>)=>{const response=await fetch(`${BACKEND_URL}/api/swing/portfolios/${path}`,{method,headers:{..._authHeaders(),'Content-Type':'application/json'},body:method==='GET'?undefined:JSON.stringify(body)});if(!response.ok)throw new Error('Swing history could not load');return response.json() as Promise<T>}
const lightweightCharts = {
  SwingChart, AnalysisChart: WebsiteAnalysisChart, OptionsChart: WebsiteOptionsChart, AnalysisChartPanel: WebsiteAnalysisChartPanel,
  SnapshotChart: WebsiteSnapshotChart, SnapshotOptionsChart: WebsiteSnapshotOptionsChart,
  TradesChart: WebsiteTradesChart, PatternChart: WebsitePatternChart,
}
const videoLinks = { list: getVideoLinks, save: saveVideoLink, remove: removeVideoLink, open: (video: { url: string }) => { window.open(video.url, '_blank', 'noopener,noreferrer') } }
const whatIf = { list: getWhatIfScenarios, range: getWhatIfRange, save: saveWhatIfScenario, remove: removeWhatIfScenario }
// Day notes and carried-over TODOs: the same source the desktop uses, over the website's authenticated fetch.
const notesRequest = async <T,>(path: string, method: 'GET' | 'POST' | 'DELETE', body?: unknown): Promise<T> => {
  // The notes live at /api/day-notes; the day score is one of the analysis routes (/api/analysis/day-score), as on the desktop's analysis transport.
  const route = path.startsWith('day-score') || path.startsWith('day-summary') ? `analysis/${path}` : path
  const response = await fetch(`${BACKEND_URL}/api/${route}`, { method, headers: { ..._authHeaders(), 'Content-Type': 'application/json' }, body: method === 'POST' ? JSON.stringify(body) : undefined })
  if (!response.ok) {
    const detail = (await response.json().catch(() => null))?.detail
    throw new Error(typeof detail === 'string' ? detail : `Notes request failed: ${response.status}`)
  }
  return response.json() as Promise<T>
}
const dayNotes = createDayNotesSource(notesRequest)
// The day score is read over the same transport (two read-only routes under /api/analysis).
const dayScore = createDayScoreSource(notesRequest)
// The Summary's day cards: one more read-only route under /api/analysis.
const daySummary = createDaySummarySource(notesRequest)
// Trade Review themes (Phase 28): /api/review/..., GET and POST only, over the same transport.
const review = createReviewSource(notesRequest)
// The Playbook (Phase 28): /api/playbook, GET, POST and DELETE, over the same transport.
const playbook = createPlaybookSource(notesRequest)
const base = { swingRequest, api, performance, videoLinks, whatIf, dayNotes, dayScore, daySummary, review, playbook, reportError: flashError }
// Strategy Practice: the review of a practice run on the same chart the Pattern Library's Practice tab uses for each renderer.
const practiceFor = (Chart: ComponentType<any>) => ({ api: practiceApi, Chart, historicalDays: loadHistoricalDays() })
// The Lightweight charts save their drawings to the database through the same service and instrument identity as KLine, so both share them.
const lightweightEnvironment = { ...base, charts: lightweightCharts, practice: practiceFor(DeepDiveLightChart), drawingRequest: desktopDrawingRequest, resolveSymbolInstrument }
export function withWebsiteAnalysis<T extends ComponentType<any>>(Component: T) {
  return function WebsiteAnalysis(props: ComponentProps<T>) {
    // Analysis & Patterns use their own renderer setting, independent of the trading chart.
    const renderer = useAnalysisChartRenderer()
    const [labelView, onLabelViewChange] = useAnalysisLabelView()
    const pnlDisplayMode = useAnalysisPnlMode()
    const kline = useMemo(() => ({
      ...base, charts: { SwingChart, ...klineAnalysisCharts }, practice: practiceFor(klineAnalysisCharts.AnalysisChart),
      drawingRequest: desktopDrawingRequest, resolveSymbolInstrument, accountKey: rendererAccountKey(), chartPicking: true,
    }), [])
    const labels = useMemo(() => ({ labelView, onLabelViewChange, pnlDisplayMode }), [labelView, onLabelViewChange, pnlDisplayMode])
    const klineValue = useMemo(() => ({ ...kline, ...labels }), [kline, labels])
    const lightweightValue = useMemo(() => ({ ...lightweightEnvironment, ...labels }), [labels])
    if (renderer === 'kline') return <AnalysisProvider value={klineValue}><KLineAnalysisScope><Component {...props} /></KLineAnalysisScope></AnalysisProvider>
    return <AnalysisProvider value={lightweightValue}><Component {...props} /></AnalysisProvider>
  }
}
