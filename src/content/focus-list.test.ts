// @vitest-environment jsdom
// The list that opens when a field is selected (docs/plans/add-focus-menu-and-save.md, A).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Controller, type Call } from './controller'
import type { Geometry } from './dom'
import { MenuFrame } from './frame'

const geometry: Geometry = {
  rect: () => ({ left: 10, top: 10, width: 200, height: 30 }),
  elementsAt: () => [],
  viewport: () => ({ width: 1280, height: 800 }),
}

const $ = (selector: string) => document.querySelector(selector) as HTMLInputElement

const signIn = `
  <form id="login">
    <input name="email" autocomplete="username">
    <input type="password" name="pw" autocomplete="current-password">
    <button type="button" id="go">Sign in</button>
  </form>`

let listOnFocus = true
let calls: { kind: string; args: unknown }[]
let controller: Controller
let focusFrame: ReturnType<typeof vi.spyOn>

function make() {
  const call = vi.fn(async (kind: string, args: unknown) => {
    calls.push({ kind, args })
    if (kind === 'fields') return { buttons: false, listOnFocus }
    if (kind === 'frame') return { tabId: 4, frameId: 0 }
    if (kind === 'openMenu') return { token: 'menu-tok' }
    return undefined
  }) as unknown as Call
  controller = new Controller({
    doc: document,
    call,
    pageUrl: 'chrome-extension://abc/src/menu/index.html',
    label: 'Fill with Kemlock',
    origin: 'https://orbit.test',
    isTop: true,
    geometry,
  })
  return controller
}

/** What the browser tells the page, with the target the event's path starts at. */
const event = (target: EventTarget, trusted = true) =>
  ({ isTrusted: trusted, composedPath: () => [target] }) as unknown as Event

/** Lets the promises of a menu being opened settle (timers may be faked). */
const flush = async () => {
  for (let i = 0; i < 60; i++) await Promise.resolve()
}

/** The person pressed a key: a focus in the next second is theirs, as the page can't make a key trusted. */
const touch = (c: Controller) => c.keyed(event(document.body))

const opened = (name: string) => calls.filter((call) => call.kind === name).length

beforeEach(() => {
  listOnFocus = true
  calls = []
  document.body.innerHTML = signIn
  focusFrame = vi.spyOn(MenuFrame.prototype, 'focus')
})

afterEach(() => {
  controller?.stop()
  vi.useRealTimers()
  vi.restoreAllMocks()
  Reflect.deleteProperty(document, 'visibilityState')
})

describe('opening on a field being selected', () => {
  it('opens the menu without taking the focus, on an empty field the person selected', async () => {
    const c = make()
    await c.scan()
    touch(c)
    c.focused(event($('[name=email]')))
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    expect(focusFrame).not.toHaveBeenCalled()
    expect(opened('openMenu')).toBe(1)
  })

  it('opens nothing when the setting is off, or for a focus the page made up', async () => {
    listOnFocus = false
    const c = make()
    await c.scan()
    touch(c)
    c.focused(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(false)
    listOnFocus = true
    const again = make()
    await again.scan()
    touch(again)
    again.focused(event($('[name=email]'), false))
    await flush()
    expect(again.menuOpen).toBe(false)
  })

  it('opens nothing on a field that holds something, is read only or is disabled', async () => {
    const c = make()
    await c.scan()
    touch(c)
    $('[name=email]').value = 'alice'
    c.focused(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(false)
    $('[name=email]').value = ''
    $('[name=email]').readOnly = true
    c.focused(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(false)
    $('[name=email]').readOnly = false
    $('[name=email]').disabled = true
    c.focused(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(false)
  })

  it('opens nothing on a field the scan does not know', async () => {
    document.body.innerHTML = `${signIn}<input name="comment">`
    const c = make()
    await c.scan()
    touch(c)
    c.focused(event($('[name=comment]')))
    await flush()
    expect(c.menuOpen).toBe(false)
  })

  it('opens on a field that already has the focus when the scan first knows it, once', async () => {
    $('[name=email]').focus()
    const c = make()
    await c.scan()
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    c.closeMenu(false)
    await c.scan()
    await c.reportAgain()
    await flush()
    expect(c.menuOpen).toBe(false)
    expect(opened('openMenu')).toBe(1)
  })

  it('opens nothing on a hidden tab', async () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    const c = make()
    await c.scan()
    touch(c)
    c.focused(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(false)
  })

  it('opens only the list of the field the person is in when they move on before it is there', async () => {
    const c = make()
    await c.scan()
    touch(c)
    c.focused(event($('[name=email]')))
    c.blurred(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(false)
    expect(calls.find((call) => call.kind === 'closeMenu')?.args).toEqual({ token: 'menu-tok' })
  })

  it('does not open for a card field, which a form has many of', async () => {
    document.body.innerHTML = `<form><input name="cc-number" autocomplete="cc-number"><input name="cc-exp" autocomplete="cc-exp"><input name="cc-csc" autocomplete="cc-csc"></form>`
    const c = make()
    await c.scan()
    touch(c)
    c.focused(event($('[name=cc-number]')))
    await flush()
    expect(c.menuOpen).toBe(false)
  })
})

describe('typing, leaving and Escape', () => {
  async function onEmail() {
    const c = make()
    await c.scan()
    touch(c)
    c.focused(event($('[name=email]')))
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    $('[name=email]').focus()
    return c
  }

  it('closes the menu when the person types, and opens it again when they empty the field', async () => {
    const c = await onEmail()
    $('[name=email]').value = 'a'
    c.typed(event($('[name=email]')))
    expect(c.menuOpen).toBe(false)
    $('[name=email]').value = ''
    c.typed(event($('[name=email]')))
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    // A script's input event is not the person typing
    c.closeMenu(false)
    $('[name=email]').value = 'a'
    c.typed(event($('[name=email]'), false))
    $('[name=email]').value = ''
    c.typed(event($('[name=email]'), false))
    await flush()
    expect(c.menuOpen).toBe(false)
  })

  it('closes when the field loses the focus to the page, and stays when it went into the menu', async () => {
    vi.useFakeTimers()
    const c = await onEmail()
    const host = Array.from(document.body.children).at(-1) as HTMLElement
    host.tabIndex = -1
    host.focus()
    expect(document.activeElement).toBe(host)
    c.blurred(event($('[name=email]')))
    vi.advanceTimersByTime(150)
    expect(c.menuOpen).toBe(true)
    $('[name=pw]').focus()
    c.blurred(event($('[name=email]')))
    vi.advanceTimersByTime(150)
    expect(c.menuOpen).toBe(false)
  })

  it('closes when the window loses the focus, but not when the menu took it', async () => {
    vi.useFakeTimers()
    const c = await onEmail()
    const host = Array.from(document.body.children).at(-1) as HTMLElement
    host.tabIndex = -1
    host.focus()
    c.windowBlurred()
    vi.advanceTimersByTime(150)
    expect(c.menuOpen).toBe(true)
    // The window lost the focus: its field is still the active one, and that is no reason to keep the list
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    $('[name=email]').focus()
    c.windowBlurred()
    vi.advanceTimersByTime(150)
    expect(c.menuOpen).toBe(false)
  })

  it('closes when the tab is hidden, and when a single-page site changes its address', async () => {
    const c = await onEmail()
    c.visibilityChanged()
    expect(c.menuOpen).toBe(true)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    c.visibilityChanged()
    expect(c.menuOpen).toBe(false)
    Reflect.deleteProperty(document, 'visibilityState')
    c.focused(event($('[name=email]')))
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    c.navigated('/next')
    expect(c.menuOpen).toBe(false)
  })

  it('keeps the field dismissed after Escape until a click or the down arrow asks again', async () => {
    const c = await onEmail()
    c.closeMenu(true)
    expect(c.menuOpen).toBe(false)
    // The field takes the focus back: not a new selection
    c.focused(event($('[name=email]')))
    $('[name=email]').value = 'a'
    c.typed(event($('[name=email]')))
    $('[name=email]').value = ''
    c.typed(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(false)
    // A click on the field that had the focus brings it back
    c.pointerDown(event($('[name=email]')))
    c.clicked(event($('[name=email]')))
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    expect(focusFrame).not.toHaveBeenCalled()
  })

  it('opens on a click only on an empty field that had the focus already, and has no menu', async () => {
    const c = make()
    await c.scan()
    touch(c)
    // The click that selects the field is the focus's business, not the click's
    c.pointerDown(event($('[name=email]')))
    $('[name=email]').value = 'alice'
    $('[name=email]').focus()
    c.clicked(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(false)
    // A click on a field that holds something opens nothing: the person is moving the caret, and the badge or the arrow is for asking
    c.pointerDown(event($('[name=email]')))
    c.clicked(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(false)
    $('[name=email]').value = ''
    c.pointerDown(event($('[name=email]')))
    c.clicked(event($('[name=email]')))
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    // And with the menu on show there is nothing to open
    c.pointerDown(event($('[name=email]')))
    expect(c.menuOpen).toBe(true)
    c.clicked(event($('[name=email]')))
    await flush()
    expect(opened('openMenu')).toBe(1)
  })

  it('closes on a press elsewhere, not on a press in the field the menu is for', async () => {
    const c = await onEmail()
    c.pointerDown(event($('[name=email]')))
    expect(c.menuOpen).toBe(true)
    c.pointerDown(event($('[name=pw]')))
    expect(c.menuOpen).toBe(false)
  })

  it('opens with the focus on the down arrow, which also undoes a dismissal', async () => {
    const c = await onEmail()
    c.closeMenu(true)
    const arrow = {
      isTrusted: true,
      key: 'ArrowDown',
      defaultPrevented: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      composedPath: () => [$('[name=email]')],
      preventDefault: () => {},
    } as unknown as KeyboardEvent
    c.arrowDown(arrow)
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    expect(focusFrame).toHaveBeenCalledTimes(1)
  })

  it('answers the down arrow with the list on focus on and the buttons off', async () => {
    const c = make()
    await c.scan()
    touch(c)
    let prevented = false
    c.arrowDown({
      isTrusted: true,
      key: 'ArrowDown',
      defaultPrevented: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      composedPath: () => [$('[name=email]')],
      preventDefault: () => {
        prevented = true
      },
    } as unknown as KeyboardEvent)
    expect(prevented).toBe(true)
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
  })
})

describe('after a fill', () => {
  it('opens nothing for the focus and input events of the fill itself', async () => {
    const c = make()
    await c.scan()
    touch(c)
    expect(c.fill('f1', 'alice')).toBe(true)
    $('[name=email]').value = ''
    c.focused(event($('[name=email]')))
    c.typed(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(false)
  })

  it('opens again once the half second is over', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const c = make()
    await c.scan()
    touch(c)
    touch(c)
    expect(c.fill('f1', 'alice')).toBe(true)
    $('[name=email]').value = ''
    vi.setSystemTime(1_000_600)
    c.focused(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(true)
  })

  it('does not dismiss the field when the menu closed because of a pick', async () => {
    const c = make()
    await c.scan()
    touch(c)
    c.focused(event($('[name=email]')))
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    expect(c.fill('f1', 'alice')).toBe(true)
    c.closeMenu(true)
    $('[name=email]').value = ''
    vi.useFakeTimers({ now: Date.now() + 2_000 })
    touch(c)
    c.focused(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(true)
  })
})

describe('a page that selects fields for itself', () => {
  /** The browser's word that the person just acted, as `navigator.userActivation` gives it: it proves nothing here (it lasts seconds). */
  const activation = (isActive: boolean) =>
    Object.defineProperty(document.defaultView!.navigator, 'userActivation', {
      configurable: true,
      value: { isActive },
    })

  afterEach(() => Reflect.deleteProperty(document.defaultView!.navigator, 'userActivation'))

  it('opens nothing for a focus the person did not make, however trusted its event looks or active the browser says they are', async () => {
    const c = make()
    await c.scan()
    c.focused(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(false)
    activation(true)
    c.focused(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(false)
    touch(c)
    c.focused(event($('[name=email]')))
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
  })

  it('stops a focus loop at a few lists, until the person presses something', async () => {
    const c = make()
    await c.scan()
    touch(c)
    for (let round = 0; round < 6; round++) {
      c.focused(event($('[name=email]')))
      await flush()
      c.closeMenu(false)
      c.blurred(event($('[name=email]')))
    }
    expect(opened('openMenu')).toBe(3)
    c.pointerDown(event($('[name=pw]')))
    c.focused(event($('[name=email]')))
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    expect(opened('openMenu')).toBe(4)
  })

  it('opens a field that has the focus as the page loads once, and not again after it is left and entered', async () => {
    $('[name=email]').focus()
    const c = make()
    await c.scan()
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    c.closeMenu(false)
    c.blurred(event($('[name=email]')))
    await c.scan()
    await flush()
    expect(c.menuOpen).toBe(false)
    expect(opened('openMenu')).toBe(1)
  })
})

describe('the window out of focus', () => {
  it('opens nothing on a rescan while the window has lost the focus', async () => {
    const c = make()
    await c.scan()
    touch(c)
    c.focused(event($('[name=email]')))
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    $('[name=email]').focus()
    vi.useFakeTimers()
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    c.windowBlurred()
    c.blurred(event($('[name=email]')))
    vi.advanceTimersByTime(150)
    expect(c.menuOpen).toBe(false)
    // The field is still the active one: scans, as the page's interval makes them, don't bring the list back
    await c.reportAgain()
    await flush()
    expect(c.menuOpen).toBe(false)
    expect(opened('openMenu')).toBe(1)
    c.focused(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(false)
  })

  it('does not open a field that has the focus as the page loads when the window has none', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    $('[name=email]').focus()
    const c = make()
    await c.scan()
    await flush()
    expect(c.menuOpen).toBe(false)
  })
})

describe('what the background asks for', () => {
  it('opens the code after the password without the focus, and the right-click menu and shortcuts with it', async () => {
    const c = make()
    await c.scan()
    expect(await c.handle({ kind: 'openMenu', fieldId: 'f1' })).toEqual({ ok: true })
    expect(focusFrame).not.toHaveBeenCalled()
    c.closeMenu(false)
    expect(await c.handle({ kind: 'openMenu', fieldId: 'f1', via: 'auto' })).toEqual({ ok: true })
    expect(focusFrame).not.toHaveBeenCalled()
    c.closeMenu(false)
    expect(await c.handle({ kind: 'openMenu', fieldId: 'f1', via: 'nonsense' })).toEqual({
      ok: true,
    })
    expect(focusFrame).not.toHaveBeenCalled()
    c.closeMenu(false)
    expect(await c.handle({ kind: 'openMenu', fieldId: 'f1', via: 'key' })).toEqual({ ok: true })
    expect(focusFrame).toHaveBeenCalledTimes(1)
  })
})

describe('a single-page site', () => {
  it('keeps the list when only the query of its address changes, and closes it for another screen', async () => {
    const c = make()
    await c.scan()
    touch(c)
    c.focused(event($('[name=email]')))
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    c.navigated('/?email=alice')
    c.navigated(`${location.pathname}?email=alice%40example.com`)
    expect(c.menuOpen).toBe(true)
    c.navigated('/next')
    expect(c.menuOpen).toBe(false)
  })
})

describe('a field the browser filled', () => {
  it('is not empty, whatever the page can read of it', async () => {
    const c = make()
    await c.scan()
    touch(c)
    const matches = Element.prototype.matches
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
      this: Element,
      selector: string,
    ) {
      if (selector === ':autofill' || selector === ':-webkit-autofill')
        throw new SyntaxError('unknown selector')
      return matches.call(this, selector)
    })
    c.focused(event($('[name=email]')))
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    c.closeMenu(false)
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
      this: Element,
      selector: string,
    ) {
      return selector === ':-webkit-autofill' && (this as HTMLInputElement).name === 'pw'
    })
    c.focused(event($('[name=pw]')))
    await flush()
    expect(c.menuOpen).toBe(false)
  })
})

describe('the down arrow with the list already there', () => {
  it('hands the focus to the list that is there instead of drawing another', async () => {
    const takeFocus = vi.spyOn(MenuFrame.prototype, 'takeFocus')
    const c = make()
    await c.scan()
    touch(c)
    c.focused(event($('[name=email]')))
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    let prevented = false
    c.arrowDown({
      isTrusted: true,
      key: 'ArrowDown',
      defaultPrevented: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      composedPath: () => [$('[name=email]')],
      preventDefault: () => {
        prevented = true
      },
    } as unknown as KeyboardEvent)
    expect(prevented).toBe(true)
    expect(takeFocus).toHaveBeenCalledTimes(1)
    expect(opened('openMenu')).toBe(1)
    expect(focusFrame).not.toHaveBeenCalled()
  })
})

describe('choosing from the list', () => {
  it('is no dismissal when the menu says it was a pick, as for a passkey', async () => {
    const c = make()
    await c.scan()
    touch(c)
    c.focused(event($('[name=email]')))
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    ;(c as unknown as { frame: MenuFrame }).frame.close(true, true)
    vi.useFakeTimers({ now: Date.now() + 2_000 })
    touch(c)
    c.focused(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(true)
    // A close by Escape or "Don't fill" still is one
    ;(c as unknown as { frame: MenuFrame }).frame.close(true, false)
    vi.setSystemTime(Date.now() + 2_000)
    touch(c)
    c.focused(event($('[name=email]')))
    await flush()
    expect(c.menuOpen).toBe(false)
  })
})

describe('a code in boxes', () => {
  it('keeps its list when the person goes from one box to another, and closes it for another field', async () => {
    document.body.innerHTML = `<form>${Array.from({ length: 6 }, () => '<input maxlength="1">').join('')}<input name="other"></form>`
    vi.useFakeTimers()
    const c = make()
    await c.scan()
    touch(c)
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('input[maxlength="1"]'))
    c.focused(event(boxes[0]))
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    boxes[0].focus()
    boxes[1].focus()
    c.blurred(event(boxes[0]))
    c.focused(event(boxes[1]))
    vi.advanceTimersByTime(150)
    await flush()
    expect(c.menuOpen).toBe(true)
    expect(opened('openMenu')).toBe(1)
    $('[name=other]').focus()
    c.blurred(event(boxes[1]))
    vi.advanceTimersByTime(150)
    expect(c.menuOpen).toBe(false)
  })
})
