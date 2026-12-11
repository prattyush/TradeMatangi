import { describe, it, expect, vi } from 'vitest'
import { analysisRequest, createAnalysisApi, validAnalysisPath, type AnalysisRequest } from './analysisApi'
import type { SessionDetail } from '../../shared/analysis/api'

const detail = { cycles: [] } as unknown as SessionDetail

describe('desktop analysis transport', () => {
  it('restricts reads and writes to the analysis allowlist', () => {
    for (const path of ['../orders', '/sessions', 'data/%2e%2e/orders', 'sessions#other', 'orders']) expect(validAnalysisPath(path, 'GET')).toBe(false)
    expect(validAnalysisPath('labels', 'POST')).toBe(true)
    // What If: saved scenarios (the exact path, plus a read-only date-range list).
    for (const method of ['GET', 'POST', 'DELETE']) expect(validAnalysisPath('whatif', method)).toBe(true)
    expect(validAnalysisPath('whatif/range?start=2026-11-01', 'GET')).toBe(true)
    // Phase 27: day notes and TODOs, exact paths; writes are POST (and DELETE on the TODO list), never PUT.
    expect(validAnalysisPath('day-notes?date=2026-11-19', 'GET')).toBe(true)
    expect(validAnalysisPath('day-notes', 'POST')).toBe(true)
    for (const method of ['GET', 'POST', 'DELETE']) expect(validAnalysisPath('day-notes/todos', method)).toBe(true)
    expect(validAnalysisPath('day-notes/todos?todo_id=abc&date=2026-11-19', 'DELETE')).toBe(true)
    expect(validAnalysisPath('day-notes/todos/status', 'POST')).toBe(true)
    for (const [path, method] of [['day-notes', 'DELETE'], ['day-notes', 'PUT'], ['day-notes/todos/status', 'GET'], ['day-notes/todos/status', 'DELETE'], ['day-notes/todos', 'PUT']]) expect(validAnalysisPath(path, method)).toBe(false)
    for (const path of ['day-notes/', 'day-notes/extra', 'day-notes/todos/x', 'day-notes/../labels', 'day-notes%2Ftodos', 'daynotes']) for (const method of ['GET', 'POST', 'DELETE']) expect(validAnalysisPath(path, method)).toBe(false)
    // Phase 28: the Playbook, exact paths (GET the Quiver and a strategy, POST add and notes, DELETE removes), never PUT.
    expect(validAnalysisPath('playbook?include_practice=true', 'GET')).toBe(true)
    expect(validAnalysisPath('playbook/strategy?category=A&strategy=B&session_types=real,paper', 'GET')).toBe(true)
    for (const path of ['playbook', 'playbook/notes']) { expect(validAnalysisPath(path, 'POST')).toBe(true); expect(validAnalysisPath(path, 'PUT')).toBe(false) }
    expect(validAnalysisPath('playbook?category=A&strategy=B', 'DELETE')).toBe(true)
    for (const [path, method] of [['playbook/notes', 'GET'], ['playbook/notes', 'DELETE'], ['playbook/strategy', 'POST'], ['playbook/strategy', 'DELETE'], ['playbook', 'PUT']]) expect(validAnalysisPath(path, method)).toBe(false)
    for (const path of ['playbook/', 'playbook/extra', 'playbook/strategy/x', 'playbook/../labels', 'playbook%2Fnotes', 'playbooks', 'playbook/notes/x']) for (const method of ['GET', 'POST', 'DELETE']) expect(validAnalysisPath(path, method)).toBe(false)
    // Phase 27: the day score is read only (a single day and a range).
    for (const path of ['day-score?date=2026-11-19&mode=paper', 'day-scores?mode=sim', 'day-scores?start=2026-11-01&end=2026-11-30&compute=true', 'day-score', 'day-scores']) {
      expect(validAnalysisPath(path, 'GET')).toBe(true)
      for (const method of ['POST', 'DELETE', 'PUT']) expect(validAnalysisPath(path, method)).toBe(false)
    }
    for (const path of ['day-score/', 'day-score/x', 'day-scores/x', 'day-score/../labels', 'dayscore']) expect(validAnalysisPath(path, 'GET')).toBe(false)
    // Phase 27: the Summary's day cards are one read-only route (the Stats filters as its query).
    for (const path of ['day-summary', 'day-summary?start_date=2026-11-01&end_date=2026-11-30&session_type=real&symbol=NIFTY']) {
      expect(validAnalysisPath(path, 'GET')).toBe(true)
      for (const method of ['POST', 'DELETE', 'PUT']) expect(validAnalysisPath(path, method)).toBe(false)
    }
    for (const path of ['day-summary/', 'day-summary/x', 'day-summary/../labels', 'daysummary', 'day-summaries']) expect(validAnalysisPath(path, 'GET')).toBe(false)
    // Phase 28: Trade Review themes: reads are GET, every write is a POST on an exact path.
    expect(validAnalysisPath('review/themes?include_archived=true', 'GET')).toBe(true)
    for (const path of ['review/card?date=2026-12-01&mode=paper&symbol=NIFTY', 'review/cards?start_date=2026-12-01', 'review/items?themes=a,b&match=all', 'review/days?themes=a&match=any&mode=paper']) {
      expect(validAnalysisPath(path, 'GET')).toBe(true)
      for (const method of ['POST', 'DELETE', 'PUT']) expect(validAnalysisPath(path, method)).toBe(false)
    }
    for (const path of ['review/themes', 'review/themes/rename', 'review/themes/archive', 'review/themes/restore', 'review/day', 'review/trades']) {
      expect(validAnalysisPath(path, 'POST')).toBe(true)
      for (const method of ['DELETE', 'PUT']) expect(validAnalysisPath(path, method)).toBe(false)
    }
    for (const path of ['review/day', 'review/trades', 'review/themes/rename', 'review/themes/archive', 'review/themes/restore']) expect(validAnalysisPath(path, 'GET')).toBe(false)
    for (const path of ['review', 'review/', 'review/themes/x', 'review/themes/', 'review/day/', 'review/../labels', 'review%2Fthemes', 'reviews/days', 'review/themes/rename/x']) for (const method of ['GET', 'POST', 'DELETE']) expect(validAnalysisPath(path, method)).toBe(false)
    // Phase 26: the Deep Dive percentages for the label forms are one read-only route.
    expect(validAnalysisPath('deep-dive/stats/all', 'GET')).toBe(true)
    for (const method of ['POST', 'DELETE']) expect(validAnalysisPath('deep-dive/stats/all', method)).toBe(false)
    for (const path of ['deep-dive/stats', 'deep-dive/dives', 'deep-dive/setup', 'deep-dive/tags', 'deep-dive/stats/all/x']) expect(validAnalysisPath(path, 'GET')).toBe(false)
    // Strategy Practice: the review and the run list are read-only analysis routes; picking and the strategy list are on the patterns transport.
    for (const path of ['deep-dive/practice/runs', 'deep-dive/practice/evaluate', 'deep-dive/practice/evaluate?session_id=abc']) {
      expect(validAnalysisPath(path, 'GET')).toBe(true)
      for (const method of ['POST', 'DELETE', 'PUT']) expect(validAnalysisPath(path, method)).toBe(false)
    }
    for (const path of ['deep-dive/practice', 'deep-dive/practice/pick', 'deep-dive/practice/strategies', 'deep-dive/practice/evaluate/x', 'deep-dive/practice/runs/x', 'deep-dive/practice/../labels']) expect(validAnalysisPath(path, 'GET')).toBe(false)
    expect(validAnalysisPath('deep-dive/practice/pick', 'POST')).toBe(false)
    expect(validAnalysisPath('whatif/range', 'POST')).toBe(false)
    expect(validAnalysisPath('whatif', 'PUT')).toBe(false)
    for (const path of ['whatif/extra', 'whatif/', 'whatif/../labels', 'what-if']) expect(validAnalysisPath(path, 'GET')).toBe(false)
    expect(validAnalysisPath('sessions', 'POST')).toBe(false)
    for (const path of ['pattern/strategies', 'pattern/categories?']) expect(validAnalysisPath(path, 'POST')).toBe(true)
    for (const path of ['pattern/chart', 'pattern/ohlc/equity', 'pattern/strategies/extra']) expect(validAnalysisPath(path, 'POST')).toBe(false)
    expect(validAnalysisPath('snapshots?session_id=owned', 'DELETE')).toBe(true)
  })
  it('allows only the exact behavior question, mark and stats routes', () => {
    for (const path of ['behavior/questions', 'behavior/marks']) {
      expect(validAnalysisPath(path, 'GET')).toBe(true)
      expect(validAnalysisPath(path, 'POST')).toBe(true)
      expect(validAnalysisPath(path, 'DELETE')).toBe(false)
      expect(validAnalysisPath(path, 'PUT')).toBe(false)
    }
    expect(validAnalysisPath('behavior/stats?symbol=NIFTY', 'GET')).toBe(true)
    expect(validAnalysisPath('behavior/habit-ledger?start_date=2026-10-01&symbol=NIFTY', 'GET')).toBe(true)
    for (const method of ['POST', 'PUT', 'DELETE']) expect(validAnalysisPath('behavior/habit-ledger', method)).toBe(false)
    expect(validAnalysisPath('behavior/habit-ledger/extra', 'GET')).toBe(false)
    expect(validAnalysisPath('behavior/marks/by-question?question_id=abc', 'GET')).toBe(true)
    expect(validAnalysisPath('behavior/stats', 'POST')).toBe(false)
    for (const action of ['update', 'archive', 'restore']) {
      expect(validAnalysisPath(`behavior/questions/abc123-_X/${action}`, 'POST')).toBe(true)
      expect(validAnalysisPath(`behavior/questions/abc123/${action}`, 'GET')).toBe(false)
    }
    for (const path of ['behavior/questions/abc/delete', 'behavior/questions//archive', 'behavior/questions/a%2Fb/archive', 'behavior/questions/../archive', 'behavior/questions/abc/archive/extra', 'behavior/other', 'behavior/marks/extra', 'behavior/stats/extra']) {
      expect(validAnalysisPath(path, 'POST')).toBe(false)
      expect(validAnalysisPath(path, 'GET')).toBe(false)
    }
  })
  it('registers a new category or strategy through the allowlisted POST routes', async () => {
    const request = vi.fn().mockResolvedValue({ categories: ['Trend'] }) as unknown as AnalysisRequest
    const adapter = createAnalysisApi(request)
    await expect(adapter.api.patternAddCategory('Trend')).resolves.toEqual({ categories: ['Trend'] })
    await adapter.api.patternAddStrategy('ORB')
    expect(request).toHaveBeenNthCalledWith(1, 'pattern/categories?', 'POST', { name: 'Trend' }, expect.anything())
    expect(request).toHaveBeenNthCalledWith(2, 'pattern/strategies?', 'POST', { name: 'ORB' }, expect.anything())
  })
  it('fences a late native response after cancellation', async () => {
    let resolve!: (value: unknown) => void
    const native = (() => new Promise(r => { resolve = r })) as AnalysisRequest
    const controller = new AbortController()
    const result = analysisRequest('http://localhost', '', native)('sessions', 'GET', undefined, controller.signal)
    controller.abort(); resolve([])
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  })
  it('does not let old account requests resolve successfully', async () => {
    let resolve!: (value: unknown) => void
    let signal: AbortSignal | undefined
    const request = ((_path, _method, _body, currentSignal) => { signal = currentSignal; return new Promise(r => { resolve = r }) }) as AnalysisRequest
    const adapter = createAnalysisApi(request)
    const result = adapter.api.getSessionDetail('session')
    adapter.dispose()
    expect(signal?.aborted).toBe(true)
    resolve(detail)
    await expect(result).rejects.toMatchObject({ name: 'AbortError' })
    await expect(adapter.api.getLabels('session')).rejects.toMatchObject({ name: 'AbortError' })
  })
  it('memoizes detail and retries a failed read', async () => {
    const request = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(detail) as unknown as AnalysisRequest
    const adapter = createAnalysisApi(request)
    await expect(adapter.api.getSessionDetail('session')).rejects.toThrow('offline')
    await adapter.api.getSessionDetail('session')
    await adapter.api.getSessionDetail('session')
    expect(request).toHaveBeenCalledTimes(2)
  })
  it('uses exact website history parameter names and units', async () => {
    const request = vi.fn().mockResolvedValue({ candles: [] }) as unknown as AnalysisRequest
    const adapter = createAnalysisApi(request)
    await adapter.api.getOptionsHistorical('NIFTY', '2026-10-06', 25000, '2026-10-08', 'CE', 3, 2)
    const path = (request as ReturnType<typeof vi.fn>).mock.calls[0][0] as string
    const query = new URLSearchParams(path.split('?')[1])
    expect(query.get('date')).toBe('2026-10-06')
    expect(query.get('expiry')).toBe('2026-10-08')
    expect(query.get('strike')).toBe('25000')
    expect(query.get('interval_minutes')).toBe('3')
  })
})

it('rejects an aborted native call promptly and fences a late unauthorized response', async () => {
  let reject!: (reason:unknown)=>void
  const native=(()=>new Promise((_resolve,fail)=>{reject=fail})) as AnalysisRequest
  const unauthorized=vi.fn(),controller=new AbortController()
  const result=analysisRequest('http://localhost','',native,unauthorized)('sessions','GET',undefined,controller.signal)
  controller.abort()
  await expect(result).rejects.toMatchObject({name:'AbortError'})
  reject(new Error('Analysis request failed (401): expired'))
  await Promise.resolve()
  expect(unauthorized).not.toHaveBeenCalled()
})
it('reports active native authentication expiry',async()=>{
  const unauthorized=vi.fn()
  const native=vi.fn().mockRejectedValue(new Error('Analysis request failed (401): expired')) as unknown as AnalysisRequest
  await expect(analysisRequest('http://localhost','',native,unauthorized)('sessions','GET')).rejects.toThrow('401')
  expect(unauthorized).toHaveBeenCalledTimes(1)
})


describe('Real analytics fee metadata routes', () => {
  it('permits only the exact correction endpoint and scopes its transport', async () => {
    for (const method of ['GET', 'POST', 'DELETE']) expect(validAnalysisPath('performance/real-fees?date=2026-10-09', method)).toBe(true)
    expect(validAnalysisPath('performance/real-fees/orders', 'POST')).toBe(false)
    expect(validAnalysisPath('performance/cycles', 'POST')).toBe(false)
    const request = vi.fn().mockResolvedValue({date:'2026-10-09',accounts:[]}) as unknown as AnalysisRequest
    const adapter = createAnalysisApi(request)
    await adapter.performance.saveRealFees!('2026-10-09','account',12.34)
    expect(request).toHaveBeenCalledWith('performance/real-fees','POST',{date:'2026-10-09',account_id:'account',actual_total:12.34},expect.any(AbortSignal))
  })
})


describe('snapshot candle transport', () => {
  it('allows only the exact read route and carries event, session and contract side', async () => {
    expect(validAnalysisPath('snapshots/event-one/candle?session_id=s&instrument=CE','GET')).toBe(true)
    for(const method of ['POST','DELETE','PUT'])expect(validAnalysisPath('snapshots/event-one/candle',method)).toBe(false)
    for(const path of ['snapshots/event-one','snapshots/../candle','snapshots/event-one/candle/extra'])expect(validAnalysisPath(path,'GET')).toBe(false)
    const request=vi.fn().mockResolvedValue({candle:null}) as unknown as AnalysisRequest
    const adapter=createAnalysisApi(request)
    await adapter.api.getSnapshotCandle!('session-one','event-one','PE')
    expect(request).toHaveBeenCalledWith('snapshots/event-one/candle?session_id=session-one&instrument=PE','GET',undefined,expect.any(AbortSignal))
  })
  it('rejects an event candle reply after an account change', async () => {
    let resolve!:(value:unknown)=>void
    const request=(()=>new Promise(r=>{resolve=r})) as AnalysisRequest
    const adapter=createAnalysisApi(request)
    const pending=adapter.api.getSnapshotCandle!('s','e','underlying')
    adapter.dispose();resolve({candle:null})
    await expect(pending).rejects.toMatchObject({name:'AbortError'})
  })
})

it('sends broker scope for Day charges without changing legacy requests', async () => {
  const request = vi.fn().mockResolvedValue({date:'2026-10-09',accounts:[]}) as unknown as AnalysisRequest
  const adapter = createAnalysisApi(request)
  await adapter.performance.saveRealFees!('2026-10-09','shared-id',12,'kite')
  expect(request).toHaveBeenCalledWith('performance/real-fees','POST',{date:'2026-10-09',account_id:'shared-id',actual_total:12,execution_broker:'kite'},expect.any(AbortSignal))
  await adapter.performance.deleteRealFees!('2026-10-09','shared-id','kite')
  expect(request).toHaveBeenCalledWith('performance/real-fees?date=2026-10-09&account_id=shared-id&execution_broker=kite','DELETE',undefined,expect.any(AbortSignal))
})

it('sends the Run on days of the session list as created_from and created_to, and drops empty filters', async () => {
  const request = vi.fn().mockResolvedValue([])
  const { api } = createAnalysisApi(request as unknown as AnalysisRequest)
  await api.getAnalysisSessions({ symbol: 'NIFTY', startDate: '', endDate: '', createdFrom: '2026-10-11', createdTo: '2026-10-12' })
  const path = request.mock.calls[0][0] as string
  expect(path).toBe('sessions?symbol=NIFTY&include_shared=true&created_from=2026-10-11&created_to=2026-10-12')
  expect(validAnalysisPath(path, 'GET')).toBe(true)
  await api.getAnalysisSessions({ symbol: 'NIFTY' })
  expect(request.mock.calls[1][0]).toBe('sessions?symbol=NIFTY&include_shared=true')
})
