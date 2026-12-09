import ReviewView from './ReviewView'

/** Review over the whole window (website and webapp), like the Summary: a dialog with the theme filter and the days that carry them. */
export default function ReviewModal({ onClose, ...defaults }: { onClose: () => void; defaultSymbol?: string; defaultMode?: string }) {
  return <div className="sm-overlay" role="dialog" aria-modal="true" aria-label="Review">
    <header className="sm-overlay-head">
      <div><span className="sm-eyebrow">TRADE MATANGI / ANALYSIS</span><h1>Review</h1></div>
      <button type="button" className="sm-close" aria-label="Close review" onClick={onClose}>×</button>
    </header>
    <div className="sm-overlay-body"><ReviewView {...defaults} /></div>
  </div>
}
