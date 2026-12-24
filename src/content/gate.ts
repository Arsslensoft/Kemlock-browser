// What makes the menu "in plain view" from the page's side (design decision 9; spec "A click counts
// only on a menu in plain view"): the host element and every ancestor up to html are shown, opaque,
// unclipped and unfiltered, the host has a size, lies inside the viewport, and nothing is on top of
// it at the points the person could press. The menu's own frame adds IntersectionObserver v2 and
// the half-second delay (src/menu/gate.ts). Both run on every browser, since Firefox has no v2 and
// its elementsFromPoint skips elements that take no pointer: a page's own popover or modal dialog
// covers it, and so does a fixed element over the menu that lets clicks through when the menu is not
// on the top layer, where only another top-layer element can paint over it (coverOver).

import { shadowRootOf } from '../shared/capabilities'
import { parentOf, type Geometry } from './dom'

/** Why a menu is not in plain view. */
export type NotPlain = 'detached' | 'hidden' | 'faded' | 'tiny' | 'clipped' | 'covered'

export type Plain = { ok: true } | { ok: false; why: NotPlain }

/** Opacity below this counts as faded: the menu is meant to be seen as drawn. */
const leastOpacity = 0.99

/** The smallest a menu frame may be drawn, in pixels. */
export const leastSize = { width: 120, height: 40 }

const off = (value: string | undefined) => !value || value === 'none'

/** Whether the element or an ancestor is hidden, faded, clipped, masked or filtered. */
function styleVerdict(element: Element): NotPlain | null {
  const view = element.ownerDocument.defaultView
  if (view === null) return 'detached'
  let opacity = 1
  for (let at: Element | null = element; at !== null; at = parentOf(at)) {
    const style = view.getComputedStyle(at)
    if (style.display === 'none') return 'hidden'
    if (style.visibility === 'hidden' || style.visibility === 'collapse') return 'hidden'
    opacity *= Number.parseFloat(style.opacity || '1')
    if (!off(style.getPropertyValue('clip-path')) || !off(style.getPropertyValue('filter')))
      return 'clipped'
    const mask =
      style.getPropertyValue('mask-image') || style.getPropertyValue('-webkit-mask-image')
    if (!off(mask)) return 'clipped'
  }
  return opacity < leastOpacity ? 'faded' : null
}

/** Where a person could press on [host]: its corners, pulled in a little, and its centre. */
export function samplePoints(rect: {
  left: number
  top: number
  width: number
  height: number
}): [number, number][] {
  const inset = Math.min(4, rect.width / 4, rect.height / 4)
  const left = rect.left + inset
  const right = rect.left + rect.width - inset
  const top = rect.top + inset
  const bottom = rect.top + rect.height - inset
  return [
    [left, top],
    [right, top],
    [left, bottom],
    [right, bottom],
    [rect.left + rect.width / 2, rect.top + rect.height / 2],
  ]
}

/** Whether the topmost element at a point of the viewport is [host] (or inside it). */
export function onTopAt(host: Element, x: number, y: number, geometry: Geometry): boolean {
  const top = geometry.elementsAt(x, y)[0]
  return top === host || (top !== undefined && host.contains(top))
}

const noElements: ReadonlySet<Element> = new Set()

const matches = (element: Element, selector: string): boolean => {
  try {
    return element.matches(selector)
  } catch {
    return false
  }
}

/** Whether the element is on the top layer as a popover that is open, a modal dialog or a fullscreen element. */
export const onTopLayer = (element: Element): boolean =>
  matches(element, ':popover-open') || matches(element, ':modal') || matches(element, ':fullscreen')

/**
 * Every element of [root], inside shadow roots too (closed ones where the browser shows them: a page draws its decoy in one as
 * well as anywhere). Our own hosts are listed but not looked into.
 */
function allElements(
  root: ParentNode,
  host: Element,
  own: ReadonlySet<Element>,
  out: Element[] = [],
): Element[] {
  for (const element of Array.from(root.querySelectorAll('*'))) {
    out.push(element)
    if (element === host || own.has(element)) continue
    const shadow = shadowRootOf(element)
    if (shadow !== null) allElements(shadow, host, own, out)
  }
  return out
}

/**
 * The page's elements as allElements gives them, listed at the first call and kept: for a caller that reads them more than once
 * with no chance for the page to run between, so that one look at a long page lists it once.
 */
export function listedOnce(host: Element, own: ReadonlySet<Element> = noElements): Listing {
  let listed: Element[] | undefined
  return () => (listed ??= allElements(host.ownerDocument, host, own))
}

export type Listing = () => Element[]

/**
 * Whether a view transition runs in [doc]: its pictures are painted above the top layer, take no pointer and are no elements, so
 * a page can draw anything over the menu with one and nothing else here would find it.
 */
function inViewTransition(doc: Document): boolean {
  if (matches(doc.documentElement, ':active-view-transition')) return true
  if ((doc as { activeViewTransition?: unknown }).activeViewTransition) return true
  return (
    doc.getAnimations?.().some((animation) => {
      const effect = animation.effect as { pseudoElement?: string | null } | null
      return effect?.pseudoElement?.startsWith('::view-transition') === true
    }) ?? false
  )
}

/** [element] and everything in it, in its shadow root too. */
function subtree(element: Element, host: Element, own: ReadonlySet<Element>): Element[] {
  const out = [element]
  const shadow = shadowRootOf(element)
  if (shadow !== null) allElements(shadow, host, own, out)
  return allElements(element, host, own, out)
}

/** Whether [inner] is [outer] or in it, through shadow roots. */
function encloses(outer: Element, inner: Element): boolean {
  for (let at: Element | null = inner; at !== null; at = parentOf(at)) if (at === outer) return true
  return false
}

/** Whether [other] is part of the menu or a button, or around them: none of the page's doing. */
const isOurs = (other: Element, host: Element, own: ReadonlySet<Element>): boolean =>
  other === host || own.has(other) || host.contains(other) || encloses(other, host)

/** Whether [element] is a dialog, a fullscreen element or a popover that holds what is in it on the top layer. */
const holdsTopLayer = (element: Element): boolean =>
  element !== element.ownerDocument.body &&
  element !== element.ownerDocument.documentElement &&
  (matches(element, ':modal') || matches(element, ':popover-open'))

/**
 * The modal dialog or open popover [element] is in, the nearest one. Klavidor's button and menu for a field go inside it: outside
 * a modal dialog everything is inert, and a click outside a popover closes it.
 */
export function containerOf(element: Element): Element | null {
  for (let at: Element | null = element; at !== null; at = parentOf(at))
    if (holdsTopLayer(at)) return at
  return null
}

/**
 * The modal dialog a prompt goes into, so that it can be pressed at all: the one the focus is in, else the last one open in the
 * page. Null when the page has none open.
 */
export function pageModal(doc: Document): Element | null {
  let active = doc.activeElement
  for (let inner = active; inner !== null; inner = shadowRootOf(active!)?.activeElement ?? null)
    active = inner
  for (let at: Element | null = active; at !== null; at = parentOf(at))
    if (holdsTopLayer(at) && matches(at, ':modal')) return at
  const open = Array.from(doc.querySelectorAll('dialog')).filter((dialog) =>
    matches(dialog, ':modal'),
  )
  return open[open.length - 1] ?? null
}

/** The other popovers and modal dialogs the page has open on the top layer. */
export function otherTopLayer(
  host: Element,
  own: ReadonlySet<Element> = noElements,
  listing: Listing = listedOnce(host, own),
): Element[] {
  return listing().filter(
    (other) =>
      !isOurs(other, host, own) &&
      (other.hasAttribute('popover') ||
        other.localName === 'dialog' ||
        matches(other, ':fullscreen')) &&
      onTopLayer(other),
  )
}

/** Whether a colour as computed is no colour at all. */
const clear = (color: string): boolean =>
  color === '' || color === 'transparent' || /^(rgba|hsla)\(.*[,/]\s*0(\.0+)?%?\s*\)$/.test(color)

const replaced = new Set(['img', 'svg', 'canvas', 'video', 'iframe', 'picture', 'object', 'embed'])

/** Borders wider than this (CSS px) can paint a solid decoy surface rather than a thin field frame. */
const thickBorder = 2

const borderSides = ['top', 'right', 'bottom', 'left'] as const

/** Whether [style] draws a visible border thick enough to paint over a button. */
function hasThickBorder(style: CSSStyleDeclaration): boolean {
  for (const side of borderSides) {
    const line = style.getPropertyValue(`border-${side}-style`) || style.borderStyle
    if (off(line) || line === 'hidden') continue
    const width = Number.parseFloat(
      style.getPropertyValue(`border-${side}-width`) || style.borderWidth || '0',
    )
    if (!(width > thickBorder)) continue
    const color = style.getPropertyValue(`border-${side}-color`) || style.borderColor
    if (color === '' ? style.color === '' || !clear(style.color) : !clear(color)) return true
  }
  return false
}

/** Whether [style] paints a visible surface: background, image, shadow, backdrop blur, or thick border. */
function paintsSurface(style: CSSStyleDeclaration): boolean {
  if (!clear(style.backgroundColor)) return true
  if (!off(style.backgroundImage)) return true
  // A shadow list never holds `none`; jsdom writes no shadow as `currentcolor none`
  if (!off(style.boxShadow) && !/(^|\s)none(\s|$)/.test(style.boxShadow)) return true
  if (!off(style.getPropertyValue('backdrop-filter'))) return true
  return hasThickBorder(style)
}

const pseudos = ['::before', '::after'] as const

const isBlankQuoted = (value: string, quote: string): boolean =>
  value.startsWith(quote) && value.endsWith(quote) && value.slice(1, -1).trim() === ''

/** Whether a `::before` or `::after` pseudo-element of [element] draws visible text or a painted surface. */
function paintsPseudo(element: Element, view: Window): boolean {
  for (const which of pseudos) {
    const pseudo = view.getComputedStyle(element, which)
    const content = pseudo.content
    // `none`, `normal`, or unset (`''` in jsdom when no rule matches) generate no pseudo-element box
    if (!content || content === 'none' || content === 'normal') continue
    if (
      pseudo.display === 'none' ||
      pseudo.visibility === 'hidden' ||
      pseudo.visibility === 'collapse'
    )
      continue
    if (!(Number.parseFloat(pseudo.opacity || '1') > 0)) continue
    const blank = isBlankQuoted(content, '"') || isBlankQuoted(content, "'")
    if (!blank) return true
    if (paintsSurface(pseudo)) return true
  }
  return false
}

/**
 * Whether [element] draws something that could pose as a button: a background, an image, a shadow, a blur behind it, a thick
 * painted border, a painted `::before`/`::after` pseudo-element, text of its own, or a picture. A thin border or an outline is
 * not one: a material design field draws a one pixel fieldset over the whole field, click-through, which is not a decoy.
 */
function paints(element: Element, style: CSSStyleDeclaration, view: Window): boolean {
  if (paintsSurface(style)) return true
  if (replaced.has(element.localName)) return true
  if (
    Array.from(element.childNodes).some(
      (node) => node.nodeType === 3 && (node.textContent ?? '').trim() !== '',
    )
  )
    return true
  return paintsPseudo(element, view)
}

const overlayPositions = new Set(['fixed', 'absolute', 'sticky', 'relative'])

/** The element [element] is drawn in: its slot, else its parent or shadow host. */
const drawnIn = (element: Element): Element | null => element.assignedSlot ?? parentOf(element)

const zOf = (style: CSSStyleDeclaration): number => Number.parseInt(style.zIndex, 10)

/** Whether z-index layers [element]: it is positioned, or is a flex or grid item with one. */
function layered(element: Element, style: CSSStyleDeclaration, view: Window): boolean {
  if (overlayPositions.has(style.position)) return true
  if (Number.isNaN(zOf(style))) return false
  const parent = drawnIn(element)
  return parent !== null && /flex|grid/.test(view.getComputedStyle(parent).display)
}

/**
 * Whether [other] could paint above [host]. Inside the host's parent only a z-index at least the host's does that: on [other]
 * itself, its pseudo-elements, or an element between it and that parent (a stacking context there paints as one, so this errs
 * towards yes). A tie goes to tree order or flex `order`, so it counts. Without this a page's ordinary layers (a ripple, or
 * everything under a dialog's `body { pointer-events: none }`) would leave the button dead. Outside the host's parent, or
 * when the host has no z-index to compare with, the answer is yes, and in a 3D context z-index does not decide.
 */
function canPaintOver(other: Element, host: Element, view: Window): boolean {
  const parent = host.parentElement
  const level = zOf(view.getComputedStyle(host))
  if (parent === null || Number.isNaN(level)) return true
  const reaches = (style: CSSStyleDeclaration): boolean => zOf(style) >= level
  if (pseudos.some((which) => reaches(view.getComputedStyle(other, which)))) return true
  for (let at: Element | null = other; at !== null; at = drawnIn(at)) {
    if (at === parent)
      return view.getComputedStyle(parent).getPropertyValue('transform-style') === 'preserve-3d'
    if (reaches(view.getComputedStyle(at))) return true
  }
  return true
}

/**
 * Whether the page has something over [host] that elementsFromPoint can't see: a popover or modal
 * dialog of its own; or, when [host] is not on the top layer (no popover support, or it failed to
 * show), a positioned element (fixed, absolute, sticky or relative, or a flex or grid item with a
 * z-index) over the menu's box that is shown but takes no pointer, so a press goes through it to the
 * menu while the person sees what it draws, and that can paint above the host (canPaintOver). A host on the top layer can't be painted over by an ordinary element, so a page's
 * click-through toast layer is no cover. With [paintedOnly], a layer that draws nothing itself is
 * no cover either (a button's press: see `pressableAt`).
 */
export function coverOver(
  host: Element,
  geometry: Geometry,
  own: ReadonlySet<Element> = noElements,
  paintedOnly = false,
  listing: Listing = listedOnce(host, own),
  cover?: Cover,
): boolean {
  const view = host.ownerDocument.defaultView
  if (view === null) return false
  const box = geometry.rect(host)
  if (
    otherTopLayer(host, own, listing).some((other) =>
      mayPaintOver(other, host, own, box, geometry, view),
    )
  )
    return true
  if (matches(host, ':popover-open')) return drawnBehind(host, own, box, geometry, view)
  for (const other of listing()) {
    if (isOurs(other, host, own)) continue
    const style = view.getComputedStyle(other)
    if (style.pointerEvents !== 'none') continue
    if (!layered(other, style, view)) continue
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    )
      continue
    if (!(Number.parseFloat(style.opacity || '1') > 0)) continue
    // Before the layer's descendants are counted: a whole app under the host is no cover
    if (!canPaintOver(other, host, view)) continue
    if (
      paintedOnly
        ? paintsOver(other, box, geometry, view, cover)
        : overlaps(geometry.rect(other), box)
    )
      return true
  }
  return false
}

type Box = { left: number; top: number; width: number; height: number }

/** What painted click-through elements lie over a box, added up: more than [most] of it in pixels is a cover, wherever it is. */
type Cover = { most: number; area: number; counted: Set<Element> }

const grow = (rect: Box, by: number): Box => ({
  left: rect.left - by,
  top: rect.top - by,
  width: rect.width + 2 * by,
  height: rect.height + 2 * by,
})

const shared = (rect: Box, box: Box): number =>
  Math.max(
    0,
    Math.min(rect.left + rect.width, box.left + box.width) - Math.max(rect.left, box.left),
  ) *
  Math.max(0, Math.min(rect.top + rect.height, box.top + box.height) - Math.max(rect.top, box.top))

/** How far past its box a shadow list paints. */
function shadowReach(value: string | undefined): number {
  if (off(value)) return 0
  return Math.max(
    0,
    ...value!.split(/,(?![^(]*\))/).map((shadow) => {
      if (/\binset\b/.test(shadow)) return 0
      const [x = 0, y = 0, blur = 0, spread = 0] = shadow
        .replace(/\([^)]*\)/g, '')
        .split(/\s+/)
        .filter((part) => /^-?[\d.]+(px)?$/.test(part))
        .map(Number.parseFloat)
      return Math.max(Math.abs(x), Math.abs(y)) + blur + Math.max(0, spread)
    }),
  )
}

/** How far past its box [style] paints: its shadows and its outline. */
function paintReach(style: CSSStyleDeclaration): number {
  const outline = off(style.outlineStyle)
    ? 0
    : (Number.parseFloat(style.outlineWidth) || 0) +
      Math.max(0, Number.parseFloat(style.outlineOffset) || 0)
  return Math.max(outline, shadowReach(style.boxShadow))
}

const set = (style: CSSStyleDeclaration, name: string, ...plain: string[]): boolean => {
  const value = style.getPropertyValue(name)
  return value !== '' && value !== 'none' && !plain.includes(value)
}

/** Whether [style] paints outside its box in a way not measured here. */
const paintsAfar = (element: Element, style: CSSStyleDeclaration): boolean =>
  set(style, 'filter') ||
  set(style, 'border-image-source') ||
  set(style, '-webkit-box-reflect') ||
  set(style, 'text-decoration-thickness', 'auto', 'from-font') ||
  set(style, 'text-underline-offset', 'auto') ||
  set(style, '-webkit-text-stroke-width', '0px') ||
  (element.localName === 'svg' && style.overflow === 'visible')

/** Whether the text directly in [node] is drawn over [box], wherever it was pushed to. */
function textOver(node: Node, reach: number, box: Box): boolean {
  return Array.from(node.childNodes).some((child) => {
    if (child.nodeType !== 3 || (child.textContent ?? '').trim() === '') return false
    const range = child.ownerDocument!.createRange()
    range.selectNodeContents(child)
    return Array.from(range.getClientRects?.() ?? []).some(
      (rect) => shared(grow(rect, reach), box) > 0,
    )
  })
}

/**
 * Whether [other], a popover or dialog of the page's that doesn't hold the menu, can have something of itself over [box]. A modal
 * one does (it makes the rest of the page inert). A popover elsewhere (a toast, a tooltip) does not, but only when all of it can
 * be measured and none of it reaches the box.
 */
function mayPaintOver(
  other: Element,
  host: Element,
  own: ReadonlySet<Element>,
  box: Box,
  geometry: Geometry,
  view: Window,
): boolean {
  if (matches(other, ':modal') || matches(other, ':fullscreen')) return true
  if (paintsSurface(view.getComputedStyle(other, '::backdrop'))) return true
  const elements = subtree(other, host, own)
  if (elements.length > layerElements) return true
  return elements.some((element) => {
    const style = view.getComputedStyle(element)
    if (style.display === 'none') return false
    if (paintsAfar(element, style) || paintsPseudo(element, view)) return true
    if (shared(grow(geometry.rect(element), paintReach(style)), box) > 0) return true
    const reach = shadowReach(style.textShadow)
    const shadow = shadowRootOf(element)
    return textOver(element, reach, box) || (shadow !== null && textOver(shadow, reach, box))
  })
}

/** The share of the menu that click-through surfaces around it may lie over: a field's floating label or a ripple is far less. */
const mostBehind = 0.3

/**
 * Whether the dialog or popover the menu is in has painted, click-through surfaces over much of the menu's box. They are behind
 * the menu as long as it stays last on the top layer (top-layer.ts), which a page can try to undo, and then nothing else here
 * would see them.
 */
function drawnBehind(
  host: Element,
  own: ReadonlySet<Element>,
  box: Box,
  geometry: Geometry,
  view: Window,
): boolean {
  let container: Element | null = null
  for (let at = parentOf(host); at !== null; at = parentOf(at))
    if (holdsTopLayer(at)) container = at
  if (container === null) return false
  let over = 0
  for (const element of subtree(container, host, own)) {
    if (isOurs(element, host, own)) continue
    const style = view.getComputedStyle(element)
    if (style.pointerEvents !== 'none' || style.display === 'none') continue
    if (style.visibility === 'hidden' || style.visibility === 'collapse') continue
    if (!(Number.parseFloat(style.opacity || '1') > 0)) continue
    const pseudo = paintsPseudo(element, view)
    if (!paintsSurface(style) && !replaced.has(element.localName) && !pseudo) continue
    const covered = shared(grow(geometry.rect(element), paintReach(style)), box)
    const drawn = pseudo
      ? Math.max(
          0,
          ...pseudos.map((which) => {
            const at = view.getComputedStyle(element, which)
            return Number.parseFloat(at.width) * Number.parseFloat(at.height) || 0
          }),
        )
      : 0
    over += Math.max(covered, drawn)
  }
  return over > mostBehind * box.width * box.height
}

const holds = (rect: Box, x: number, y: number): boolean =>
  x >= rect.left && x <= rect.left + rect.width && y >= rect.top && y <= rect.top + rect.height

const overlaps = (rect: Box, box: Box): boolean =>
  Math.min(rect.left + rect.width, box.left + box.width) - Math.max(rect.left, box.left) > 0 &&
  Math.min(rect.top + rect.height, box.top + box.height) - Math.max(rect.top, box.top) > 0

/** The most of a click-through layer's descendants looked at before failing closed as covered. */
const layerElements = 500

type LayerNode = { element: Element; pointerNone: boolean }

/**
 * Whether a click-through [layer], or what it holds (including inside shadow roots) that lets presses through as well,
 * draws something over [box]. What it holds that takes presses (a modal wrapper's dialog) is not counted as a hidden cover
 * itself, as elementsFromPoint sees it, though click-through descendants inside it are still checked. When the subtree holds
 * more than [layerElements] descendants, this fails closed so an attacker cannot bury a decoy past the cap.
 */
function paintsOver(
  layer: Element,
  box: Box,
  geometry: Geometry,
  view: Window,
  cover?: Cover,
): boolean {
  // Where a person could press, as plainView looks: a layer may leave the middle free and pose everywhere else
  const points = samplePoints(box)
  const stack: LayerNode[] = [{ element: layer, pointerNone: true }]
  let visited = 0
  while (stack.length > 0) {
    const { element, pointerNone } = stack.pop()!
    if (element !== layer) {
      visited += 1
      if (visited > layerElements) return true
    }
    const style = view.getComputedStyle(element)
    if (style.display === 'none') continue
    if (!(Number.parseFloat(style.opacity || '1') > 0)) continue
    const pe = style.pointerEvents
    const isPointerNone = pe === 'none' || (pe === '' && pointerNone)
    if (
      isPointerNone &&
      style.visibility !== 'hidden' &&
      style.visibility !== 'collapse' &&
      paints(element, style, view)
    ) {
      const rect = geometry.rect(element)
      if (points.some(([x, y]) => holds(rect, x, y))) return true
      if (cover !== undefined && !cover.counted.has(element)) {
        cover.counted.add(element)
        cover.area += shared(rect, box)
        if (cover.area > cover.most) return true
      }
    }
    for (let i = element.children.length - 1; i >= 0; i -= 1)
      stack.push({ element: element.children[i]!, pointerNone: isPointerNone })
    const root = shadowRootOf(element)
    if (root !== null) {
      for (let i = root.children.length - 1; i >= 0; i -= 1)
        stack.push({ element: root.children[i]!, pointerNone: isPointerNone })
    }
  }
  return false
}

/**
 * Whether [host] is in plain view: shown, opaque, big enough, inside the viewport, and on top at
 * its corners and centre, with nothing of the page's own over it that lets presses through. [needSize]
 * is the smallest it may be (a button has less than a menu); [own] are our other hosts.
 */
export function plainView(
  host: Element,
  geometry: Geometry,
  needSize: { width: number; height: number } = leastSize,
  own: ReadonlySet<Element> = noElements,
  paintedOnly = false,
  listing?: Listing,
): Plain {
  if (!host.isConnected) return { ok: false, why: 'detached' }
  const style = styleVerdict(host)
  if (style !== null) return { ok: false, why: style }
  const rect = geometry.rect(host)
  if (rect.width < needSize.width || rect.height < needSize.height)
    return { ok: false, why: 'tiny' }
  const { width, height } = geometry.viewport()
  if (
    rect.left < 0 ||
    rect.top < 0 ||
    rect.left + rect.width > width ||
    rect.top + rect.height > height
  )
    return { ok: false, why: 'clipped' }
  for (const [x, y] of samplePoints(rect))
    if (!onTopAt(host, x, y, geometry)) return { ok: false, why: 'covered' }
  if (inViewTransition(host.ownerDocument)) return { ok: false, why: 'covered' }
  if (coverOver(host, geometry, own, paintedOnly, listing)) return { ok: false, why: 'covered' }
  return { ok: true }
}

/** The share of a frame that painted click-through elements may lie over between its sample points: a brand icon is less. */
const mostOfFrame = 0.1

/**
 * Whether the page has something drawn over a [frame] it embeds, which nothing inside the frame can see: a view transition, a
 * popover or dialog of the page's, or a layer that lets presses through and paints over one of the frame's sample points or more
 * than [mostOfFrame] of it.
 */
export function coveredFrame(
  frame: Element,
  geometry: Geometry,
  own: ReadonlySet<Element> = noElements,
): boolean {
  if (inViewTransition(frame.ownerDocument)) return true
  const { width, height } = geometry.rect(frame)
  const cover: Cover = { most: mostOfFrame * width * height, area: 0, counted: new Set() }
  return coverOver(frame, geometry, own, true, listedOnce(frame, own), cover)
}

/** A click at [x], [y] (viewport pixels) counts only when the point is on [host] and it is in plain view. */
export function plainAt(
  host: Element,
  x: number,
  y: number,
  geometry: Geometry,
  needSize?: { width: number; height: number },
  own?: ReadonlySet<Element>,
): Plain {
  const plain = plainView(host, geometry, needSize, own)
  if (!plain.ok) return plain
  return onTopAt(host, x, y, geometry) ? plain : { ok: false, why: 'covered' }
}

/**
 * A press on a field's button counts as plainAt says, except that a page layer that lets presses through and draws nothing itself
 * does not cover the button. A page's modal wrapper is such a layer: X's sign-in draws its dialog in a fixed, full-page layer that
 * takes no pointer and paints nothing, and the button in its field took no press. A layer that draws something (a decoy of a
 * button, a label) still covers it: the press would go through it to Klavidor's button while the person sees the decoy.
 */
export function pressableAt(
  host: Element,
  x: number,
  y: number,
  geometry: Geometry,
  needSize: { width: number; height: number },
  own: ReadonlySet<Element> = noElements,
): Plain {
  const plain = plainView(host, geometry, needSize, own, true)
  if (!plain.ok) return plain
  return onTopAt(host, x, y, geometry) ? plain : { ok: false, why: 'covered' }
}

/** A string that changes when the host moves or is resized, so the menu restarts its delay. */
export function signatureOf(rect: { left: number; top: number; width: number; height: number }) {
  return [rect.left, rect.top, rect.width, rect.height].map((n) => Math.round(n)).join(',')
}
