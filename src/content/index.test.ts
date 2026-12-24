// @vitest-environment jsdom
// The content script's entry: one controller per frame, however many times the script is injected.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const made = vi.hoisted(() => ({
  controllers: 0,
  reportAgain: 0,
  reportAgainArgs: [] as (boolean | undefined)[],
  scan: 0,
  heard: [] as string[],
  // The controller of the latest injection: earlier tests' scripts keep their listeners on the same page
  current: null as unknown,
}))

vi.mock('./controller', () => ({
  Controller: class {
    constructor() {
      made.controllers++
      made.current = this
    }
    scan = vi.fn(async () => {
      made.scan++
    })
    reportAgain = vi.fn(async (asked?: boolean) => {
      made.reportAgain++
      made.reportAgainArgs.push(asked)
    })
    handle = vi.fn()
    stop = vi.fn()
    schedule = vi.fn()
    queuePlace = vi.fn()
    ownMutation = vi.fn(() => true)
    menuOpen = false
    // What the page's events are handed to, in the order they were
    focused = vi.fn(() => {
      if (made.current === this) made.heard.push('focused')
    })
    blurred = vi.fn(() => {
      if (made.current === this) made.heard.push('blurred')
    })
    typed = vi.fn(() => {
      if (made.current === this) made.heard.push('typed')
    })
    windowBlurred = vi.fn(() => {
      if (made.current === this) made.heard.push('windowBlurred')
    })
    visibilityChanged = vi.fn(() => {
      if (made.current === this) made.heard.push('visibilityChanged')
    })
    pointerDown = vi.fn(() => {
      if (made.current === this) made.heard.push('pointerDown')
    })
    clicked = vi.fn(() => {
      if (made.current === this) made.heard.push('clicked')
    })
    pressedPage = vi.fn(() => {
      if (made.current === this) made.heard.push('pressedPage')
    })
    escaped = vi.fn()
    keyed = vi.fn(() => {
      if (made.current === this) made.heard.push('keyed')
    })
    navigated = vi.fn(() => {
      if (made.current === this) made.heard.push('navigated')
    })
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
  made.reportAgainArgs = []
  made.scan = 0
  made.heard = []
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
  it('keeps the first controller, and has it report its fields again as asked', async () => {
    await inject()
    expect(made).toMatchObject({ controllers: 1, scan: 1, reportAgain: 0 })
    await inject()
    expect(made).toMatchObject({ controllers: 1, scan: 1, reportAgain: 1 })
    await inject()
    expect(made).toMatchObject({ controllers: 1, scan: 1, reportAgain: 2 })
    expect(made.reportAgainArgs).toEqual([true, true])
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

describe('the events the list on focus is built on', () => {
  it('hands the controller the focus, the typing, the presses and the window leaving', async () => {
    await inject()
    const field = document.createElement('input')
    document.body.append(field)
    field.dispatchEvent(new Event('focusin', { bubbles: true }))
    field.dispatchEvent(new Event('input', { bubbles: true }))
    field.dispatchEvent(new Event('focusout', { bubbles: true }))
    field.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    field.dispatchEvent(new Event('click', { bubbles: true }))
    field.dispatchEvent(new Event('keydown', { bubbles: true }))
    window.dispatchEvent(new Event('blur'))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(made.heard).toEqual([
      'focused',
      'typed',
      'blurred',
      'pointerDown',
      'clicked',
      'pressedPage',
      'keyed',
      'windowBlurred',
      'visibilityChanged',
    ])
  })

  it('does not take a field losing the focus for the window losing it', async () => {
    await inject()
    const field = document.createElement('input')
    document.body.append(field)
    field.dispatchEvent(new Event('blur'))
    expect(made.heard).toEqual([])
  })
})

describe('the timed reading of a page', () => {
  it('reads a page with no field a quarter as often', async () => {
    await inject()
    const controller = made.current as { quiet: boolean; schedule: ReturnType<typeof vi.fn> }
    controller.schedule.mockClear()
    vi.advanceTimersByTime(6_000)
    expect(controller.schedule).toHaveBeenCalledTimes(4)
    controller.quiet = true
    controller.schedule.mockClear()
    vi.advanceTimersByTime(6_000)
    expect(controller.schedule).toHaveBeenCalledTimes(1)
  })
})
