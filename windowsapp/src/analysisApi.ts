import { AnalysisHistoryCache } from './analysisHistoryCache'
import type { AnalysisApi, AnalysisEnvironment } from '../../shared/analysis/environment'
import type { PerformanceCycle, PerformanceFilters, PerformanceReport, RealFeesDay } from '../../shared/analysis/performance'
import type { SessionDetail } from '../../shared/analysis/api'
import type { HabitLedger } from '../../shared/analysis/habits/types'
import { createPracticeClient } from '../../shared/practice/client'
import type { PracticeApi } from '../../shared/practice/types'

export type AnalysisRequest = <T>(path: string, method: 'GET' | 'POST' | 'DELETE', body?: unknown, signal?: AbortSignal) => Promise<T>
export function validAnalysisPath(path: string, method: string): boolean {
  const route = path.split('?')[0]
  if (!route || route.startsWith('/') || route.includes('%') || route.includes('#') || route.includes('\\') || route.split('/').some(p => p === '.' || p === '..')) return false
  if (method === 'POST') return route === 'labels' || route === 'performance/real-fees' || route === 'pattern/strategies' || route === 'pattern/categories' || route === 'behavior/questions' || route === 'behavior/marks' || route === 'video-links' || route === 'whatif' || route === 'day-notes' || route === 'day-notes/todos' || route === 'day-notes/todos/status' || route === 'review/themes' || route === 'review/day' || route === 'review/trades' || route === 'playbook' || route === 'playbook/notes' || /^review\/themes\/(rename|archive|restore)$/.test(route) || /^behavior\/questions\/[A-Za-z0-9_-]+\/(update|archive|restore)$/.test(route)
  if (method === 'DELETE') return route === 'snapshots' || route === 'performance/real-fees' || route === 'video-links' || route === 'whatif' || route === 'day-notes/todos' || route === 'playbook'
  return method === 'GET' && /^(sessions(?:\/[A-Za-z0-9_-]+)?|round-trips|labels|entry-tags|exit-tags|snapshots(?:\/[A-Za-z0-9_-]+\/candle)?|performance(?:\/swing|\/real-fees|\/cycles(?:\/[A-Za-z0-9_-]+)?)?|data\/(historical|pre-session|options-historical|expiry)|pattern\/(strategies|categories|chart\/by-date|ohlc\/(equity|options))|behavior\/(questions|marks|marks\/by-question|stats|habit-ledger)|whatif(?:\/range)?|day-notes(?:\/todos)?|review\/(?:themes|card|cards|items|days)|playbook(?:\/strategy)?|day-scores?|day-summary|video-links(?:\/mine)?|deep-dive\/(stats\/all|practice\/(runs|evaluate)))$/.test(route)
}
function awaitNative<T>(promise:Promise<T>,signal?:AbortSignal):Promise<T> {
  if(!signal)return promise
  return new Promise((resolve,reject)=>{
    const cleanup=()=>signal.removeEventListener('abort',abort)
    const abort=()=>{cleanup();reject(new DOMException('Analysis request cancelled','AbortError'))}
    signal.addEventListener('abort',abort,{once:true})
    promise.then(value=>{cleanup();if(signal.aborted)abort();else resolve(value)},error=>{cleanup();reject(error)})
    if(signal.aborted)abort()
  })
}
export function analysisRequest(baseUrl: string, token: string, native?: AnalysisRequest, onUnauthorized?:()=>void): AnalysisRequest {
  return async <T>(path: string, method: 'GET' | 'POST' | 'DELETE', body?: unknown, signal?: AbortSignal): Promise<T> => {
    if (!validAnalysisPath(path, method)) throw new Error('Invalid analysis request')
    signal?.throwIfAborted()
    if (native) {
      try { const value=await awaitNative(native<T>(path,method,body,signal),signal);signal?.throwIfAborted();return value }
      catch(error){signal?.throwIfAborted();if(/\b401\b/.test(String(error)))onUnauthorized?.();throw error}
    }
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/api/desktop/v1/analysis/${path}`, {
      method, signal, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: method === 'POST' ? JSON.stringify(body) : undefined,
    })
    signal?.throwIfAborted()
    if(response.status===401)onUnauthorized?.()
    if (!response.ok) throw new Error(`Analysis request failed (${response.status}): ${(await response.text()).slice(0, 240)}`)
    return (response.status === 204 ? null : await response.json()) as T
  }
}
export function createAnalysisApi(request: AnalysisRequest) {
  const sessions = new Map<string, { expires: number; value: Promise<SessionDetail> }>()
  const cycles = new Map<string, PerformanceCycle>()
  const history = new AnalysisHistoryCache()
  let generation = 0
  let disposed = false
  const pending = new Set<AbortController>()
  const invalidate = () => { generation++; pending.forEach(controller => controller.abort()); pending.clear(); sessions.clear(); cycles.clear(); history.clear() }
  const scopedRequest: AnalysisRequest = async <T>(path: string, method: 'GET' | 'POST' | 'DELETE', body?: unknown, signal?: AbortSignal): Promise<T> => {
    if (disposed) throw new DOMException('Analysis account changed', 'AbortError')
    const current = generation
    const controller = new AbortController()
    const abort = () => controller.abort()
    signal?.throwIfAborted()
    signal?.addEventListener('abort', abort, { once: true })
    pending.add(controller)
    try {
      const value = await request<T>(path, method, body, controller.signal)
      controller.signal.throwIfAborted()
      if (disposed || current !== generation) throw new DOMException('Analysis request superseded', 'AbortError')
      return value
    } finally { pending.delete(controller); signal?.removeEventListener('abort', abort) }
  }
  const params = (values: Record<string, unknown>) => new URLSearchParams(Object.entries(values).filter(([,v]) => v !== undefined && v !== null && v !== '').map(([k,v]) => [k, String(v)])).toString()
  type Result<K extends keyof AnalysisApi> = Awaited<ReturnType<NonNullable<AnalysisApi[K]>>>
  const call = <K extends keyof AnalysisApi>(_key: K, path: string, query: Record<string, unknown> = {}, method: 'GET'|'POST'|'DELETE'='GET', body?:unknown):Promise<Result<K>> => {
    const url=`${path}?${params(query)}`
    const load=()=>scopedRequest<Result<K>>(url,method,body)
    return method==='GET'&&(path.startsWith('data/')||path.startsWith('pattern/ohlc/')) ? history.get(url,load) : load()
  }

  const remember = (cycle: PerformanceCycle) => { cycles.set(`${cycle.session_id}:${cycle.cycle_id}`, cycle); while (cycles.size > 200) cycles.delete(cycles.keys().next().value!) }
  const api: AnalysisApi = {
    getAnalysisSessions: opts => { invalidate(); return call('getAnalysisSessions', 'sessions', {symbol: opts?.symbol, start_date: opts?.startDate, end_date: opts?.endDate, include_shared: true, instrument_type: opts?.instrumentType, session_type: opts?.sessionType,trading_style:opts?.tradingStyle,portfolio_id:opts?.portfolioId,created_from:opts?.createdFrom,created_to:opts?.createdTo}) },
    getSessionDetail: id => {
      const cached = sessions.get(id)
      if (cached && cached.expires > Date.now()) return cached.value
      const current = generation
      const value = call('getSessionDetail', `sessions/${encodeURIComponent(id)}`).then(detail => { if (current === generation) detail.cycles?.forEach(remember); return detail }).catch(error => { if (sessions.get(id)?.value === value) sessions.delete(id); throw error })
      sessions.set(id, { expires: Date.now()+600_000, value }); while (sessions.size > 32) sessions.delete(sessions.keys().next().value!)
      return value
    },
    getRoundTrips: id => call('getRoundTrips', 'round-trips', {session_id:id}),
    getLabels: id => call('getLabels','labels',{session_id:id}),
    saveLabels: async labels => { const result = await call('saveLabels','labels',{},'POST',{labels}); invalidate(); return result },
    // Behavior questions/marks never touch cached session data, so they bypass `call` (which would also be fine) and never invalidate.
    getBehaviorQuestions: async (includeArchived = false) => (await scopedRequest<{questions: Result<'getBehaviorQuestions'>}>(`behavior/questions?include_archived=${includeArchived}`,'GET')).questions,
    addBehaviorQuestion: (text,kind) => scopedRequest('behavior/questions','POST',{text,kind}),
    updateBehaviorQuestion: (id,text) => scopedRequest(`behavior/questions/${encodeURIComponent(id)}/update`,'POST',{text}),
    archiveBehaviorQuestion: id => scopedRequest(`behavior/questions/${encodeURIComponent(id)}/archive`,'POST',{}),
    restoreBehaviorQuestion: id => scopedRequest(`behavior/questions/${encodeURIComponent(id)}/restore`,'POST',{}),
    getBehaviorMarks: async id => (await scopedRequest<{marks: Result<'getBehaviorMarks'>}>(`behavior/marks?session_id=${encodeURIComponent(id)}`,'GET')).marks,
    saveBehaviorMarks: async (id,index,answers) => (await scopedRequest<{marks: Result<'saveBehaviorMarks'>}>('behavior/marks','POST',{session_id:id,round_trip_index:index,answers})).marks,
    getEntryTags: async () => (await scopedRequest<{tags:string[]}>('entry-tags','GET')).tags,
    getExitTags: async () => (await scopedRequest<{tags:string[]}>('exit-tags','GET')).tags,
    getHistorical: (symbol,date,interval=3,days=2) => days === 0 ? Promise.resolve({symbol: symbol ?? 'NIFTY', dates:[], candles:[]}) : call('getHistorical','data/historical',{symbol,trading_date:date,interval_minutes:interval,historical_days:days}),
    getPreSession: async (symbol,date,time,interval=3) => (await history.get(`pre:${symbol}:${date}:${time}:${interval}`,()=>scopedRequest<{candles: Result<'getPreSession'>}>(`data/pre-session?${params({symbol,trading_date:date,start_time:time,interval_minutes:interval})}`,'GET'))).candles,
    getOptionsHistorical: (symbol,date,strike,expiry,right,interval=3,days=2) => call('getOptionsHistorical','data/options-historical',{symbol,date,strike,expiry,right,interval_minutes:interval,historical_days:days}),
    getExpiry: (symbol,date) => call('getExpiry','data/expiry',{symbol,date}),
    getSnapshotCandle: (sessionId, eventId, instrument, signal) => scopedRequest(`snapshots/${encodeURIComponent(eventId)}/candle?${params({session_id:sessionId,instrument})}`, 'GET', undefined, signal),
    getSnapshots: id => call('getSnapshots','snapshots',{session_id:id}),
    deleteSnapshots: async id => { await call('deleteSnapshots','snapshots',{session_id:id},'DELETE') },
    getDeepDiveStats: async () => (await scopedRequest<{dives: Result<'getDeepDiveStats'> }>('deep-dive/stats/all','GET')).dives,
    patternListStrategies: () => call('patternListStrategies','pattern/strategies'),
    patternListCategories: () => call('patternListCategories','pattern/categories'),
    patternAddStrategy: name => call('patternAddStrategy','pattern/strategies',{},'POST',{name}),
    patternAddCategory: name => call('patternAddCategory','pattern/categories',{},'POST',{name}),
    patternGetChartByDate: async (symbol,date,instrument) => { try { return await call('patternGetChartByDate','pattern/chart/by-date',{symbol,date,instrument_type:instrument}) } catch (error) { if (/\b404\b/.test(String(error))) return null; throw error } },
    patternOhlcEquity: (symbol,date,interval=3,days=2) => call('patternOhlcEquity','pattern/ohlc/equity',{symbol,date,interval_minutes:interval,days_back:days}),
    patternOhlcOptions: (symbol,date,strike,expiry,right,interval=3,days=2) => call('patternOhlcOptions','pattern/ohlc/options',{symbol,date,strike,expiry,right,interval_minutes:interval,days_back:days}),
  }
  const performance: AnalysisEnvironment['performance'] = {
    getSwingReport:(filters,signal)=>scopedRequest<any>(`performance/swing?${params(filters)}`,'GET',undefined,signal),
    getRealFees: (date, signal) => scopedRequest<RealFeesDay>(`performance/real-fees?${params({date})}`, 'GET', undefined, signal),
    saveRealFees: (date, account_id, actual_total, execution_broker) => scopedRequest<RealFeesDay>('performance/real-fees', 'POST', {date, account_id, actual_total, ...(execution_broker ? {execution_broker} : {})}),
    deleteRealFees: (date, account_id, execution_broker) => scopedRequest<RealFeesDay>(`performance/real-fees?${params({date, account_id, execution_broker})}`, 'DELETE'),
    getPerformance: (filters:PerformanceFilters,signal) => scopedRequest<PerformanceReport>(`performance?${params({...filters,include_shared:true})}`,'GET',undefined,signal),
    getHabitLedger: (filters,signal) => scopedRequest<HabitLedger>(`behavior/habit-ledger?${params(filters)}`,'GET',undefined,signal),
    getPerformanceCycles: async (filters,offset=0,signal) => { const current=generation; const page=await scopedRequest<{items:PerformanceCycle[];total:number;next_offset:number|null}>(`performance/cycles?${params({...filters,offset,include_shared:true})}`,'GET',undefined,signal); if(current===generation) page.items.forEach(remember); return page },
    getPerformanceDetail: async (cycle,enrich=false,signal) => { const current=generation; const detail=await scopedRequest<PerformanceCycle>(`performance/cycles/${encodeURIComponent(cycle.cycle_id)}?${params({session_id:cycle.session_id,enrich})}`,'GET',undefined,signal); if(current===generation) remember(detail); return detail },
  }
  return { api, performance, cycles, clear: invalidate, dispose: () => { disposed = true; invalidate() } }
}

/**
 * The Strategy Practice review API over an analysis request: only the two read-only routes the analysis allowlist has
 * (`deep-dive/practice/runs` and `.../evaluate`). Starting a practice run is on the patterns transport.
 */
export function createAnalysisPracticeApi(request: AnalysisRequest): Pick<PracticeApi, 'runs' | 'evaluate'> {
  const { runs, evaluate } = createPracticeClient((path, method, body) => request(path, method as 'GET' | 'POST' | 'DELETE', body))
  return { runs, evaluate }
}
