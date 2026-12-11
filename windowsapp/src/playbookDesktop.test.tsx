import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AnalysisEnvironment } from '../../shared/analysis/environment'
import type { PracticeHost } from '../../shared/practice/ui/host'
import type { PatternsClient } from './patternsClient'

// The chart libraries read `window` when they load, so they are imported after it is stubbed.
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
const load = async () => {
  vi.stubGlobal('window', { navigator: { userAgent: 'test' } })
  vi.stubGlobal('navigator', { userAgent: 'test' })
  const [{ useDesktopPracticeHost }, { AnalysisProvider }, { default: PlaybookScreen }] = await Promise.all([
    import('./tools/practice/desktopPractice'), import('../../shared/analysis/environment'), import('../../shared/playbook/ui/PlaybookScreen')])
  return { useDesktopPracticeHost, AnalysisProvider, PlaybookScreen }
}

// Phase 28 Sprint 47: the Playbook on the Windows app (its own main tab; Drill this opens Tools > Pattern Library > Practice).
describe('Drill this on the desktop', { timeout: 60000 }, () => {
  const hostOf = async (drill?: { drill: { category: string; strategy: string } | null; onUsed: () => void }) => {
    const { useDesktopPracticeHost } = await load()
    let host: PracticeHost | null = null
    const client = { practice: {} } as unknown as PatternsClient
    const Probe = () => { host = useDesktopPracticeHost(client, { mode: 'otm', ceCap: 0, peCap: 0, historicalDays: 3 }, async () => undefined, { sessionId: null, onOpened: () => undefined }, drill); return null }
    renderToStaticMarkup(<Probe />)
    return host as unknown as PracticeHost
  }

  it('hands the chosen strategy to the Practice start screen', async () => {
    const onUsed = vi.fn()
    const host = await hostOf({ drill: { category: 'Breakout', strategy: 'Opening range' }, onUsed })
    expect(host.drill).toEqual({ category: 'Breakout', strategy: 'Opening range' })
    host.onDrillUsed?.()
    expect(onUsed).toHaveBeenCalledOnce()
  })

  it('has no strategy chosen when nothing was asked for', async () => {
    expect((await hostOf()).drill).toBeNull()
  })
})

describe('the Playbook screen on the desktop environment', { timeout: 60000 }, () => {
  const environment = { playbook: { overview: () => new Promise(() => undefined), strategy: vi.fn(), add: vi.fn(), saveNotes: vi.fn(), remove: vi.fn() }, desktop: true, active: true } as unknown as AnalysisEnvironment

  it('renders its heading and waits for the Quiver', async () => {
    const { AnalysisProvider, PlaybookScreen } = await load()
    const html = renderToStaticMarkup(<AnalysisProvider value={environment}><PlaybookScreen historicalDays={3} /></AnalysisProvider>)
    expect(html).toContain('Playbook')
  })
})
