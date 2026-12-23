import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installChromeMock, type ChromeMock } from '../background/test/chrome-mock'
import { detect, limitLocalToTrusted, limitSessionToTrusted, shadowRootOf } from './capabilities'

const fn = () => undefined

/** The APIs Chrome, Edge and Firefox give the background (Firefox lacks offscreen). */
const fullChrome = () => ({
  offscreen: { createDocument: fn },
  runtime: { getContexts: fn },
  idle: { onStateChanged: { addListener: fn }, IdleState: { LOCKED: 'locked' } },
  identity: { launchWebAuthFlow: fn, getRedirectURL: fn },
  contextMenus: { create: fn, onClicked: { addListener: fn } },
  commands: { onCommand: { addListener: fn } },
  scripting: {
    registerContentScripts: fn,
    getRegisteredContentScripts: fn,
    unregisterContentScripts: fn,
  },
  storage: { session: { setAccessLevel: fn } },
  declarativeNetRequest: { updateSessionRules: fn },
})

/** What Safari 18 gives: no offscreen, idle or identity, and a session storage with no access level. */
const safari = () => ({
  runtime: {},
  contextMenus: { create: fn, onClicked: { addListener: fn } },
  scripting: {
    registerContentScripts: fn,
    getRegisteredContentScripts: fn,
    unregisterContentScripts: fn,
  },
  storage: { session: {} },
})

const nothing = {
  offscreen: false,
  idle: false,
  idleReportsLocked: false,
  identity: false,
  contextMenus: false,
  commands: false,
  registerContentScripts: false,
  sessionAccessLevel: false,
  sessionTrustedByDefault: false,
  liveHeaders: false,
}

describe('detect', () => {
  it('finds everything in Chrome', () => {
    expect(detect(fullChrome())).toEqual({
      offscreen: true,
      idle: true,
      idleReportsLocked: true,
      identity: true,
      contextMenus: true,
      commands: true,
      registerContentScripts: true,
      sessionAccessLevel: true,
      sessionTrustedByDefault: false,
      liveHeaders: true,
    })
  })

  it('knows the idle API of Firefox never says the screen is locked', () => {
    const firefox = { idle: { onStateChanged: { addListener: fn } } }
    expect(detect(firefox)).toMatchObject({ idle: true, idleReportsLocked: false })
  })

  it('finds what Safari lacks: offscreen, idle, identity and the session access level', () => {
    expect(detect(safari())).toEqual({
      offscreen: false,
      idle: false,
      idleReportsLocked: false,
      identity: false,
      contextMenus: true,
      commands: false,
      registerContentScripts: true,
      sessionAccessLevel: false,
      sessionTrustedByDefault: false,
      liveHeaders: false,
    })
  })

  it('finds no context menu on iOS, and no dynamic content scripts before Safari 17.4', () => {
    const ios = { ...safari(), contextMenus: undefined, scripting: { executeScript: fn } }
    expect(detect(ios)).toMatchObject({ contextMenus: false, registerContentScripts: false })
  })

  it('wants the functions, not just a name: an object in their place is not the API', () => {
    expect(detect({ idle: { onStateChanged: {} } }).idle).toBe(false)
    expect(detect({ identity: { launchWebAuthFlow: fn } }).identity).toBe(false)
    expect(detect({ offscreen: { createDocument: fn }, runtime: {} }).offscreen).toBe(false)
    expect(detect({ idle: null }).idle).toBe(false)
    expect(detect({ idle: 'yes' }).idle).toBe(false)
  })

  it('finds the live socket only where the session rules can set the upgrade headers, and a WebSocket exists', () => {
    expect(detect({ declarativeNetRequest: { updateSessionRules: fn } }).liveHeaders).toBe(true)
    expect(detect({ declarativeNetRequest: {} }).liveHeaders).toBe(false)
    const socket = (globalThis as { WebSocket?: unknown }).WebSocket
    ;(globalThis as { WebSocket?: unknown }).WebSocket = undefined
    try {
      expect(detect({ declarativeNetRequest: { updateSessionRules: fn } }).liveHeaders).toBe(false)
    } finally {
      ;(globalThis as { WebSocket?: unknown }).WebSocket = socket
    }
  })

  it('finds nothing without an extension API, and never throws', () => {
    expect(detect(undefined)).toEqual(nothing)
    expect(detect(null)).toEqual(nothing)
    expect(detect({})).toEqual(nothing)
  })
})

describe('with the global chrome', () => {
  let mock: ChromeMock
  beforeEach(() => {
    mock = installChromeMock()
  })
  afterEach(() => mock.uninstall())

  it('is read by default, as it is at the time', () => {
    expect(detect()).toMatchObject({ idle: true, identity: true, offscreen: true })
    delete (mock.chrome as unknown as Record<string, unknown>).idle
    expect(detect().idle).toBe(false)
  })

  it('limits the session storage to the extension where the browser can', async () => {
    expect(await limitSessionToTrusted()).toBe(true)
    expect(mock.sessionAccessLevel).toBe('TRUSTED_CONTEXTS')
  })

  it('says no where the browser has no access level (Safari), without failing', async () => {
    delete (mock.chrome.storage.session as unknown as Record<string, unknown>).setAccessLevel
    await expect(limitSessionToTrusted()).resolves.toBe(false)
    expect(mock.sessionAccessLevel).toBeUndefined()
  })

  it('says yes in Firefox, whose session storage no content script reads, with no access level to set', async () => {
    const chrome = mock.chrome as unknown as Record<string, Record<string, unknown>>
    delete (mock.chrome.storage.session as unknown as Record<string, unknown>).setAccessLevel
    chrome.runtime.getBrowserInfo = () => Promise.resolve({ name: 'Firefox', vendor: 'Mozilla' })
    expect(detect().sessionTrustedByDefault).toBe(true)
    await expect(limitSessionToTrusted()).resolves.toBe(true)
    expect(mock.sessionAccessLevel).toBeUndefined()
  })

  it('says no for another engine that shims getBrowserInfo, or one that fails or answers nothing', async () => {
    const chrome = mock.chrome as unknown as Record<string, Record<string, unknown>>
    delete (mock.chrome.storage.session as unknown as Record<string, unknown>).setAccessLevel
    chrome.runtime.getBrowserInfo = () => Promise.resolve({ name: 'Orion', vendor: 'Kagi' })
    expect(detect().sessionTrustedByDefault).toBe(true)
    await expect(limitSessionToTrusted()).resolves.toBe(false)
    chrome.runtime.getBrowserInfo = () => Promise.resolve({ name: 'Firefox' })
    await expect(limitSessionToTrusted()).resolves.toBe(false)
    chrome.runtime.getBrowserInfo = () => Promise.resolve(undefined)
    await expect(limitSessionToTrusted()).resolves.toBe(false)
    chrome.runtime.getBrowserInfo = () => Promise.reject(new Error('refused'))
    await expect(limitSessionToTrusted()).resolves.toBe(false)
    chrome.runtime.getBrowserInfo = () => {
      throw new Error('no')
    }
    await expect(limitSessionToTrusted()).resolves.toBe(false)
  })

  it('says no, without failing, when the browser refuses', async () => {
    const session = mock.chrome.storage.session as unknown as Record<string, unknown>
    session.setAccessLevel = () => Promise.reject(new Error('refused'))
    await expect(limitSessionToTrusted()).resolves.toBe(false)
  })
})

describe('shadowRootOf', () => {
  /** An element as a content script sees it, without a DOM. */
  const element = (localName: string, more: Record<string, unknown> = {}) =>
    ({ localName, shadowRoot: null, ...more }) as unknown as Element

  it('takes the open root, else the closed one the browser hands to extensions', () => {
    const root = {} as ShadowRoot
    expect(shadowRootOf(element('div', { shadowRoot: root }))).toBe(root)
    expect(shadowRootOf(element('div', { openOrClosedShadowRoot: root }))).toBe(root)
    expect(shadowRootOf(element('my-widget', { openOrClosedShadowRoot: root }))).toBe(root)
  })

  it('is null where the browser shows no closed root, and for elements that can have none', () => {
    expect(shadowRootOf(element('div'))).toBeNull()
    expect(shadowRootOf(element('input', { openOrClosedShadowRoot: {} }))).toBeNull()
  })
})

describe('limitLocalToTrusted', () => {
  let chromeMock: ChromeMock
  beforeEach(() => {
    chromeMock = installChromeMock()
  })
  afterEach(() => chromeMock.uninstall())

  it('closes the vault’s storage to content scripts where the browser can', async () => {
    const local = chromeMock.chrome.storage.local as unknown as Record<string, unknown>
    const asked: unknown[] = []
    local.setAccessLevel = (options: unknown) => Promise.resolve(void asked.push(options))
    await limitLocalToTrusted()
    expect(asked).toEqual([{ accessLevel: 'TRUSTED_CONTEXTS' }])
  })

  it('goes on where there is no such call, or it is refused', async () => {
    const local = chromeMock.chrome.storage.local as unknown as Record<string, unknown>
    await expect(limitLocalToTrusted()).resolves.toBeUndefined()
    local.setAccessLevel = () => Promise.reject(new Error('refused'))
    await expect(limitLocalToTrusted()).resolves.toBeUndefined()
  })
})
