// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Geometry } from './dom'
import { MenuFrame } from './frame'

/** The host is where its style puts it (as the browser draws it); anything else is a fixed box. */
const placedBy = (element: Element) => {
  const style = (element as HTMLElement).style
  const at = (name: string) => Number.parseFloat(style.getPropertyValue(`--kemlock-${name}`))
  return Number.isNaN(at('left'))
    ? { left: 100, top: 100, width: 320, height: 200 }
    : { left: at('left'), top: at('top'), width: at('width'), height: at('height') }
}

/** How the page's layout redraws the host (a transform, a width of its own): nothing, until a test says. */
let drawn: (box: { left: number; top: number; width: number; height: number }) => {
  left: number
  top: number
  width: number
  height: number
} = (box) => box

const geometry: Geometry = {
  rect: (element) => drawn(placedBy(element)),
  elementsAt: () => [],
  viewport: () => ({ width: 1280, height: 800 }),
}

let calls: string[]
let frame: MenuFrame | undefined
/** Where the field is; a test moves it as a page would. */
let field: { left: number; top: number; width: number; height: number }

beforeEach(() => {
  vi.useFakeTimers()
  calls = []
  field = { left: 100, top: 100, width: 200, height: 30 }
  drawn = (box) => box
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
      anchor: () => field,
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

describe('looking at a long page', () => {
  it('lists its elements once a beat, and still sees a popover over the menu', () => {
    const opened = openFrame()
    frame = opened
    // On top at its own points, so that the look for what covers it goes all the way
    vi.spyOn(geometry, 'elementsAt').mockImplementation(() => [opened.host])
    vi.advanceTimersByTime(300)
    const listed = vi.spyOn(Document.prototype, 'querySelectorAll')
    vi.advanceTimersByTime(150)
    expect(listed.mock.calls.filter(([selector]) => (selector as string) === '*')).toHaveLength(1)
  })
})

describe('a field in a dialog', () => {
  it('puts the menu in the dialog, and closes it for another when that is no longer where it belongs', () => {
    const dialog = document.createElement('dialog')
    document.body.append(dialog)
    let into: Element | null = dialog
    const moved = vi.fn()
    frame = new MenuFrame(
      { doc: document, geometry, pageUrl: 'chrome-extension://abc/menu.html', ownHosts: new Set() },
      {
        mode: 'save',
        tabId: 1,
        frameId: 0,
        fieldId: '',
        anchor: () => null,
        into: () => into,
        onMoved: moved,
        onClose: () => {},
      },
    )
    expect(frame.host.parentElement).toBe(dialog)
    vi.advanceTimersByTime(300)
    expect(moved).not.toHaveBeenCalled()
    into = null
    vi.advanceTimersByTime(150)
    expect(moved).toHaveBeenCalledTimes(1)
    expect(frame.lost).toBe(true)
    expect(frame.host.isConnected).toBe(false)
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

  const heightOf = (shown: MenuFrame) => shown.host.style.getPropertyValue('--kemlock-height')
  const tabindexOf = (shown: MenuFrame) =>
    (shown as unknown as { iframe: HTMLIFrameElement }).iframe.getAttribute('tabindex')

  it('keeps the size of a menu that opened by itself the same whatever it holds, until the person moves in (KB-2)', () => {
    const { frame: shown, hear } = connected({ auto: true })
    const first = heightOf(shown)
    for (const height of [90, 300, 420, 120]) {
      hear({ kind: 'size', height })
      expect(heightOf(shown)).toBe(first)
    }
    // The person came in: it takes the size it last asked for
    hear({ kind: 'moved' })
    expect(heightOf(shown)).toBe('152px')
    hear({ kind: 'size', height: 200 })
    expect(heightOf(shown)).toBe('232px')
  })

  it('says its change of size is the person coming in, for a short while only, so the gate keeps its time (KB-3)', () => {
    const { frame: shown, sent, hear } = connected({ auto: true })
    const states = () => sent.filter((m) => m.kind === 'state')
    vi.advanceTimersByTime(150)
    expect(states().at(-1)).not.toHaveProperty('arrived')
    hear({ kind: 'size', height: 300 })
    hear({ kind: 'moved' })
    vi.advanceTimersByTime(150)
    expect(states().at(-1)).toMatchObject({ arrived: true })
    vi.advanceTimersByTime(1000)
    expect(states().at(-1)).not.toHaveProperty('arrived')
    expect(shown.isOpen).toBe(true)
  })

  const topOf = (shown: MenuFrame) => shown.host.style.getPropertyValue('--kemlock-top')

  it('keeps the top of a menu above its field when the person comes in and it changes size, and keeps the gate’s time', () => {
    // No room below: the menu is above the field, placed by its height
    field = { left: 100, top: 700, width: 200, height: 30 }
    const { frame: shown, sent, hear } = connected({ auto: true })
    const states = () => sent.filter((m) => m.kind === 'state')
    const waitingTop = topOf(shown)
    expect(waitingTop).toBe('500px')
    hear({ kind: 'size', height: 100 })
    hear({ kind: 'moved' })
    expect(heightOf(shown)).toBe('132px')
    expect(topOf(shown)).toBe(waitingTop)
    vi.advanceTimersByTime(150)
    expect(topOf(shown)).toBe(waitingTop)
    expect(states().at(-1)).toMatchObject({ arrived: true })
  })

  it('starts the gate again when the card can’t keep its top, as when its content is too tall for the place it was in', () => {
    field = { left: 100, top: 700, width: 200, height: 30 }
    const { frame: shown, sent, hear } = connected({ auto: true })
    const waitingTop = topOf(shown)
    hear({ kind: 'size', height: 300 })
    hear({ kind: 'moved' })
    expect(topOf(shown)).not.toBe(waitingTop)
    vi.advanceTimersByTime(150)
    expect(sent.filter((m) => m.kind === 'state').at(-1)).not.toHaveProperty('arrived')
  })

  it('starts the gate again when the page moves the field in the window after the person came in', () => {
    const { sent, hear } = connected({ auto: true })
    const states = () => sent.filter((m) => m.kind === 'state')
    hear({ kind: 'size', height: 300 })
    hear({ kind: 'moved' })
    vi.advanceTimersByTime(150)
    expect(states().at(-1)).toMatchObject({ arrived: true })
    field = { ...field, top: field.top + 40 }
    vi.advanceTimersByTime(150)
    expect(states().at(-1)).not.toHaveProperty('arrived')
    // Not given back by moving the field home within the window: the move started the gate again
    field = { ...field, top: field.top - 40 }
    vi.advanceTimersByTime(150)
    expect(states().at(-1)).not.toHaveProperty('arrived')
  })

  it('starts the gate again when the page scales the frame or changes its width in the window', () => {
    const { sent, hear } = connected({ auto: true })
    const states = () => sent.filter((m) => m.kind === 'state')
    hear({ kind: 'size', height: 300 })
    hear({ kind: 'moved' })
    vi.advanceTimersByTime(150)
    expect(states().at(-1)).toMatchObject({ arrived: true })
    // A scale from the top left keeps left and top, and moves the rows under the pointer
    drawn = (box) => ({ ...box, width: box.width * 1.3, height: box.height * 1.3 })
    vi.advanceTimersByTime(150)
    expect(states().at(-1)).not.toHaveProperty('arrived')
    // Not given back by drawing it as it was within the window
    drawn = (box) => box
    vi.advanceTimersByTime(150)
    expect(states().at(-1)).not.toHaveProperty('arrived')
  })

  it('starts the gate again when only the width changes in the window', () => {
    const { sent, hear } = connected({ auto: true })
    hear({ kind: 'moved' })
    drawn = (box) => ({ ...box, width: box.width + 80 })
    vi.advanceTimersByTime(150)
    expect(sent.filter((m) => m.kind === 'state').at(-1)).not.toHaveProperty('arrived')
  })

  it('starts the gate again when the page moves the field sideways in the window', () => {
    const { sent, hear } = connected({ auto: true })
    hear({ kind: 'moved' })
    field = { ...field, left: field.left + 30 }
    vi.advanceTimersByTime(150)
    expect(sent.filter((m) => m.kind === 'state').at(-1)).not.toHaveProperty('arrived')
  })

  it('takes its content’s size at once in a menu the person asked for', () => {
    const { frame: shown, hear } = connected({})
    hear({ kind: 'size', height: 300 })
    expect(heightOf(shown)).toBe('332px')
  })

  it('takes the size it asked for when the down arrow hands it the focus', () => {
    const { frame: shown, hear } = connected({ auto: true })
    hear({ kind: 'size', height: 250 })
    shown.takeFocus()
    expect(heightOf(shown)).toBe('282px')
  })

  it('stays out of the tab order while it waits, and joins it once the person is in (KB-14)', () => {
    const waiting = connected({ auto: true })
    expect(tabindexOf(waiting.frame)).toBe('-1')
    waiting.hear({ kind: 'moved' })
    expect(tabindexOf(waiting.frame)).toBeNull()
    waiting.frame.close(false)
    const asked = connected({})
    expect(tabindexOf(asked.frame)).toBeNull()
    asked.frame.close(false)
    const arrow = connected({ auto: true })
    arrow.frame.takeFocus()
    expect(tabindexOf(arrow.frame)).toBeNull()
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
