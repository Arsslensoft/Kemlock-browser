// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Geometry } from './dom'
import {
  coverOver,
  coveredFrame,
  onTopAt,
  otherTopLayer,
  plainAt,
  plainView,
  pressableAt,
  samplePoints,
  signatureOf,
  containerOf,
  pageModal,
} from './gate'

let host: HTMLElement
let other: HTMLElement

/** A layout for jsdom: the host is a box in view, and [topmost] says what is on top at a point. */
function layout(topmost: (x: number, y: number) => Element = () => host): Geometry {
  return {
    rect: () => ({ left: 100, top: 100, width: 320, height: 200 }),
    elementsAt: (x, y) => [topmost(x, y)],
    viewport: () => ({ width: 1280, height: 800 }),
  }
}

beforeEach(() => {
  document.documentElement.removeAttribute('style')
  document.body.removeAttribute('style')
  document.body.innerHTML = '<div id="host"></div><div id="other"></div>'
  host = document.getElementById('host')!
  other = document.getElementById('other')!
})

describe('plainView', () => {
  it('accepts a menu that is shown, opaque, sized, in view and on top', () => {
    expect(plainView(host, layout())).toEqual({ ok: true })
  })

  it('refuses a menu its own style fades', () => {
    host.style.opacity = '0'
    expect(plainView(host, layout())).toEqual({ ok: false, why: 'faded' })
  })

  it('refuses a menu faded by the page around it, up to html', () => {
    document.body.style.opacity = '0.5'
    expect(plainView(host, layout())).toEqual({ ok: false, why: 'faded' })
    document.body.style.opacity = '1'
    document.documentElement.style.opacity = '0.2'
    expect(plainView(host, layout())).toEqual({ ok: false, why: 'faded' })
  })

  it('refuses a hidden menu or a hidden ancestor', () => {
    host.style.visibility = 'hidden'
    expect(plainView(host, layout())).toEqual({ ok: false, why: 'hidden' })
    host.style.visibility = 'visible'
    document.body.style.display = 'none'
    expect(plainView(host, layout())).toEqual({ ok: false, why: 'hidden' })
  })

  it('refuses a menu with no size, or partly out of the viewport', () => {
    const tiny: Geometry = { ...layout(), rect: () => ({ left: 0, top: 0, width: 10, height: 10 }) }
    expect(plainView(host, tiny)).toEqual({ ok: false, why: 'tiny' })
    const off: Geometry = {
      ...layout(),
      rect: () => ({ left: 1200, top: 100, width: 320, height: 200 }),
    }
    expect(plainView(host, off)).toEqual({ ok: false, why: 'clipped' })
  })

  it('refuses a menu with another element over any part of it', () => {
    // Over the lower right corner only
    const geometry = layout((x, y) => (x > 400 && y > 280 ? other : host))
    expect(plainView(host, geometry)).toEqual({ ok: false, why: 'covered' })
  })

  it('refuses a menu that is no longer in the page', () => {
    host.remove()
    expect(plainView(host, layout())).toEqual({ ok: false, why: 'detached' })
  })
})

describe('plainAt', () => {
  it('counts a click on the menu', () => {
    expect(plainAt(host, 250, 200, layout())).toEqual({ ok: true })
  })

  it('refuses a click where something else is on top', () => {
    const geometry = layout((x, y) => (x === 250 && y === 200 ? other : host))
    expect(plainAt(host, 250, 200, geometry)).toEqual({ ok: false, why: 'covered' })
  })

  it('refuses a click on a menu the page faded', () => {
    host.style.opacity = '0'
    expect(plainAt(host, 250, 200, layout())).toEqual({ ok: false, why: 'faded' })
  })
})

describe('what the page draws over the menu, that elementsFromPoint cannot see', () => {
  const hostBox = { left: 100, top: 100, width: 320, height: 200 }
  /** The host's box, and [box] for the page's overlay. */
  function boxes(overlay: Element, box = hostBox): Geometry {
    return {
      rect: (element) => (element === overlay ? box : hostBox),
      elementsAt: () => [host],
      viewport: () => ({ width: 1280, height: 800 }),
    }
  }
  const decoy = () => {
    const el = document.createElement('div')
    el.style.cssText = 'position: fixed; pointer-events: none; opacity: 1; z-index: 2147483647'
    document.body.append(el)
    return el
  }
  // As the field button's own style computes in a browser (jsdom does not read a shadow tree's)
  beforeEach(() => {
    host.style.zIndex = '2147483646'
  })
  /** jsdom has no top layer: the elements marked data-open count as open. */
  const open = (selector: string, element: Element) =>
    (element.hasAttribute('data-open') &&
      (selector === ':popover-open' || selector === ':modal')) ||
    (element.hasAttribute('data-popover') && selector === ':popover-open')
  let matches: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    matches = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
      this: Element,
      selector: string,
    ) {
      return open(selector, this)
    })
  })
  afterEach(() => matches.mockRestore())

  it('refuses a menu when the page has a popover open, or a modal dialog', () => {
    const popover = document.createElement('div')
    popover.setAttribute('popover', 'manual')
    document.body.append(popover)
    expect(plainView(host, layout())).toEqual({ ok: true })
    popover.setAttribute('data-open', '')
    expect(otherTopLayer(host)).toEqual([popover])
    expect(plainView(host, layout())).toEqual({ ok: false, why: 'covered' })
    popover.remove()
    const dialog = document.createElement('dialog')
    dialog.setAttribute('data-open', '')
    document.body.append(dialog)
    expect(plainView(host, layout())).toEqual({ ok: false, why: 'covered' })
    expect(plainAt(host, 250, 200, layout())).toEqual({ ok: false, why: 'covered' })
  })

  it('lets a popover elsewhere be, and not one whose box or shadow reaches the menu', () => {
    const toast = document.createElement('div')
    toast.setAttribute('popover', 'manual')
    toast.setAttribute('data-popover', '')
    // jsdom hides every popover: it doesn't know this one is open
    toast.style.display = 'block'
    document.body.append(toast)
    const away = { left: 900, top: 600, width: 200, height: 60 }
    expect(plainView(host, boxes(toast, away))).toEqual({ ok: true })
    expect(plainView(host, boxes(toast))).toEqual({ ok: false, why: 'covered' })
    toast.style.boxShadow = '0px 0px 0px 1000px white'
    expect(plainView(host, boxes(toast, away))).toEqual({ ok: false, why: 'covered' })
  })

  it('does not count the dialog the menu is in, and does count what that dialog paints through', () => {
    const dialog = document.createElement('dialog')
    dialog.setAttribute('open', '')
    dialog.setAttribute('data-open', '')
    const field = document.createElement('input')
    host.setAttribute('data-popover', '')
    document.body.append(dialog)
    dialog.append(field, host)
    expect(containerOf(field)).toBe(dialog)
    expect(pageModal(document)).toBe(dialog)
    expect(plainView(host, layout())).toEqual({ ok: true })
    const sheet = document.createElement('div')
    sheet.style.cssText = 'pointer-events: none; background-color: white'
    dialog.append(sheet)
    expect(plainView(host, layout())).toEqual({ ok: false, why: 'covered' })
  })

  it('does not count our own hosts as the page covering the menu', () => {
    const badge = document.createElement('div')
    badge.setAttribute('popover', 'manual')
    badge.setAttribute('data-open', '')
    document.body.append(badge)
    expect(plainView(host, layout())).toEqual({ ok: false, why: 'covered' })
    expect(plainView(host, layout(), undefined, new Set([badge]))).toEqual({ ok: true })
    host.setAttribute('data-open', '')
    expect(plainView(host, layout(), undefined, new Set([badge]))).toEqual({ ok: true })
  })

  it('refuses a menu with a fixed or absolute element over it that lets presses through', () => {
    const overlay = decoy()
    expect(coverOver(host, boxes(overlay))).toBe(true)
    expect(plainView(host, boxes(overlay))).toEqual({ ok: false, why: 'covered' })
    overlay.style.position = 'absolute'
    expect(coverOver(host, boxes(overlay))).toBe(true)
  })

  it("takes a press on a field's button under a page layer that lets presses through (X's modal wrapper), and not under a popover", () => {
    const overlay = decoy()
    const small = { width: 8, height: 8 }
    expect(plainAt(host, 250, 200, boxes(overlay), small)).toEqual({ ok: false, why: 'covered' })
    expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual({ ok: true })
    // What is drawn on top of it where it was pressed still covers it, and so does a page's own popover
    const top: Geometry = { ...boxes(overlay), elementsAt: () => [other, host] }
    expect(pressableAt(host, 250, 200, top, small)).toEqual({ ok: false, why: 'covered' })
    const popover = document.createElement('div')
    popover.setAttribute('popover', 'manual')
    popover.setAttribute('data-open', '')
    document.body.append(popover)
    expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual({
      ok: false,
      why: 'covered',
    })
    popover.remove()
    host.style.opacity = '0'
    expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual({ ok: false, why: 'faded' })
  })

  it("does not take a press on a field's button under a click-through layer that draws something (KB-7)", () => {
    const small = { width: 8, height: 8 }
    for (const paint of [
      (el: HTMLElement) => (el.style.backgroundColor = 'rgb(255, 255, 255)'),
      (el: HTMLElement) => (el.style.backgroundImage = 'url(decoy.png)'),
      (el: HTMLElement) => (el.textContent = 'Continue'),
      (el: HTMLElement) => el.append(document.createElement('img')),
    ]) {
      const overlay = decoy()
      expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual({ ok: true })
      paint(overlay)
      expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual({
        ok: false,
        why: 'covered',
      })
      overlay.remove()
    }
    // A layer that draws nothing, or is fully transparent, does not
    const clear = decoy()
    clear.style.backgroundColor = 'rgba(0, 0, 0, 0)'
    expect(pressableAt(host, 250, 200, boxes(clear), small)).toEqual({ ok: true })
    clear.style.backgroundColor = 'white'
    clear.style.opacity = '0'
    expect(pressableAt(host, 250, 200, boxes(clear), small)).toEqual({ ok: true })
    // Our own hosts are not the page's layers
    clear.style.opacity = '1'
    expect(pressableAt(host, 250, 200, boxes(clear), small, new Set([clear]))).toEqual({
      ok: true,
    })
  })

  it('takes a press under the one pixel frame a material design text field draws over itself, and under a layer painted elsewhere', () => {
    const small = { width: 8, height: 8 }
    const field = document.createElement('div')
    const frame = document.createElement('fieldset')
    frame.style.cssText =
      'position: absolute; pointer-events: none; z-index: 2147483647; border: 1px solid rgb(0, 0, 0); outline: 1px solid red'
    const legend = document.createElement('legend')
    frame.append(legend)
    field.append(frame)
    document.body.append(field)
    expect(pressableAt(host, 250, 200, boxes(frame), small)).toEqual({ ok: true })
    // Something painted on the page's layer, but not where the button's centre is, does not hide it
    const elsewhere = decoy()
    elsewhere.style.backgroundColor = 'white'
    expect(
      pressableAt(
        host,
        250,
        200,
        boxes(elsewhere, { left: 0, top: 0, width: 50, height: 50 }),
        small,
      ),
    ).toEqual({ ok: true })
    expect(pressableAt(host, 250, 200, boxes(elsewhere), small)).toEqual({
      ok: false,
      why: 'covered',
    })
  })

  it('lets a click-through overlay be over a menu on the top layer, and not one off it', () => {
    const overlay = decoy()
    // Off the top layer (no popover support, or showPopover failed): the overlay covers it
    expect(coverOver(host, boxes(overlay))).toBe(true)
    expect(plainView(host, boxes(overlay))).toEqual({ ok: false, why: 'covered' })
    // On the top layer: only another top-layer element can paint over it
    host.setAttribute('data-open', '')
    expect(coverOver(host, boxes(overlay))).toBe(false)
    expect(plainView(host, boxes(overlay))).toEqual({ ok: true })
    // ...and another popover of the page still does
    const popover = document.createElement('div')
    popover.setAttribute('popover', 'manual')
    popover.setAttribute('data-open', '')
    document.body.append(popover)
    expect(coverOver(host, boxes(overlay))).toBe(true)
  })

  it('lets the menu be when the overlay is elsewhere, static, taking presses, or not shown', () => {
    const overlay = decoy()
    expect(coverOver(host, boxes(overlay, { left: 900, top: 500, width: 100, height: 100 }))).toBe(
      false,
    )
    // Touching at an edge is not over
    expect(coverOver(host, boxes(overlay, { left: 420, top: 100, width: 100, height: 100 }))).toBe(
      false,
    )
    overlay.style.pointerEvents = 'auto'
    expect(coverOver(host, boxes(overlay))).toBe(false)
    overlay.style.pointerEvents = 'none'
    overlay.style.position = 'static'
    expect(coverOver(host, boxes(overlay))).toBe(false)
    overlay.style.position = 'fixed'
    overlay.style.opacity = '0'
    expect(coverOver(host, boxes(overlay))).toBe(false)
    overlay.style.opacity = '1'
    overlay.style.display = 'none'
    expect(coverOver(host, boxes(overlay))).toBe(false)
    overlay.style.display = 'block'
    expect(coverOver(host, boxes(overlay))).toBe(true)
  })

  it('does not mistake the menu, what is in it, or an ancestor of it for the page', () => {
    host.style.cssText = 'position: fixed; pointer-events: none; z-index: 2147483646'
    const inside = document.createElement('div')
    inside.style.cssText = 'position: fixed; pointer-events: none'
    host.append(inside)
    document.body.style.cssText = 'position: absolute; pointer-events: none'
    const geometry: Geometry = { ...layout(), rect: () => hostBox }
    expect(coverOver(host, geometry)).toBe(false)
  })

  it('finds an overlay inside an open shadow root', () => {
    const shadowHost = document.createElement('div')
    document.body.append(shadowHost)
    const inner = document.createElement('div')
    inner.style.cssText = 'position: fixed; pointer-events: none; z-index: 2147483647'
    shadowHost.attachShadow({ mode: 'open' }).append(inner)
    expect(coverOver(host, boxes(inner))).toBe(true)
  })

  it("leaves the button alive under a dialog page's body that takes no pointer (Radix)", () => {
    const small = { width: 8, height: 8 }
    document.body.style.pointerEvents = 'none'
    const app = document.createElement('main')
    app.style.cssText = 'position: relative; pointer-events: none; background-color: white'
    for (let i = 0; i < 600; i += 1) app.append(document.createElement('div'))
    document.body.append(app)
    expect(pressableAt(host, 250, 200, boxes(app), small)).toEqual({ ok: true })
    expect(coverOver(host, boxes(app))).toBe(false)
  })

  it("leaves the button alive under a filled text field's ripple (Material)", () => {
    const small = { width: 8, height: 8 }
    const field = document.createElement('div')
    field.style.cssText = 'position: relative; z-index: 1'
    const ripple = document.createElement('div')
    ripple.style.cssText =
      'position: absolute; pointer-events: none; background-color: rgb(0, 0, 0); opacity: 0.04'
    field.append(ripple)
    document.body.append(field)
    expect(pressableAt(host, 250, 200, boxes(ripple), small)).toEqual({ ok: true })
  })

  it('counts a layer as high as the button, itself or by what it is in', () => {
    const small = { width: 8, height: 8 }
    const covered = { ok: false, why: 'covered' }
    const overlay = decoy()
    overlay.style.backgroundColor = 'white'
    overlay.style.zIndex = '2147483646'
    expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual(covered)
    overlay.style.zIndex = '2147483645'
    expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual({ ok: true })
    // The wrapper's z-index lifts it, through a shadow root and its slot too
    const wrapper = document.createElement('div')
    wrapper.style.cssText = 'position: relative; z-index: 2147483647'
    const shadowHost = document.createElement('div')
    shadowHost.attachShadow({ mode: 'open' }).append(wrapper)
    wrapper.append(document.createElement('slot'))
    shadowHost.append(overlay)
    document.body.append(shadowHost)
    expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual(covered)
    wrapper.style.zIndex = '1'
    expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual({ ok: true })
    // Outside the button's parent every layer still counts
    document.documentElement.append(overlay)
    expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual(covered)
    overlay.remove()
  })

  it('counts a raised flex item over the button that is not positioned', () => {
    const row = document.createElement('div')
    row.style.display = 'flex'
    const item = document.createElement('div')
    item.style.cssText = 'pointer-events: none; z-index: 2147483647'
    row.append(item)
    document.body.append(row)
    expect(coverOver(host, boxes(item))).toBe(true)
  })

  it('sees a click-through cover between the sample points of a frame, and not a small icon there', () => {
    const overlay = document.createElement('div')
    overlay.style.cssText =
      'position: fixed; z-index: 2147483647; pointer-events: none; background-color: white'
    document.body.append(overlay)
    // Inside the frame, clear of its corners and its middle
    let over = { left: 120, top: 120, width: 80, height: 160 }
    const geometry: Geometry = {
      ...layout(),
      rect: (element) =>
        element === overlay ? over : { left: 100, top: 100, width: 320, height: 200 },
    }
    expect(coveredFrame(host, geometry)).toBe(true)
    over = { left: 140, top: 140, width: 24, height: 16 }
    expect(coveredFrame(host, geometry)).toBe(false)
  })

  it('refuses a sticky or relative click-through overlay (B-3)', () => {
    const small = { width: 8, height: 8 }
    for (const position of ['sticky', 'relative'] as const) {
      const overlay = decoy()
      overlay.style.position = position
      expect(coverOver(host, boxes(overlay)), position).toBe(true)
      expect(plainView(host, boxes(overlay)), position).toEqual({ ok: false, why: 'covered' })
      // Transparent click-through layer lets button presses through; an opaque one covers it
      expect(pressableAt(host, 250, 200, boxes(overlay), small), position).toEqual({ ok: true })
      overlay.style.backgroundColor = 'rgb(255, 255, 255)'
      expect(pressableAt(host, 250, 200, boxes(overlay), small), position).toEqual({
        ok: false,
        why: 'covered',
      })
      overlay.remove()
    }
  })

  it('fails closed when a click-through layer holds more than 500 descendants (B-3)', () => {
    const small = { width: 8, height: 8 }
    const overlay = decoy()
    for (let i = 0; i < 500; i += 1) overlay.append(document.createElement('div'))
    expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual({ ok: true })
    // One more descendant pushes past the cap and must fail closed as covered
    overlay.append(document.createElement('div'))
    expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual({
      ok: false,
      why: 'covered',
    })
  })

  it('detects a painted overlay inside an open shadow root of a click-through layer (B-3)', () => {
    const small = { width: 8, height: 8 }
    const overlay = decoy()
    const inner = document.createElement('div')
    const shadow = overlay.attachShadow({ mode: 'open' })
    shadow.append(inner)
    expect(pressableAt(host, 250, 200, boxes(inner), small)).toEqual({ ok: true })
    inner.style.backgroundColor = 'rgb(255, 255, 255)'
    expect(pressableAt(host, 250, 200, boxes(inner), small)).toEqual({
      ok: false,
      why: 'covered',
    })
    // A child inside the shadow root that takes presses is seen by elementsFromPoint, not a hidden cover
    inner.style.pointerEvents = 'auto'
    expect(pressableAt(host, 250, 200, boxes(inner), small)).toEqual({ ok: true })
  })

  it('detects painted ::before and ::after pseudo-element overlays (B-3)', () => {
    const small = { width: 8, height: 8 }
    const overlay = decoy()
    const real = window.getComputedStyle.bind(window)
    // jsdom gives a detached element no background colour, so what the rule says is laid over the computed style
    const pseudoStyle = (
      rules: Partial<Record<'display' | 'backgroundColor', string>>,
      content: string,
    ): CSSStyleDeclaration => {
      const base = real(document.createElement('div'))
      const said: Record<string, string> = { ...rules, content }
      return new Proxy(base, {
        get(target, prop) {
          if (typeof prop === 'string' && prop in said) return said[prop]
          const value = Reflect.get(target, prop, target)
          return typeof value === 'function' ? value.bind(target) : value
        },
      })
    }
    let before: CSSStyleDeclaration | null = null
    let after: CSSStyleDeclaration | null = null
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el, pseudo) => {
      if (el === overlay && pseudo === '::before' && before !== null) return before
      if (el === overlay && pseudo === '::after' && after !== null) return after
      return real(el, pseudo)
    })
    try {
      // No pseudo-element or an unpainted clearfix (`content: ""`) is not a cover
      after = pseudoStyle({ display: 'table' }, '""')
      expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual({ ok: true })
      // `content: none` generates no box even with a background colour
      before = pseudoStyle({ backgroundColor: 'rgb(255, 255, 255)' }, 'none')
      expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual({ ok: true })
      // Text drawn by `::before` covers the button
      before = pseudoStyle({ display: 'block' }, '"Continue"')
      expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual({
        ok: false,
        why: 'covered',
      })
      // An empty-content `::after` with a painted background also covers the button
      before = null
      after = pseudoStyle({ backgroundColor: 'rgb(255, 255, 255)' }, '""')
      expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual({
        ok: false,
        why: 'covered',
      })
    } finally {
      spy.mockRestore()
    }
  })

  it('detects a thick painted border while allowing thin or transparent ones (B-3)', () => {
    const small = { width: 8, height: 8 }
    const overlay = decoy()
    overlay.style.border = '20px solid transparent'
    expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual({ ok: true })
    overlay.style.border = '20px solid rgb(255, 255, 255)'
    expect(pressableAt(host, 250, 200, boxes(overlay), small)).toEqual({
      ok: false,
      why: 'covered',
    })
  })
})

describe('helpers', () => {
  it('samples the corners and the middle', () => {
    expect(samplePoints({ left: 0, top: 0, width: 100, height: 40 })).toHaveLength(5)
  })

  it('finds what is on top at a point', () => {
    expect(onTopAt(host, 1, 1, layout())).toBe(true)
    expect(
      onTopAt(
        host,
        1,
        1,
        layout(() => other),
      ),
    ).toBe(false)
  })

  it('names a position, so a move is noticed', () => {
    const a = signatureOf({ left: 1.2, top: 2, width: 3, height: 4 })
    expect(signatureOf({ left: 1.4, top: 2, width: 3, height: 4 })).toBe(a)
    expect(signatureOf({ left: 5, top: 2, width: 3, height: 4 })).not.toBe(a)
  })
})

describe('what a page draws where it hides it', () => {
  /** A popover in a closed shadow root, as Firefox hands it to a content script. */
  function closedDecoy(): void {
    const root = other.attachShadow({ mode: 'closed' })
    Object.defineProperty(other, 'openOrClosedShadowRoot', { configurable: true, value: root })
    const decoy = document.createElement('div')
    decoy.setAttribute('popover', 'manual')
    // jsdom hides every popover: it doesn't know this one is open
    decoy.style.display = 'block'
    const real = decoy.matches.bind(decoy)
    decoy.matches = ((selector: string) =>
      selector === ':popover-open' || real(selector)) as Element['matches']
    root.append(decoy)
  }

  it('finds a popover inside a closed shadow root', () => {
    closedDecoy()
    expect(otherTopLayer(host)).toHaveLength(1)
    expect(plainView(host, layout())).toEqual({ ok: false, why: 'covered' })
  })

  it('does not look inside our own hosts', () => {
    closedDecoy()
    expect(otherTopLayer(host, new Set([other]))).toEqual([])
  })

  it('refuses while a view transition is painted over the page', () => {
    const running = [{ effect: { pseudoElement: '::view-transition-new(root)' } }]
    Object.defineProperty(document, 'getAnimations', { configurable: true, value: () => running })
    try {
      expect(plainView(host, layout())).toEqual({ ok: false, why: 'covered' })
      running[0]!.effect.pseudoElement = '::after'
      expect(plainView(host, layout())).toEqual({ ok: true })
    } finally {
      delete (document as { getAnimations?: unknown }).getAnimations
    }
  })
})
