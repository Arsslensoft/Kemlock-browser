// A stricter test of what the person can see, for the fields a card or an identity fills (docs/plans/add-items.md): a page can hide
// a field from the person by many means that `isVisible` lets through (one pixel, far off the page, clipped away, almost
// transparent), and a card or an identity is more than a login's one value to hand to a field nobody can see. A field must be at
// least 8 by 8 pixels, inside the page's own extent, not clipped by any ancestor, and at least half opaque, and a fill reaches
// only fields in the viewport or near the field the person clicked. A sign-in or code field gets the same test with one
// difference (`signInVisible`): a filter, clip path or mask that hides nothing, as a card's shadow or rounded corners or a
// dark-mode extension's inverted page, doesn't make it unseen.
import { isVisible, parentOf, type Geometry } from './dom'

/** The smallest a field may be drawn, in pixels, each way. */
export const leastFieldSize = 8

/** The least opacity a field may have, its ancestors' included. */
export const leastFieldOpacity = 0.5

/** How far from the clicked field a field may be to be filled with it when it is out of the viewport, in pixels. */
export const nearField = 600

export interface Box {
  left: number
  top: number
  width: number
  height: number
}

const none = (value: string | undefined) => !value || value === 'none' || value === 'auto'

/** Whether [outer] and [inner] share any area. */
const overlaps = (outer: Box, inner: Box): boolean =>
  inner.left < outer.left + outer.width &&
  inner.left + inner.width > outer.left &&
  inner.top < outer.top + outer.height &&
  inner.top + inner.height > outer.top

/**
 * Whether [element] is plainly in the person's sight: shown and uncovered (`isVisible`), at least 8 by 8 pixels, inside the page's
 * scroll extent and not off its top or left, with no ancestor that clips it away (a `clip-path`, a legacy `clip`, a filter or a
 * mask, or an `overflow: hidden` box with no size or none of the field in it), and at least half opaque all the way up.
 */
export function strictlyVisible(element: Element, geometry: Geometry): boolean {
  return seen(element, geometry, false)
}

/** `strictlyVisible` for a sign-in or code field, which refuses only the filters, clip paths and masks that can hide. */
export function signInVisible(element: Element, geometry: Geometry): boolean {
  return seen(element, geometry, true)
}

/** The least of the pixels' own light a filter leaves, or null when it can hide what is under it. */
function filterOpacity(value: string): number | null {
  const functions = /([a-z-]+)\(((?:[^()]|\([^()]*\))*)\)/g
  // Words that are no function: not a filter this can judge
  if (value.replace(functions, '').trim() !== '') return null
  let opacity = 1
  for (const [, name, inside = ''] of value.matchAll(functions)) {
    const number = Number.parseFloat(inside) / (inside.trim().endsWith('%') ? 100 : 1)
    const amount = Number.isNaN(number) ? (name === 'blur' ? 0 : 1) : number
    if (name === 'opacity') opacity *= amount
    else if (name === 'blur') {
      if (amount > 1) return null
    } else if (name === 'brightness') {
      if (amount < 0.5 || amount > 1.5) return null
    } else if (name === 'contrast') {
      if (amount < 0.5 || amount > 2) return null
    } else if (name === 'invert') {
      // Half inverted is one flat grey; not at all, or all the way (dark-mode extensions), reads as before
      if (amount > 0.2 && amount < 0.8) return null
    } else if (!['drop-shadow', 'hue-rotate', 'grayscale', 'sepia', 'saturate'].includes(name!))
      return null
  }
  return opacity
}

/** Whether a mask lets nothing through: a gradient or list of colors that are all transparent. */
const masksAll = (value: string): boolean => {
  if (value.includes('url(')) return false
  const colors = value.match(/transparent|(?:rgba?|hsla?)\([^)]*\)|#[0-9a-f]+/gi) ?? []
  return colors.length > 0 && colors.every(isClear)
}

/** Whether a colour's alpha is nothing. It is the fourth value or follows a slash: the `0` of `rgb(0, 0, 0)` is its blue. */
const isClear = (color: string): boolean =>
  color === 'transparent' ||
  /^(?:rgba?|hsla?)\((?:(?:[^,/]+,){3}|[^/]+\/)\s*0(\.0+)?%?\s*\)$/i.test(color)

/** `inset(0)`, with or without rounded corners: it clips nothing away but the corners. */
const wholeBox = (value: string): boolean => /^inset\((0(px|%)?\s*)+(round\s[^)]*)?\)$/.test(value)

/** Whether the field itself is on top at three points along its middle, which a clip path over any of them would prevent. */
function hitAlong(element: Element, box: Box, geometry: Geometry): boolean {
  const labels = element instanceof HTMLInputElement ? Array.from(element.labels ?? []) : []
  const y = box.top + box.height / 2
  const { width, height } = geometry.viewport()
  return [0.15, 0.5, 0.85].every((share) => {
    const x = box.left + box.width * share
    if (x < 0 || y < 0 || x >= width || y >= height) return false
    const top = geometry.elementsAt(x, y)[0]
    return top !== undefined && (element.contains(top) || labels.includes(top as HTMLLabelElement))
  })
}

function seen(element: Element, geometry: Geometry, signIn: boolean): boolean {
  if (!isVisible(element, geometry)) return false
  const doc = element.ownerDocument
  const view = doc.defaultView
  if (view === null) return false
  const box = geometry.rect(element)
  if (box.width < leastFieldSize || box.height < leastFieldSize) return false
  // In page coordinates: not off the top or the left, nor beyond the far edges of the page
  const { width, height } = geometry.viewport()
  const pageLeft = box.left + (view.scrollX || 0)
  const pageTop = box.top + (view.scrollY || 0)
  const extentWidth = Math.max(doc.documentElement.scrollWidth, doc.body?.scrollWidth ?? 0, width)
  const extentHeight = Math.max(
    doc.documentElement.scrollHeight,
    doc.body?.scrollHeight ?? 0,
    height,
  )
  if (pageLeft + box.width <= 0 || pageTop + box.height <= 0) return false
  if (pageLeft >= extentWidth || pageTop >= extentHeight) return false
  let opacity = 1
  let clipped = false
  for (let at: Element | null = element; at !== null; at = parentOf(at)) {
    const style = view.getComputedStyle(at)
    opacity *= Number.parseFloat(style.opacity || '1')
    const clip = style.getPropertyValue('clip-path')
    const filter = style.getPropertyValue('filter')
    const mask =
      style.getPropertyValue('mask-image') || style.getPropertyValue('-webkit-mask-image')
    if (!signIn) {
      if (!none(clip) || !none(filter) || !none(mask)) return false
    } else {
      if (!none(filter)) {
        const left = filterOpacity(filter)
        if (left === null) return false
        opacity *= left
      }
      if (!none(mask) && masksAll(mask)) return false
      if (!none(clip) && !wholeBox(clip)) clipped = true
    }
    if (at !== element) {
      const absolute = style.position === 'absolute' || style.position === 'fixed'
      if (absolute && !none(style.getPropertyValue('clip'))) return false
      const clips =
        ['hidden', 'clip'].includes(style.overflowX) || ['hidden', 'clip'].includes(style.overflowY)
      if (clips) {
        const own = geometry.rect(at)
        if (own.width < 1 || own.height < 1 || !overlaps(own, box)) return false
      }
    }
  }
  // What a clip path leaves of the field is what the pointer finds there
  if (clipped && !hitAlong(element, box, geometry)) return false
  return opacity >= leastFieldOpacity
}

/**
 * Whether a fill may reach [element]: it is in the viewport, or within [nearField] pixels of [anchor], the field the person clicked.
 * Nothing farther is filled, so a field the person never saw cannot be handed their details because a page parked it far away.
 */
export function inReach(element: Element, geometry: Geometry, anchor?: Box): boolean {
  const box = geometry.rect(element)
  const { width, height } = geometry.viewport()
  if (overlaps({ left: 0, top: 0, width, height }, box)) return true
  if (anchor === undefined) return false
  return overlaps(
    {
      left: anchor.left - nearField,
      top: anchor.top - nearField,
      width: anchor.width + 2 * nearField,
      height: anchor.height + 2 * nearField,
    },
    box,
  )
}
