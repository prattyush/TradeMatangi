import { afterEach, describe, expect, it, vi } from 'vitest'
import { NAVIGATOR_COLLAPSED_KEY, navigatorToggleLabel, readNavigatorCollapsed, saveNavigatorCollapsed } from './analysisNavigator'

function stubStorage(initial: Record<string, string> = {}) {
  const store = { ...initial }
  vi.stubGlobal('localStorage', { getItem: (key: string) => store[key] ?? null, setItem: (key: string, value: string) => { store[key] = value } })
  return store
}
afterEach(() => vi.unstubAllGlobals())

describe('the Analysis dates panel toggle', () => {
  it('starts open on a wide window and hidden on a narrow one when nothing is saved', () => {
    stubStorage()
    expect(readNavigatorCollapsed(1400)).toBe(false)
    expect(readNavigatorCollapsed(1000)).toBe(true)
  })
  it('remembers the user choice whatever the window width', () => {
    const store = stubStorage()
    saveNavigatorCollapsed(true)
    expect(store[NAVIGATOR_COLLAPSED_KEY]).toBe('1')
    expect(readNavigatorCollapsed(1600)).toBe(true)
    saveNavigatorCollapsed(false)
    expect(readNavigatorCollapsed(900)).toBe(false)
  })
  it('works without local storage', () => {
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked') }, setItem: () => { throw new Error('blocked') } })
    expect(readNavigatorCollapsed(1400)).toBe(false)
    expect(() => saveNavigatorCollapsed(true)).not.toThrow()
  })
  it('words the button for what a click does', () => {
    expect(navigatorToggleLabel(true)).toBe('Show the dates panel')
    expect(navigatorToggleLabel(false)).toBe('Hide the dates panel')
  })
})
