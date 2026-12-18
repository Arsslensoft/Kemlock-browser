// @vitest-environment jsdom
// The content script's entry: one controller per frame, however many times the script is injected.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const made = vi.hoisted(() => ({ controllers: 0, reportAgain: 0, scan: 0 }))

vi.mock('./controller', () => ({
  Controller: class {
    constructor() {
      made.controllers++
    }
    scan = vi.fn(async () => {
      made.scan++
    })
    reportAgain = vi.fn(async () => {
      made.reportAgain++
    })
    handle = vi.fn()
    stop = vi.fn()
    schedule = vi.fn()
    queuePlace = vi.fn()
    ownMutation = vi.fn(() => true)
    menuOpen = false
  },
}))

/** Runs the script as the browser does each time it is injected: a fresh module, the same page. */
const inject = async () => {
  vi.resetModules()
  await import('./index')
}

beforeEach(() => {
  vi.useFakeTimers()
  made.controllers = 0
  made.reportAgain = 0
  made.scan = 0
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('kemlock.content')]
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('kemlock.content.report')]
  vi.stubGlobal('chrome', {
    runtime: {
      id: 'kemlockid',
      getURL: (path: string) => `chrome-extension://kemlockid/${path}`,
      sendMessage: vi.fn(),
      onMessage: { addListener: vi.fn() },
    },
    i18n: { getMessage: () => '' },
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the content script injected twice', () => {
  it('keeps the first controller, and has it report its fields again', async () => {
    await inject()
    expect(made).toEqual({ controllers: 1, scan: 1, reportAgain: 0 })
    await inject()
    expect(made).toEqual({ controllers: 1, scan: 1, reportAgain: 1 })
    await inject()
    expect(made).toEqual({ controllers: 1, scan: 1, reportAgain: 2 })
  })

  it('lets a script start again once the first found its extension gone', async () => {
    await inject()
    ;(chrome.runtime as { id?: string }).id = undefined
    document.dispatchEvent(new Event('focusin'))
    expect(made.controllers).toBe(1)
    ;(chrome.runtime as { id?: string }).id = 'kemlockid'
    await inject()
    expect(made.controllers).toBe(2)
  })

  it('asks nothing of a controller whose extension went away', async () => {
    await inject()
    ;(chrome.runtime as { id?: string }).id = undefined
    await inject()
    expect(made.reportAgain).toBe(0)
  })
})
