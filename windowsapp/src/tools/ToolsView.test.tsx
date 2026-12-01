import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

vi.mock('./VideoMaker', () => ({ default: () => <div>video</div> }))
vi.mock('./PatternLibrary', () => ({ default: () => <div>patterns</div> }))
vi.mock('./ChartStructures', () => ({ default: () => <div>structures</div> }))

const stored = (value: string | null) => vi.stubGlobal('localStorage', { getItem: () => value, setItem: () => undefined })
const render = async () => {
  const { default: ToolsView } = await import('./ToolsView')
  return renderToStaticMarkup(<ToolsView viewSelector={null} baseUrl="http://x" token="t" onUnauthorized={() => undefined} active />)
}

describe('ToolsView tools list', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('shows the list by default, with a button to hide it', async () => {
    stored(null)
    const html = await render()
    expect(html).not.toContain('list-collapsed')
    expect(html).toContain('aria-label="Hide the tools list"')
    expect(html).toContain('aria-expanded="true"')
    expect(html).toContain('Trading Video Maker')
  })

  it('comes back hidden when it was hidden last time, naming the current tool in the bar', async () => {
    stored('1')
    const html = await render()
    expect(html).toContain('tools-view list-collapsed')
    expect(html).toContain('aria-label="Show the tools list"')
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain('Tools · Trading Video Maker')
    expect(html).toMatch(/<aside[^>]*hidden/)
  })

  it('works when local storage is unavailable', async () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } })
    expect(await render()).not.toContain('list-collapsed')
  })
})
