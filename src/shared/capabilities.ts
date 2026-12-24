// What the browser has of the extension APIs the extension leans on (docs/plans/add-safari.md). Chrome, Edge, Opera
// and Firefox have all but a few; Safari lacks several, and a missing API is `undefined`, so calling it at the top of the
// background throws and the extension never starts. The background asks here, once, and goes without what is not there.
//
// This reads the browser, never its name: a Safari that gains `idle` gets the lock on a locked screen with no change here,
// and `__BROWSER__` is used only where a build must leave a piece of code out (src/background/index.ts).

/** What the background goes without when the browser has none of it. */
export interface Capabilities {
  /** `chrome.offscreen`: a document with a clipboard, for a service worker that has no DOM (Chrome, Edge and Opera). */
  offscreen: boolean
  /** `chrome.idle`: the system's idle state, whose `locked` is a locked screen. Safari has none. */
  idle: boolean
  /** The idle state can be `locked`: the browser tells when the screen locks. Firefox's knows only active and idle. */
  idleReportsLocked: boolean
  /** `chrome.identity.launchWebAuthFlow`: the browser's sign-in window, which single sign-on and passkeys ride on. Safari has none. */
  identity: boolean
  /** `chrome.contextMenus`: the right-click menu. Safari on iOS has none. */
  contextMenus: boolean
  /** `chrome.commands.onCommand`: the keyboard shortcuts of the manifest's `commands`. */
  commands: boolean
  /** `chrome.scripting.registerContentScripts`: the content script for all frames, kept by the browser. */
  registerContentScripts: boolean
  /** `chrome.storage.session.setAccessLevel`: keeps content scripts out of the session storage. */
  sessionAccessLevel: boolean
  /**
   * `chrome.runtime.getBrowserInfo`, which Gecko has: its session storage is the extension's own pages' alone, with no
   * `setAccessLevel` to say so (MDN: "By default, it's not exposed to content scripts"). Another engine may shim the function
   * (Orion, a WebKit browser, does), so this says only that the browser can be asked: `limitSessionToTrusted` asks for the vendor.
   */
  sessionTrustedByDefault: boolean
  /**
   * `chrome.declarativeNetRequest.updateSessionRules`: sets the headers of the live socket's upgrade, which a `WebSocket` can't
   * (the server authenticates the upgrade with `Authorization` and `DPoP`). Without it the extension polls.
   */
  liveHeaders: boolean
}

/** Whether `path` leads, from `root`, to a function; an object or a missing link on the way is a no. */
function hasFunction(root: unknown, ...path: string[]): boolean {
  let at: unknown = root
  for (const name of path) {
    if ((typeof at !== 'object' && typeof at !== 'function') || at === null) return false
    at = (at as Record<string, unknown>)[name]
  }
  return typeof at === 'function'
}

/** What `api` (the `chrome` object; the global one by default) has. */
export function detect(api: unknown = (globalThis as { chrome?: unknown }).chrome): Capabilities {
  return {
    offscreen:
      hasFunction(api, 'offscreen', 'createDocument') && hasFunction(api, 'runtime', 'getContexts'),
    idle: hasFunction(api, 'idle', 'onStateChanged', 'addListener'),
    idleReportsLocked:
      (api as { idle?: { IdleState?: { LOCKED?: unknown } } | null } | undefined)?.idle?.IdleState
        ?.LOCKED === 'locked',
    identity:
      hasFunction(api, 'identity', 'launchWebAuthFlow') &&
      hasFunction(api, 'identity', 'getRedirectURL'),
    contextMenus:
      hasFunction(api, 'contextMenus', 'create') &&
      hasFunction(api, 'contextMenus', 'onClicked', 'addListener'),
    commands: hasFunction(api, 'commands', 'onCommand', 'addListener'),
    registerContentScripts:
      hasFunction(api, 'scripting', 'registerContentScripts') &&
      hasFunction(api, 'scripting', 'getRegisteredContentScripts') &&
      hasFunction(api, 'scripting', 'unregisterContentScripts'),
    sessionAccessLevel: hasFunction(api, 'storage', 'session', 'setAccessLevel'),
    sessionTrustedByDefault:
      hasFunction(api, 'runtime', 'getBrowserInfo') &&
      hasFunction(api, 'storage', 'session', 'get'),
    liveHeaders:
      hasFunction(api, 'declarativeNetRequest', 'updateSessionRules') &&
      typeof (globalThis as { WebSocket?: unknown }).WebSocket === 'function',
  }
}

/** Whether the browser says it is Gecko's, by the vendor of `runtime.getBrowserInfo`; an error or any other vendor is a no. */
async function isMozilla(can: Capabilities): Promise<boolean> {
  if (!can.sessionTrustedByDefault) return false
  try {
    const info = await (
      chrome.runtime as unknown as {
        getBrowserInfo: () => Promise<{ vendor?: unknown } | undefined>
      }
    ).getBrowserInfo()
    return info?.vendor === 'Mozilla'
  } catch {
    return false
  }
}

/**
 * Keeps the session storage to the extension's own pages (design decision 5), where the browser can say so, and answers whether
 * it is so. Firefox can't say, and keeps it so by default: it is known by its vendor (`Mozilla`) from `getBrowserInfo`, as another
 * engine may have the function and still let a content script read the session storage. Any other browser that can't say (Safari
 * has no `setAccessLevel`) may let a content script read it, so nothing that opens the vault may be kept there: the answer is
 * false, and the vault locks when the background unloads. The Safari checklist (step 10) checks Safari's default; if it is the
 * extension's pages only, this can answer true there.
 */
export async function limitSessionToTrusted(): Promise<boolean> {
  const can = detect()
  // Firefox: the session storage is closed to content scripts already, and keeping the open vault there is what lets it
  // outlive the background page that Firefox unloads after half a minute of quiet
  if (!can.sessionAccessLevel) return isMozilla(can)
  try {
    await chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
    return true
  } catch {
    // Refused: as if the browser could not say
    return false
  }
}

/**
 * Keeps `storage.local`, which holds the sealed vault, from content scripts, where the browser can say so (Chrome, Edge and
 * Opera): a page that takes over its own process runs where Klavidor's content script does, and could otherwise copy, replace or
 * delete the vault. No content script reads it. Firefox and Safari have no such call, and there the area stays as it is.
 */
export async function limitLocalToTrusted(): Promise<void> {
  const local = chrome.storage.local as {
    setAccessLevel?: (options: { accessLevel: 'TRUSTED_CONTEXTS' }) => Promise<void>
  }
  if (typeof local.setAccessLevel !== 'function') return
  try {
    await local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  } catch {
    // Refused: the area is as open as in a browser that can't say
  }
}

/** The elements, beside custom ones (their name has a `-`), that a page can give a shadow root. */
const shadowHosts = new Set([
  'article',
  'aside',
  'blockquote',
  'body',
  'div',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'main',
  'nav',
  'p',
  'section',
  'span',
])

type ReadShadow = (element: HTMLElement) => ShadowRoot | null

/**
 * The shadow root of [element], closed ones included where the browser lets a content script read them: Firefox on the element
 * itself (`openOrClosedShadowRoot`), Chrome through `chrome.dom`. Safari has neither, so there a closed root stays unseen: what
 * rests on seeing into it is not trusted there (src/menu/gate.ts, `canTrackVisibility`).
 */
export function shadowRootOf(element: Element): ShadowRoot | null {
  if (element.shadowRoot) return element.shadowRoot
  const name = element.localName
  if (!name.includes('-') && !shadowHosts.has(name)) return null
  const gecko = (element as { openOrClosedShadowRoot?: ShadowRoot | null }).openOrClosedShadowRoot
  if (gecko !== undefined) return gecko
  const dom = (globalThis as { chrome?: { dom?: { openOrClosedShadowRoot?: ReadShadow } } }).chrome
    ?.dom
  if (dom?.openOrClosedShadowRoot === undefined || !(element instanceof HTMLElement)) return null
  try {
    return dom.openOrClosedShadowRoot(element)
  } catch {
    return null
  }
}
