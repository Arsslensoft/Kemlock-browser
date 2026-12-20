// Where the vault's app is shown (docs/plans/add-browser-shell.md): the toolbar popup (index.html), a tab of its own (tab.html) or the
// side panel in Chrome and Edge and the sidebar in Firefox (panel.html). The three pages are one app. Only the shape differs: a tab
// and a wide window show the list and the item side by side, and a tab or a panel is about the page beside it, not under it.
import { useEffect, useState } from 'preact/hooks'
import type { Surface } from '../shared/api'

/** The width, in pixels, from which a tab or a panel shows the list and the item side by side. */
export const wideFrom = 880

/**
 * The surface this page is: the one its HTML names (`<meta name="kemlock-surface">`), else `?view=tab|panel`, else the popup. The
 * `?view=` form is how the browser tests drive it, as `?tabId=` is.
 */
export function surface(): Surface {
  if (typeof document === 'undefined') return 'popup'
  const named = document.querySelector('meta[name="kemlock-surface"]')?.getAttribute('content')
  if (named === 'tab' || named === 'panel') return named
  const view = new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get(
    'view',
  )
  return view === 'tab' || view === 'panel' ? view : 'popup'
}

/** Whether the page is shown in a window of its own, with room (a tab, a panel) rather than the toolbar's popup. */
export const isFull = (): boolean => surface() !== 'popup'

/** The vault's page in a tab; the popup closes by itself when the tab takes focus, and is told to where it doesn't. */
export function openInTab(): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL('src/popup/tab.html') })
  if (!isFull()) window.close()
}

interface SidebarAction {
  open?: () => Promise<void>
}
interface SidePanel {
  open?: (options: { windowId: number }) => Promise<void>
}

const sidebar = (): SidebarAction | undefined =>
  (globalThis as { chrome?: { sidebarAction?: SidebarAction } }).chrome?.sidebarAction
const panel = (): SidePanel | undefined =>
  (globalThis as { chrome?: { sidePanel?: SidePanel } }).chrome?.sidePanel

/**
 * The side panel or sidebar, where the browser has one: Firefox's `sidebarAction.open` and Chrome's `sidePanel.open`. Both want to be
 * called straight from the click, so Chrome's window is looked up when the page starts and not when it is asked.
 */
export function useSidePanel(): { available: boolean; open: () => void } {
  const [windowId, setWindowId] = useState<number | undefined>()
  const hasSidebar = typeof sidebar()?.open === 'function'
  const hasPanel = typeof panel()?.open === 'function'
  useEffect(() => {
    if (hasSidebar || !hasPanel || typeof chrome.windows?.getCurrent !== 'function') return
    let alive = true
    chrome.windows.getCurrent().then(
      (current) => alive && setWindowId(current.id),
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [hasSidebar, hasPanel])
  return {
    available: hasSidebar || (hasPanel && windowId !== undefined),
    open: () => {
      const done = () => {
        if (!isFull()) window.close()
      }
      if (hasSidebar) void sidebar()!.open!().then(done, () => undefined)
      else if (windowId !== undefined) void panel()!.open!({ windowId }).then(done, () => undefined)
    },
  }
}

/** True when the window is wide enough for the list and the item side by side, in a tab or a panel only. */
export function useWide(): boolean {
  const query = `(min-width: ${wideFrom}px)`
  const read = () =>
    isFull() && typeof matchMedia === 'function' ? matchMedia(query).matches : false
  const [wide, setWide] = useState(read)
  useEffect(() => {
    if (!isFull() || typeof matchMedia !== 'function') return
    const list = matchMedia(query)
    const onChange = () => setWide(list.matches)
    onChange()
    list.addEventListener('change', onChange)
    return () => list.removeEventListener('change', onChange)
  }, [query])
  return wide
}

/**
 * After a fill from a tab, the web page it filled comes to the front (and its window), as a popup's closing leaves it. The side panel
 * stays beside the page, which is already in front. Never fails: a tab that closed meanwhile is nothing to show.
 */
export async function showFilledTab(tabId: number): Promise<void> {
  if (surface() !== 'tab') return
  try {
    const tab = await chrome.tabs.update(tabId, { active: true })
    if (tab?.windowId !== undefined) await chrome.windows.update(tab.windowId, { focused: true })
  } catch {
    // The tab is gone
  }
}

/**
 * After an unlock a page's list asked for (the popup page opened in a tab for it): the web page comes to the front with its
 * window, and this tab closes. Never fails: a page that closed meanwhile leaves the person here.
 */
export async function returnToPage(tabId: number): Promise<void> {
  try {
    const page = await chrome.tabs.update(tabId, { active: true })
    if (page?.windowId !== undefined) await chrome.windows.update(page.windowId, { focused: true })
    const here = await chrome.tabs.getCurrent()
    if (here?.id !== undefined) await chrome.tabs.remove(here.id)
  } catch {
    // The tab is gone
  }
}

/** What of a browser event this listens to (its listener's own type is the event's). */
interface Hook {
  addListener(listener: never): void
  removeListener(listener: never): void
}

/** Calls [refresh] when the tab in front or its address changes, or another window comes to the front: for a tab or a panel. */
export function useFrontTabChanges(refresh: () => void): void {
  useEffect(() => {
    if (!isFull()) return
    const hooks: { remove: () => void }[] = []
    let timer: ReturnType<typeof setTimeout> | undefined
    // Several events for one change (a tab goes to the front and its window with it) make one refresh
    const soon = () => {
      clearTimeout(timer)
      timer = setTimeout(refresh, 150)
    }
    const listen = (
      event: Hook | undefined,
      relevant: (args: unknown[]) => boolean = () => true,
    ) => {
      if (event === undefined) return
      const listener = (...args: unknown[]) => {
        if (relevant(args)) soon()
      }
      event.addListener(listener as never)
      hooks.push({ remove: () => event.removeListener(listener as never) })
    }
    listen(chrome.tabs?.onActivated)
    // A tab's address changed, or its page finished loading; not every title and spinner
    listen(chrome.tabs?.onUpdated, ([, change]) => {
      const info = change as chrome.tabs.OnUpdatedInfo
      return info.url !== undefined || info.status === 'complete'
    })
    listen(chrome.windows?.onFocusChanged)
    return () => {
      clearTimeout(timer)
      for (const hook of hooks) hook.remove()
    }
  }, [refresh])
}
