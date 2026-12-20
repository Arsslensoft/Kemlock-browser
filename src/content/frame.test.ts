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

const openFrame = (
  extra: { auto?: boolean; onClose?: (refocus: boolean, picked: boolean) => void } = {},
) =>
  new MenuFrame(
    { doc: document, geometry, pageUrl: 'chrome-extension://abc/menu.html', ownHosts: new Set() },
    {
      mode: 'menu',
      tabId: 1,
      frameId: 0,
      fieldId: 'f1',
      ...(extra.auto === true ? { auto: true } : {}),
      anchor: () => ({ left: 100, top: 100, width: 200, height: 30 }),
      onClose: extra.onClose ?? (() => {}),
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
  /** The frame once its page has loaded, and what it sent over the port it handed the page. */
  function connected(extra: Parameters<typeof openFrame>[0] = {}): {
    frame: MenuFrame
    sent: Record<string, unknown>[]
    hear: (data: unknown) => void
  } {
    const sent: Record<string, unknown>[] = []
    const port1: { onmessage: ((event: { data: unknown }) => void) | null } & Record<
      string,
      unknown
    > = {
      postMessage: (message: Record<string, unknown>) => sent.push(message),
      close: () => {},
      onmessage: null,
    }
    class Channel {
      port1 = port1
      port2 = {}
    }
    vi.stubGlobal('MessageChannel', Channel)
    frame = openFrame(extra)
    // The host's shadow root is closed: reach the frame the way the page's own load event would
    const found = (frame as unknown as { iframe: HTMLIFrameElement }).iframe
    found.dispatchEvent(new Event('load'))
    return { frame, sent, hear: (data) => port1.onmessage?.({ data }) }
  }

  afterEach(() => vi.unstubAllGlobals())

  it('says so when the menu opened by itself, and says nothing otherwise', () => {
    const first = connected({ auto: true })
    expect(first.sent.find((m) => m.kind === 'init')).toMatchObject({
      kind: 'init',
      mode: 'menu',
      auto: true,
    })
    first.frame.close(false)
    const second = connected({})
    expect(second.sent.find((m) => m.kind === 'init')).not.toHaveProperty('auto')
  })

  it('tells a menu drawn without the focus that the person moved into it', () => {
    const { frame: shown, sent } = connected({ auto: true })
    shown.takeFocus()
    expect(sent.at(-1)).toEqual({ kind: 'focus' })
  })

  it('hears whether a close followed a pick', () => {
    const closed: [boolean, boolean][] = []
    const onClose = (refocus: boolean, picked: boolean) => closed.push([refocus, picked])
    connected({ onClose }).hear({ kind: 'close', refocus: true, picked: true })
    connected({ onClose }).hear({ kind: 'close', refocus: true })
    connected({ onClose }).hear({ kind: 'close', picked: 'yes' })
    expect(closed).toEqual([
      [true, true],
      [true, false],
      [false, false],
    ])
  })
})
