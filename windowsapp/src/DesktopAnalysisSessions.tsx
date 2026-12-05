import { useEffect, useMemo, useRef, useState } from 'react'
import { GroupCard, groupSessions } from '../../shared/analysis/TradeAnalysis'
import type { SessionSummary } from '../../shared/analysis/api'
import { useAnalysisEnvironment } from '../../shared/analysis/environment'
import LabelProgressBadge from '../../shared/analysis/labeling/LabelProgressBadge'
import { dayTone, SessionDayButton, signedMoney } from './SessionDayButton'

export interface NavigatorControl {
  collapsed: boolean
  /** `remember` is false for the automatic hide after picking a day in a narrow window (only the user's own toggle is saved). */
  setCollapsed: (collapsed: boolean, remember: boolean) => void
  /** The day being worked on, for the nav row while the panel is hidden. */
  onSelectedChange?: (label: string) => void
}

export default function DesktopAnalysisSessions({initialPortfolioId,navigator}:{initialPortfolioId?:string;navigator:NavigatorControl}) {
  const {collapsed,setCollapsed:setNavigatorCollapsed,onSelectedChange}=navigator
  const environment=useAnalysisEnvironment(); const api=environment.api
  const today = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata'}).format(new Date())
  const [filters,setFilters]=useState({tradingStyle:initialPortfolioId?'swing':'',portfolioId:initialPortfolioId??'',symbol:'',instrumentType:'',sessionType:'',startDate:new Date(Date.parse(today+'T00:00:00Z')-29*86400000).toISOString().slice(0,10),endDate:today,createdFrom:'',createdTo:''})
  const [sessions,setSessions]=useState<SessionSummary[]>([])
  // Strategy Practice runs: listed with the others, left out, or the only ones; never part of the totals unless only they are shown.
  const [practice,setPractice]=useState<'include'|'exclude'|'only'>('include')
  const [selected,setSelected]=useState('')
  const [error,setError]=useState('');const [loading,setLoading]=useState(false)
  const [refresh,setRefresh]=useState(0);const [width,setWidth]=useState(300);
  const request=useRef(0);const root=useRef<HTMLDivElement>(null)
  const groups=useMemo(()=>groupSessions(sessions.filter(s=>practice==='include'||(practice==='only'?Boolean(s.practice):!s.practice))),[sessions,practice])
  const counted=practice==='only'?groups:groups.filter(g=>!g.practice)
  const current=groups.find(g=>g.key===selected) ?? groups[0]
  useEffect(()=>{
    let cancelled=false;const revision=++request.current
    setLoading(true);setError('')
    void api.getAnalysisSessions(filters).then(rows=>{if(!cancelled&&revision===request.current){setSessions(rows);environment.onSelectionContextChange?.()}}).catch(reason=>{if(!cancelled&&revision===request.current&&reason?.name!=='AbortError')setError(String(reason))}).finally(()=>{if(!cancelled&&revision===request.current)setLoading(false)})
    return()=>{cancelled=true}
  },[api,filters,refresh])
  useEffect(()=>{onSelectedChange?.(current?`${current.date} · ${current.symbol} · ${signedMoney(current.totalPnl)}`:'')},[current?.key,current?.totalPnl,onSelectedChange])
  const navigate=(action:()=>void)=>{if(environment.confirmDiscard?.()===false)return;environment.onSelectionContextChange?.();action()}
  const field=(key:keyof typeof filters,value:string)=>navigate(()=>setFilters(old=>({...old,[key]:value})))
  // Run on picks sessions by the day they were run; the default last-30-days market-date range would hide older replayed dates, so a run-on day clears it.
  const runOn=(key:'createdFrom'|'createdTo',value:string)=>navigate(()=>setFilters(old=>({...old,[key]:value,...(value?{startDate:'',endDate:''}:{})})))
  const runOnApplies=filters.sessionType!=='paper'&&filters.sessionType!=='real'
  return <div className={`analysis-session-workspace ${collapsed?'navigator-collapsed':''}`} ref={root} style={{'--analysis-navigator-width':`${width}px`} as React.CSSProperties}>
    <header className="analysis-session-filters">
      <label>Trading style<select aria-label="Analysis trading style" value={filters.tradingStyle} onChange={e=>{field('tradingStyle',e.target.value);field('portfolioId','')}}><option value="">All styles</option><option value="intraday">Day trading</option><option value="swing">Swing trading</option></select></label>{filters.tradingStyle==='swing'&&<label>Portfolio<select aria-label="Analysis portfolio" value={filters.portfolioId} onChange={e=>field('portfolioId',e.target.value)}><option value="">All</option>{[...new Set([filters.portfolioId,...sessions.map(s=>s.portfolio_id)].filter(Boolean))].map(id=><option key={id} value={id}>{id}</option>)}</select></label>}
      <label>Symbol<select aria-label="Analysis symbol" value={filters.symbol} onChange={e=>field('symbol',e.target.value)}><option value="">All symbols</option>{[...new Set(['NIFTY','BSESEN','TATPOW','TATMOT','RELIND',...sessions.map(s=>s.symbol)])].map(s=><option key={s}>{s}</option>)}</select></label>
      <label>Instrument<select aria-label="Analysis instrument" value={filters.instrumentType} onChange={e=>field('instrumentType',e.target.value)}><option value="">All instruments</option><option value="equity">Equity</option><option value="options">Options</option></select></label>
      <label>Mode<select aria-label="Analysis mode" value={filters.sessionType} onChange={e=>{const value=e.target.value;navigate(()=>setFilters(old=>({...old,sessionType:value,...(value==='paper'||value==='real'?{createdFrom:'',createdTo:''}:{})})))}}><option value="">All modes</option><option value="paper">Paper</option><option value="real">Real</option><option value="sim">Replay</option><option value="stepwise">Stepwise</option></select></label>
      <label>From<input aria-label="Analysis from date" type="date" value={filters.startDate} onChange={e=>field('startDate',e.target.value)}/></label><label>Through<input aria-label="Analysis through date" type="date" value={filters.endDate} onChange={e=>field('endDate',e.target.value)}/></label>
      <label title="Pick sessions by the day you ran them (replay and stepwise can replay any older market date). Choosing a day clears From and Through. Paper and Real run on their market date, so use From and Through for them.">Run on: from<input aria-label="Analysis run on from date" type="date" disabled={!runOnApplies} value={filters.createdFrom} onChange={e=>runOn('createdFrom',e.target.value)}/></label><label>to<input aria-label="Analysis run on through date" type="date" disabled={!runOnApplies} value={filters.createdTo} onChange={e=>runOn('createdTo',e.target.value)}/></label>
      <label>Practice<select aria-label="Analysis practice runs" value={practice} onChange={e=>navigate(()=>setPractice(e.target.value as 'include'|'exclude'|'only'))}><option value="include">Include</option><option value="exclude">Exclude</option><option value="only">Only</option></select></label>
      <button disabled={loading} onClick={()=>navigate(()=>setRefresh(n=>n+1))}>Refresh</button>
    </header>
    <aside id="analysis-session-navigator" className="analysis-session-navigator" aria-label="Session navigator"><p title={counted.length<groups.length?`${groups.length-counted.length} practice run(s) not counted`:undefined}>{groups.length} groups · <b className={`day-pnl ${dayTone(counted.reduce((sum,g)=>sum+g.totalPnl,0))}`}>{signedMoney(counted.reduce((sum,g)=>sum+g.totalPnl,0))}</b></p>{groups.map(group=><SessionDayButton key={group.key} group={group} badge={group.trading_style!=='swing'?<LabelProgressBadge sessionIds={group.sessions.map(s=>s.session_id)}/>:undefined} pressed={current?.key===group.key} onSelect={()=>navigate(()=>{setSelected(group.key);if(window.innerWidth<1100)setNavigatorCollapsed(true,false)})}/>)}</aside>
    <div className="analysis-navigator-separator" role="separator" aria-label="Resize session navigator" aria-orientation="vertical" aria-valuemin={240} aria-valuemax={480} aria-valuenow={width} tabIndex={0} onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();setWidth(n=>Math.max(240,Math.min(480,n+(e.key==='ArrowLeft'?-20:20))))}}} onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)} onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId)){const box=root.current?.getBoundingClientRect();if(box)setWidth(Math.max(240,Math.min(480,e.clientX-box.left)))}}}/>
    <div className="analysis-selected-session" aria-label="Selected session">
      {loading&&<p role="status">Reading sessions…</p>}{error&&<p role="alert">{error}<button onClick={()=>setRefresh(n=>n+1)}>Retry</button></p>}
      {!loading&&!error&&!current&&<p>No executions for these filters.</p>}
      {current&&!error&&<GroupCard key={`${current.key}:${refresh}:${JSON.stringify(filters)}`} group={current} historicalDays={environment.historicalDays} initiallyExpanded />}
    </div>
  </div>
}
