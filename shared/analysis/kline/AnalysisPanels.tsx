import { useEffect, useMemo, useRef, useState } from 'react'
import type { AnalysisTrade } from '../api'
import { useAnalysisEnvironment } from '../environment'
import DesktopAnalysisChart from './AnalysisChart'

import { contractTabs, type ExtraContract } from './analysisContracts'
import type { WhatIfChartExtras } from '../whatif/chartExtras'
export { contractTabs } from './analysisContracts'
export default function AnalysisPanels({ symbol, date, allTrades, historicalDays=2, getMarkerText, focusTime, labelContractMarkers, layout, pickTarget, onPick, onPickCancel, pickHint, whatIfMarkers, drawingScope, drawingsReadOnly, extraContracts, dayWeek }: {dayWeek?:boolean;extraContracts?:ExtraContract[];drawingScope?:string;drawingsReadOnly?:boolean;symbol:string;date:string;allTrades:AnalysisTrade[];historicalDays?:number;getMarkerText?:(t:AnalysisTrade,forOption?:boolean)=>string;focusTime?:number;labelContractMarkers?:boolean;layout?:'single'|'split'} & WhatIfChartExtras) {
  const environment = useAnalysisEnvironment()
  const tabs = useMemo(()=>contractTabs(allTrades,extraContracts),[allTrades,extraContracts])
  const [selected,setSelected] = useState('')
  const [pane,setPane] = useState<'underlying'|'option'>('underlying')
  const [max,setMax] = useState<'underlying'|'option'|null>(null)
  const [ratio,setRatio] = useState(50)
  const root = useRef<HTMLDivElement>(null)
  const tab = tabs.find(t=>t.key===selected) ?? tabs[0]
  useEffect(()=>{ setSelected(''); setMax(null); environment.onSelectionContextChange?.() },[symbol,date])
  useEffect(()=>{
    // The website environment has no `active` flag; only an explicitly inactive (hidden desktop) tab ignores Escape.
    if (!max || environment.active === false) return
    // Capture phase and stopImmediatePropagation: Esc first returns this chart to the pair, and the surrounding maximized view (its own Esc handler) stays.
    const escape=(e:KeyboardEvent)=>{ if(e.key==='Escape'){ e.stopImmediatePropagation(); setMax(null) } }
    window.addEventListener('keydown',escape,true); return()=>window.removeEventListener('keydown',escape,true)
  },[max,environment.active])
  // Picking a price: show the chart it is for (a phone shows one pane at a time).
  useEffect(()=>{ if(pickTarget==='option'&&tabs.length)setPane('option'); else if(pickTarget==='underlying')setPane('underlying') },[pickTarget,tabs.length])
  const drag=(clientX:number)=>{ const box=root.current?.getBoundingClientRect(); if(box)setRatio(Math.max(25,Math.min(75,100*(clientX-box.left)/box.width))) }
  return <div ref={root} className={`analysis-panels ${tabs.length?'has-options':''} ${max?'chart-maximized':''} ${layout==='single'?'is-single':''}`} data-pane={pane} data-max={max??''} style={{'--analysis-chart-split':`${ratio}%`} as React.CSSProperties}>
    {tabs.length>0 && <nav className="analysis-pane-navigation" aria-label="Chart pane"><button aria-pressed={pane==='underlying'} onClick={()=>setPane('underlying')}>Underlying</button><button aria-pressed={pane==='option'} onClick={()=>setPane('option')}>Option</button></nav>}
    <div className="analysis-underlying-pane" hidden={max==='option'}>
      {environment.active !== false && <DesktopAnalysisChart symbol={symbol} date={date} trades={allTrades} historicalDays={historicalDays} getMarkerText={getMarkerText} focusTime={focusTime} title="Underlying" dayWeek={dayWeek} drawingScope={drawingScope} drawingsReadOnly={drawingsReadOnly} pickMode={pickTarget==='underlying'} onPick={onPick} onPickCancel={onPickCancel} pickHint={pickHint} whatIfMarkers={whatIfMarkers} isMaximized={max==='underlying'} onMaximize={()=>setMax(value=>value==='underlying'?null:'underlying')} />}
    </div>
    {tabs.length>0 && <>
      <div className="analysis-chart-separator" role="separator" aria-label="Resize chart split" aria-orientation="vertical" aria-valuemin={25} aria-valuemax={75} aria-valuenow={ratio} tabIndex={0} onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();setRatio(n=>Math.max(25,Math.min(75,n+(e.key==='ArrowLeft'?-5:5))))}}} onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)} onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))drag(e.clientX)}} />
      <div className="analysis-option-pane" hidden={max==='underlying'}><nav aria-label="Exact option contracts">{tabs.map(t=><button key={t.key} title={`${t.right} ${t.strike} · ${t.expiry} · ${t.exchange??''} · ${t.product??''}`} aria-pressed={tab?.key===t.key} onClick={()=>{setSelected(t.key);environment.onSelectionContextChange?.()}}>{t.label}</button>)}</nav>
        {tab && environment.active !== false && <DesktopAnalysisChart symbol={symbol} date={date} trades={tab.trades} right={tab.right} strike={tab.strike} expiry={tab.expiry} exchange={tab.exchange} product={tab.product} historicalDays={historicalDays} getMarkerText={getMarkerText} focusTime={focusTime} labelContractMarkers={labelContractMarkers} drawingScope={drawingScope} drawingsReadOnly={drawingsReadOnly} pickMode={pickTarget==='option'} onPick={onPick} onPickCancel={onPickCancel} pickHint={pickHint} whatIfMarkers={whatIfMarkers} isMaximized={max==='option'} onMaximize={()=>setMax(value=>value==='option'?null:'option')} />}
      </div>
    </>}
  </div>
}
