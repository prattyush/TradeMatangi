/** The dates panel of the desktop Analysis can be hidden while a day is worked on; the choice is remembered locally (like the Tools list). */
export const NAVIGATOR_COLLAPSED_KEY = 'tm.analysis.navigatorCollapsed'

/** The saved choice; with none saved, a narrow window starts with the panel hidden. */
export function readNavigatorCollapsed(width: number = typeof window === 'undefined' ? 1400 : window.innerWidth): boolean {
  try {
    const saved = localStorage.getItem(NAVIGATOR_COLLAPSED_KEY)
    if (saved === '1') return true
    if (saved === '0') return false
  } catch { /* Optional local UI preference. */ }
  return width < 1100
}

export function saveNavigatorCollapsed(collapsed: boolean) {
  try { localStorage.setItem(NAVIGATOR_COLLAPSED_KEY, collapsed ? '1' : '0') } catch { /* Optional local UI preference. */ }
}

export const navigatorToggleLabel = (collapsed: boolean) => collapsed ? 'Show the dates panel' : 'Hide the dates panel'
