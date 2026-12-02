import { useEffect, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { clearNotifications, flashError, flushNotifications, getNotifications, markNotificationsRead, subscribeNotifications } from './notifications'
import ToastHost from './ToastHost'
import './notifications.css'
export interface HistoryRequest { notificationId?: string }

/** The header's history button with its unread badge. Errors themselves are toasts (`ToastHost`), not a line in the header. */
export function NotificationHeadline({ onOpenHistory }: {onOpenHistory: (id?: string) => void}) {
  const state=useSyncExternalStore(subscribeNotifications,getNotifications)
  const unread=state.records.filter(item=>item.unread&&(item.level==='error'||item.level==='warning')).length
  return <div className="notification-header" aria-label="Trading messages">
    <span className="notification-headline-empty" />
    <button className="notification-toggle" aria-label={`Message history${unread?`, ${unread} unread alerts`:''}`} title="Message history · latest 100 messages" onClick={()=>onOpenHistory()}>⚠{unread>0&&<span>{unread}</span>}</button>
  </div>
}

/** Header-only launcher: no headline, spacer or fixed overlay over charts. */
export function NotificationIcon({ onOpenHistory }: { onOpenHistory: () => void }) {
  const state = useSyncExternalStore(subscribeNotifications, getNotifications)
  const unread = state.records.filter(item => item.unread && (item.level === 'error' || item.level === 'warning')).length
  return <button type="button" className={`notification-toggle notification-icon-launcher${unread ? ' notification-icon-unread' : ''}`} aria-label={`Message history${unread ? `, ${unread} unread alerts` : ''}`} title="Message history · latest 100 messages" onClick={onOpenHistory}>
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3L2 21h20L12 3z M12 9v5 M12 17v.1" /></svg>
    {unread > 0 && <span>{unread}</span>}
  </button>
}

const time = (timestamp: number) => new Date(timestamp).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })
export default function NotificationCenter({ request, onRequestChange, showLauncher=true, source="Website" }: {request?: HistoryRequest | null; onRequestChange?: (request:HistoryRequest|null)=>void; showLauncher?:boolean; source?:string}) {
  const state=useSyncExternalStore(subscribeNotifications,getNotifications)
  const [ownRequest,setOwnRequest]=useState<HistoryRequest|null>(null); const [errorsOnly,setErrorsOnly]=useState(false)
  const selection=request===undefined?ownRequest:request
  const setSelection=onRequestChange??setOwnRequest
  const open=selection!=null
  useEffect(()=>{
    if(!selection)return
    markNotificationsRead()
    if(!selection.notificationId)return
    setErrorsOnly(false)
    const id=selection.notificationId
    const frame=requestAnimationFrame(()=>document.getElementById(`message-${id}`)?.scrollIntoView({block:'nearest'}))
    return()=>cancelAnimationFrame(frame)
  },[selection])
  useEffect(() => {
    const onError = (event: ErrorEvent) => flashError(event.error ?? event.message, source)
    const onRejection = (event: PromiseRejectionEvent) => flashError(event.reason, source)
    window.addEventListener('pagehide', flushNotifications)
    window.addEventListener('error', onError); window.addEventListener('unhandledrejection', onRejection)
    return () => { window.removeEventListener('pagehide', flushNotifications); window.removeEventListener('error', onError); window.removeEventListener('unhandledrejection', onRejection) }
  }, [source])
  useEffect(()=>{if(!open)return;const close=(e:KeyboardEvent)=>{if(e.key==='Escape'){e.stopPropagation();setSelection(null)}};document.addEventListener('keydown',close,true);return()=>document.removeEventListener('keydown',close,true)},[open,setSelection])
  const download=()=>{const blob=new Blob([JSON.stringify(state.records,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=`tradematangi-messages-${new Date().toISOString().slice(0,10)}.json`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
  return <>
    <ToastHost onOpenHistory={id=>setSelection({notificationId:id})} />
    {showLauncher&&<div className="notification-standalone"><NotificationHeadline onOpenHistory={id=>{setSelection({notificationId:id})}} /></div>}
    {createPortal(<>
      {open&&<section className="notification-history" role="dialog" aria-modal="false" aria-label="Message history"><header><strong>Message history</strong><button aria-label="Close message history" onClick={()=>setSelection(null)}>×</button></header><p>Latest 100 messages · saved in this browser for 7 days · times in IST</p><nav><label><input type="checkbox" checked={errorsOnly} onChange={e=>setErrorsOnly(e.target.checked)}/> Errors / warnings only</label><button onClick={download} disabled={!state.records.length}>Download</button><button onClick={()=>{if(confirm('Clear message history for this account in this browser?'))clearNotifications()}} disabled={!state.records.length}>Clear</button><button onClick={markNotificationsRead}>Mark read</button></nav><div className="notification-history-list">{state.records.filter(n=>!errorsOnly||n.level==='error'||n.level==='warning').map(n=><article id={`message-${n.id}`} key={n.id} className={`notification-${n.level}`}><strong>{n.source} · {n.level}{n.count>1?` · ${n.count} occurrences`:''}{n.unread?' · unread':''}</strong><time>{time(n.lastAt)} IST</time><p>{n.message}</p>{n.count>1&&<small>First: {time(n.firstAt)} IST</small>}{n.sessionId&&<small>{n.symbol} · {n.mode} · Session {n.sessionId}</small>}</article>)}{!state.records.some(n=>!errorsOnly||n.level==='error'||n.level==='warning')&&<p>No messages recorded.</p>}</div></section>}
    </>,document.body)}
  </>
}
