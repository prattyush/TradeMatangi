import { useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { dismissNotification, getNotifications, holdNotification, releaseNotification, subscribeNotifications } from './notifications'
import './notifications.css'

/** The most toasts on screen at once; older ones are still in the message history. */
export const MAX_TOASTS = 3

/**
 * Errors (and guardrail blocks) as toasts under the header: the source and the whole message, no button, each gone by itself after
 * `TOAST_MS`. The pointer over a toast holds it; a click opens the message history on it.
 */
export default function ToastHost({ onOpenHistory }: { onOpenHistory: (id: string) => void }) {
  const state = useSyncExternalStore(subscribeNotifications, getNotifications)
  const toasts = state.visible.slice(-MAX_TOASTS).flatMap(id => state.records.find(record => record.id === id) ?? [])
  if (!toasts.length) return null
  return createPortal(
    <div className="toast-host" aria-label="Messages">
      {toasts.map(toast => (
        <div key={toast.id} role="alert" className={`toast notification-${toast.level}`} data-testid="toast" title="Click to open the message history"
          onMouseEnter={() => holdNotification(toast.id)} onMouseLeave={() => releaseNotification(toast.id)}
          onClick={() => { dismissNotification(toast.id); onOpenHistory(toast.id) }}>
          <strong>{toast.source}{toast.count > 1 ? ` ×${toast.count}` : ''}</strong>
          <span>{toast.message}</span>
        </div>
      ))}
    </div>,
    document.body,
  )
}
