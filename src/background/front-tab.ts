// The tab the vault's page is about when it is not the toolbar popup (docs/plans/add-browser-shell.md). The popup belongs to the tab it
// was opened over; a vault page in a tab, or in the side panel, is shown beside the web page it is for, so it is about the active tab of
// the last focused normal browser window, never its own tab or any page of the extension.

/** What of a tab this reads. */
export interface FrontTab {
  id?: number | undefined
  url?: string | undefined
  active?: boolean | undefined
  /** When the tab was last in front, ms since the epoch (a browser that has it). */
  lastAccessed?: number | undefined
}

/** The browser's windows and tabs, as this asks of them. */
export interface FrontApi<T extends FrontTab = FrontTab> {
  /** The last focused normal window, if there is one. */
  lastFocusedWindow(): Promise<number | undefined>
  /** The other normal windows. */
  normalWindows(): Promise<number[]>
  tabsOf(windowId: number): Promise<T[]>
}

const isWeb = (tab: FrontTab): boolean =>
  tab.id !== undefined && (tab.url === undefined || /^https?:\/\//i.test(tab.url))

/** A tab that is a page of the extension, or the page asking. */
const isOwn = (tab: FrontTab, ownTab: number | undefined, base: string): boolean =>
  (ownTab !== undefined && tab.id === ownTab) || (tab.url !== undefined && tab.url.startsWith(base))

/**
 * The tab to show the site of, or undefined when there is none. The active tab of the last focused window when it is a web page. When it
 * is not (the vault in a tab is in front, or a page of the browser), there is no tab: the web tab behind it is hidden from the person,
 * and a fill into a page they can't see would be one they didn't ask for. Where no window is said to be focused, the active (or last
 * used) web tab of the first window that has one.
 */
export async function pickFrontTab<T extends FrontTab>(
  api: FrontApi<T>,
  ownTab: number | undefined,
  extensionBase: string,
): Promise<T | undefined> {
  const focused = await api.lastFocusedWindow()
  if (focused !== undefined) {
    const active = (await api.tabsOf(focused)).find((tab) => tab.active === true)
    return active !== undefined && !isOwn(active, ownTab, extensionBase) && isWeb(active)
      ? active
      : undefined
  }
  for (const windowId of new Set(await api.normalWindows())) {
    const tabs = (await api.tabsOf(windowId)).filter(
      (tab) => !isOwn(tab, ownTab, extensionBase) && isWeb(tab),
    )
    const active = tabs.find((tab) => tab.active === true)
    if (active !== undefined) return active
    const [latest] = [...tabs].sort((a, b) => (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))
    if (latest !== undefined) return latest
  }
  return undefined
}

/** The browser's own windows and tabs. */
export const chromeFrontApi: FrontApi<chrome.tabs.Tab> = {
  lastFocusedWindow: async () => {
    try {
      return (await chrome.windows.getLastFocused({ windowTypes: ['normal'] })).id
    } catch {
      return undefined
    }
  },
  normalWindows: async () => {
    try {
      const all = await chrome.windows.getAll({ windowTypes: ['normal'] })
      return all.flatMap((window) => (window.id === undefined ? [] : [window.id]))
    } catch {
      return []
    }
  },
  tabsOf: (windowId) => chrome.tabs.query({ windowId }).catch(() => []),
}
