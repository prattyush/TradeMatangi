import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  /** What the tile shows, for the message ("NIFTY 2026-12-03 24500 CE"). */
  label: string
  /** Called once per failure with the error and React's component stack: the app writes it to the desktop log. */
  onError?: (error: unknown, componentStack?: string) => void
  children: ReactNode
}

/**
 * One chart tile that cannot be drawn must not take the whole window down. A render or effect error inside the tile is shown here, in
 * the tile's place, with a Retry button; the toolbar, the other tiles and the trading controls stay up. The window-wide boundary
 * (`WindowErrorBoundary`) is only the last resort.
 */
export class TileErrorBoundary extends Component<Props, { error: string }> {
  state = { error: '' }
  static getDerivedStateFromError(error: unknown) { return { error: error instanceof Error ? error.message : String(error) } }
  componentDidCatch(error: unknown, info: ErrorInfo) {
    try { this.props.onError?.(error, info.componentStack ?? undefined) } catch { /* logging must never fail the fallback */ }
  }
  render() {
    if (!this.state.error) return this.props.children
    return <div className="workspace-tile tile-error" role="alert">
      <strong>This chart could not be drawn</strong>
      {this.props.label && <span>{this.props.label}</span>}
      <small>{this.state.error}</small>
      <button type="button" onClick={() => this.setState({ error: '' })}>Retry</button>
    </div>
  }
}
