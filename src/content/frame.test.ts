// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Geometry } from './dom'
import { MenuFrame } from './frame'

const geometry: Geometry = {
  rect: () => ({ left: 100, top: 100, width: 320, height: 200 }),
  elementsAt: () => [],
  viewport: () => ({ width: 1280, height: 800 }),
}

let calls: string[]
let frame: MenuFrame | undefined

beforeEach(() => {
  vi.useFakeTimers()
  calls = []
  document.body.innerHTML = ''
  // jsdom has no popovers: the host records what it is told, and elements marked data-open are open
  Object.assign(HTMLElement.prototype, {
    showPopover(this: HTMLElement) {
      calls.push('show')
    },
    hidePopover(this: HTMLElement) {
      calls.push('hide')
    },
  })
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
    this: Element,
    selector: string,
  ) {
    return selector === ':popover-open' && this.hasAttribute('data-open')
  })
})

afterEach(() => {
  frame?.close(false)
  frame = undefined
  vi.restoreAllMocks()
  vi.useRealTimers()
  delete (HTMLElement.prototype as Partial<HTMLElement>).showPopover
  delete (HTMLElement.prototype as Partial<HTMLElement>).hidePopover
})

const openFrame = (extra: { auto?: boolean } = {}) =>
  new MenuFrame(
    { doc: document, geometry, pageUrl: 'chrome-extension://abc/menu.html', ownHosts: new Set() },
    {
      mode: 'menu',
      tabId: 1,
      frameId: 0,
      fieldId: 'f1',
      ...extra,
      anchor: () => ({ left: 100, top: 100, width: 200, height: 30 }),
      onClose: () => {},
    },
  )

describe('keeping the menu last on the top layer', () => {
  it('shows the menu again when the page opens a popover after it, once per popover', () => {
    frame = openFrame()
    expect(calls).toEqual(['show'])
    vi.advanceTimersByTime(300)
    expect(calls).toEqual(['show'])
    const popover = document.createElement('div')
    popover.setAttribute('popover', 'manual')
    document.body.append(popover)
    popover.setAttribute('data-open', '')
    vi.advanceTimersByTime(150)
    expect(calls).toEqual(['show', 'hide', 'show'])
    vi.advanceTimersByTime(600)
    expect(calls).toEqual(['show', 'hide', 'show'])
    // Closed and opened again: after the menu once more
    popover.removeAttribute('data-open')
    vi.advanceTimersByTime(150)
    popover.setAttribute('data-open', '')
    vi.advanceTimersByTime(150)
    expect(calls).toEqual(['show', 'hide', 'show', 'hide', 'show'])
  })
})

describe('telling the menu how it was opened', () => {
  /** What the frame sends over the port it hands the menu page, once the page has loaded. */
  function initSent(extra: { auto?: boolean }): Record<string, unknown> {
    const sent: unknown[] = []
    class Channel {
      port1 = {
        postMessage: (message: unknown) => sent.push(message),
        close: () => {},
        onmessage: null,
      }
      port2 = {}
    }
    vi.stubGlobal('MessageChannel', Channel)
    frame = openFrame(extra)
    // The host's shadow root is closed: reach the frame the way the page's own load event would
    const found = (frame as unknown as { iframe: HTMLIFrameElement }).iframe
    found.dispatchEvent(new Event('load'))
    return sent.find((message) => (message as { kind?: string }).kind === 'init') as Record<
      string,
      unknown
    >
  }

  afterEach(() => vi.unstubAllGlobals())

  it('says so when the menu opened by itself, and says nothing otherwise', () => {
    expect(initSent({ auto: true })).toMatchObject({ kind: 'init', mode: 'menu', auto: true })
    frame?.close(false)
    expect(initSent({})).not.toHaveProperty('auto')
  })
})
