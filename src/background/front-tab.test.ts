// The tab a vault page in a tab or the side panel is about (docs/plans/add-browser-shell.md).
import { describe, expect, it } from 'vitest'
import { pickFrontTab, type FrontApi, type FrontTab } from './front-tab'

const base = 'chrome-extension://kemlockid/'
const web = (id: number, over: Partial<FrontTab> = {}): FrontTab => ({
  id,
  url: `https://site${id}.example/`,
  ...over,
})
const own = (id: number, over: Partial<FrontTab> = {}): FrontTab => ({
  id,
  url: `${base}src/popup/tab.html`,
  ...over,
})

/** Windows in focus order, each with its tabs. */
function browser(windows: Record<number, FrontTab[]>, focused?: number): FrontApi {
  return {
    lastFocusedWindow: async () => focused,
    normalWindows: async () => Object.keys(windows).map(Number),
    tabsOf: async (windowId) => windows[windowId] ?? [],
  }
}

describe('the front tab', () => {
  it('is the active tab of the last focused window', async () => {
    const api = browser(
      {
        1: [web(10, { active: true }), web(11)],
        2: [web(20, { active: true })],
      },
      2,
    )
    expect((await pickFrontTab(api, undefined, base))?.id).toBe(20)
  })

  it('is never the page’s own tab, nor any page of the extension: the web tab used last in that window is', async () => {
    const api = browser(
      {
        1: [
          web(10, { lastAccessed: 100 }),
          web(11, { lastAccessed: 300 }),
          own(12, { active: true, lastAccessed: 400 }),
          { id: 13, url: `${base}src/setup/index.html`, lastAccessed: 500 },
        ],
      },
      1,
    )
    expect((await pickFrontTab(api, 12, base))?.id).toBe(11)
  })

  it('leaves out the browser’s own pages', async () => {
    const api = browser(
      { 1: [{ id: 5, url: 'chrome://settings/', active: true }, web(6, { lastAccessed: 1 })] },
      1,
    )
    expect((await pickFrontTab(api, undefined, base))?.id).toBe(6)
  })

  it('takes a tab whose address the browser keeps to itself (no host access) as a web tab', async () => {
    const api = browser({ 1: [{ id: 7, active: true }, own(8)] }, 1)
    expect((await pickFrontTab(api, 8, base))?.id).toBe(7)
  })

  it('goes to another window when the focused one has no web tab, and is undefined when none has', async () => {
    const api = browser({ 1: [own(1, { active: true })], 2: [web(20, { active: true })] }, 1)
    expect((await pickFrontTab(api, 1, base))?.id).toBe(20)
    const none = browser({ 1: [own(1, { active: true })] }, 1)
    expect(await pickFrontTab(none, 1, base)).toBeUndefined()
    expect(await pickFrontTab(browser({}), undefined, base)).toBeUndefined()
  })

  it('works when no window is said to be focused', async () => {
    const api = browser({ 3: [web(30, { active: true })] })
    expect((await pickFrontTab(api, undefined, base))?.id).toBe(30)
  })
})
