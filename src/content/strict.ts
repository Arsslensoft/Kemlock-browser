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

/** What filters do to the pixels, those of a field and of all its ancestors taken together: each multiplies the one before. */
interface Light {
  opacity: number
  brightness: number
  contrast: number
}

/** Adds the filter [value] to [light]; false when it can hide what is under it, alone or with what [light] holds already. */
function filtered(value: string, light: Light): boolean {
  const functions = /([a-z-]+)\(((?:[^()]|\([^()]*\))*)\)/g
  // Words that are no function: not a filter this can judge
  if (value.replace(functions, '').trim() !== '') return false
  for (const [, name, inside = ''] of value.matchAll(functions)) {
    const number = Number.parseFloat(inside) / (inside.trim().endsWith('%') ? 100 : 1)
    const amount = Number.isNaN(number) ? (name === 'blur' ? 0 : 1) : number
    if (name === 'opacity') light.opacity *= amount
    else if (name === 'blur') {
      if (amount > 1) return false
    } else if (name === 'brightness') {
      light.brightness *= amount
      if (light.brightness < 0.5 || light.brightness > 1.5) return false
    } else if (name === 'contrast') {
      light.contrast *= amount
      if (light.contrast < 0.5 || light.contrast > 2) return false
    } else if (name === 'invert') {
      // Half inverted is one flat grey; not at all, or all the way (dark-mode extensions), reads as before
      if (amount > 0.2 && amount < 0.8) return false
    } else if (!['drop-shadow', 'hue-rotate', 'grayscale', 'sepia', 'saturate'].includes(name!))
      return false
  }
  return true
}

/**
 * Whether a mask on a box lets too little through to read what is under it: every layer, laid out by its size, position and
 * repeat, covers little of the box with anything opaque. An image, or a gradient of a shape not measured here, is taken to
 * show what it covers.
 */
const masksAway = (value: string, box: Box, style: CSSStyleDeclaration): boolean => {
  const read = (name: string) =>
    topLevel(
      style.getPropertyValue(`mask-${name}`) || style.getPropertyValue(`-webkit-mask-${name}`),
    )
  const sizes = read('size')
  const positions = read('position')
  const repeats = read('repeat')
  return topLevel(value).every((layer, i) => {
    const { tile, share } = laid(
      sizes[i % sizes.length]!,
      positions[i % positions.length]!,
      repeats[i % repeats.length]!,
      box,
    )
    return share === 0 || share * shows(layer, tile) < leastFieldOpacity
  })
}

/** How much of its tile a mask layer shows, from 0 to 1. */
function shows(layer: string, tile: Box): number {
  if (layer.includes('url(')) return 1
  const colors = layer.match(/transparent|(?:rgba?|hsla?)\([^)]*\)|#[0-9a-f]+/gi) ?? []
  if (colors.length > 0 && colors.every(isClear)) return 0
  return meanAlpha(layer, tile) ?? discShare(layer, tile) ?? 1
}

/** A length of a mask's size or position in pixels, a percentage being of [of]; null for anything else. */
const lengthIn = (part: string, of: number): number | null => {
  const read = /^(-?[\d.]+)(px|%)?$/.exec(part)
  if (read === null) return null
  return read[2] === '%' ? (Number(read[1]) / 100) * of : Number(read[1])
}

/** The tile a mask layer is drawn as, and the share of [box] its tiles cover. A size not read here is taken to be the box. */
function laid(
  size: string,
  position: string,
  repeat: string,
  box: Box,
): { tile: Box; share: number } {
  const [w = 'auto', h = 'auto'] = size.trim().split(/\s+/).filter(Boolean)
  const tile = {
    ...box,
    width: lengthIn(w, box.width) ?? box.width,
    height: lengthIn(h, box.height) ?? box.height,
  }
  const words = repeat.trim().split(/\s+/).filter(Boolean)
  const [x = 'repeat', y = x] =
    words[0] === 'repeat-x'
      ? ['repeat', 'no-repeat']
      : words[0] === 'repeat-y'
        ? ['no-repeat', 'repeat']
        : words
  const [left = '0%', top = '0%'] = position.trim().split(/\s+/).filter(Boolean)
  const along = (repeats: string, length: number, at: string, full: number): number => {
    if (length <= 0) return 0
    if (repeats !== 'no-repeat') return 1
    // A percentage places the tile within what it leaves free
    const from = lengthIn(at, full - length) ?? 0
    return Math.max(0, Math.min(from + length, full) - Math.max(from, 0)) / full
  }
  return {
    tile,
    share: along(x, tile.width, left, box.width) * along(y, tile.height, top, box.height),
  }
}

/**
 * How much of [box] a radial gradient shows, where that is plain: nothing before its far corner, or only a disc of a radius
 * given in pixels, outside which it is clear. Null for any other.
 */
function discShare(layer: string, box: Box): number | null {
  const inside = /^radial-gradient\((.*)\)$/s.exec(layer)?.[1]
  if (inside === undefined) return null
  const parts = topLevel(inside)
  const shape = /^(transparent|rgba?\(|hsla?\(|#)/i.test(parts[0] ?? '') ? '' : parts.shift()!
  const stops = parts.map((part) => {
    const read = /^(transparent|(?:rgba?|hsla?)\([^)]*\)|#[0-9a-f]+|[a-z]+)\s*(.*)$/i.exec(part)
    return { alpha: alphaOf(read?.[1] ?? part), at: (read?.[2] ?? '').split(/\s+/)[0]! }
  })
  const last = stops[stops.length - 1]
  if (last === undefined) return null
  // Clear as far as the far corner, where a gradient of no other size ends
  const opaque = stops.findIndex((stop) => stop.alpha > 0)
  if (
    opaque > 0 &&
    !/closest|farthest-side|\d/.test(shape.split(/\bat\b/)[0]!) &&
    stops
      .slice(0, opaque + 1)
      .some((stop) => /%$/.test(stop.at) && Number.parseFloat(stop.at) >= 100)
  )
    return 0
  if (last.alpha > 0) return null
  const given = /(?:^|\s)([\d.]+)px(?=\s|$)/.exec(shape.split(/\bat\b/)[0]!)
  let radius = given === null ? null : Number(given[1])
  if (radius === null && shape === '' && stops.every((stop) => /^([\d.]+px|0)?$/.test(stop.at)))
    radius = Math.max(0, ...stops.map((stop) => Number.parseFloat(stop.at) || 0)) || null
  if (radius === null) return null
  return Math.min(1, (Math.PI * radius * radius) / (box.width * box.height))
}

/** [list] cut at its commas, those inside parentheses left alone. */
function topLevel(list: string): string[] {
  const parts: string[] = []
  let depth = 0
  let from = 0
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] === '(') depth += 1
    else if (list[i] === ')') depth -= 1
    else if (list[i] === ',' && depth === 0) {
      parts.push(list.slice(from, i).trim())
      from = i + 1
    }
  }
  parts.push(list.slice(from).trim())
  return parts
}

/** How opaque a colour of a gradient is, from 0 to 1. */
function alphaOf(color: string): number {
  if (isClear(color)) return 0
  const hex = /^#(?:[0-9a-f]{3}([0-9a-f])|[0-9a-f]{6}([0-9a-f]{2}))$/i.exec(color)
  if (hex !== null) return Number.parseInt(hex[1] ?? hex[2]!, 16) / (hex[1] ? 15 : 255)
  const last = /^(?:rgba?|hsla?)\((?:(?:[^,/]+,){3}|[^/]+\/)\s*([\d.]+)(%?)\s*\)$/i.exec(color)
  return last === null ? 1 : Number(last[1]) / (last[2] === '%' ? 100 : 1)
}

/** A gradient stop's position as a share of the line, [length] pixels long, or null for a form not read here. */
function share(position: string, length: number): number | null {
  const plain = /^(-?[\d.]+)(%|px)?$/.exec(position)
  if (plain !== null) {
    if (plain[2] === '%') return Number(plain[1]) / 100
    return Number(plain[1]) === 0 || plain[2] === 'px' ? Number(plain[1]) / length : null
  }
  const calc = /^calc\(([\d.]+)%\s*([-+])\s*([\d.]+)px\)$/.exec(position)
  if (calc === null) return null
  return Number(calc[1]) / 100 + ((calc[2] === '-' ? -1 : 1) * Number(calc[3])) / length
}

/** The mean opacity of a `linear-gradient` over a box, along its line; null when it is something else. */
function meanAlpha(layer: string, box: Box): number | null {
  const inside = /^linear-gradient\((.*)\)$/s.exec(layer)?.[1]
  if (inside === undefined) return null
  const parts = topLevel(inside)
  let across = false
  if (/^(to\s|-?[\d.]+(deg|turn|rad|grad)$)/.test(parts[0] ?? '')) {
    const direction = parts.shift()!
    across = /^to\s+(left|right)$/.test(direction) || /^-?(90|270)deg$/.test(direction)
  }
  const length = across ? box.width : box.height
  const stops: { alpha: number; at: number | null }[] = []
  for (const part of parts) {
    const read = /^(transparent|(?:rgba?|hsla?)\([^)]*\)|#[0-9a-f]+|[a-z]+)\s*(.*)$/i.exec(part)
    if (read === null) return null
    const alpha = alphaOf(read[1]!)
    const positions = read[2]!.match(/calc\([^)]*\)|[^\s]+/g) ?? [null]
    for (const position of positions) {
      const at = position === null ? null : share(position, length)
      if (position !== null && at === null) return null
      stops.push({ alpha, at })
    }
  }
  if (stops.length === 0) return null
  // Stops without a position are placed as CSS places them: the ends at the ends, the others evenly between their neighbours
  stops[0]!.at ??= 0
  stops[stops.length - 1]!.at ??= 1
  let reached = stops[0]!.at!
  for (let i = 1; i < stops.length; i += 1) {
    if (stops[i]!.at === null) {
      let next = i
      while (stops[next]!.at === null) next += 1
      const step = (Math.max(stops[next]!.at!, reached) - reached) / (next - i + 1)
      stops[i]!.at = reached + step
    }
    reached = stops[i]!.at = Math.max(stops[i]!.at!, reached)
  }
  const line = [
    { alpha: stops[0]!.alpha, at: Math.min(0, stops[0]!.at!) },
    ...stops,
    { alpha: stops[stops.length - 1]!.alpha, at: Math.max(1, reached) },
  ]
  let mean = 0
  for (let i = 1; i < line.length; i += 1) {
    const from = line[i - 1]!
    const to = line[i]!
    const low = Math.max(from.at!, 0)
    const high = Math.min(to.at!, 1)
    if (high <= low) continue
    const middle = ((low + high) / 2 - from.at!) / (to.at! - from.at!)
    mean += (high - low) * (from.alpha + (to.alpha - from.alpha) * middle)
  }
  return mean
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
  const light: Light = { opacity: 1, brightness: 1, contrast: 1 }
  let clipped = false
  for (let at: Element | null = element; at !== null; at = parentOf(at)) {
    const style = view.getComputedStyle(at)
    light.opacity *= Number.parseFloat(style.opacity || '1')
    const clip = style.getPropertyValue('clip-path')
    const filter = style.getPropertyValue('filter')
    const mask =
      style.getPropertyValue('mask-image') || style.getPropertyValue('-webkit-mask-image')
    if (!signIn) {
      if (!none(clip) || !none(filter) || !none(mask)) return false
    } else {
      if (!none(filter) && !filtered(filter, light)) return false
      if (!none(mask) && masksAway(mask, geometry.rect(at), style)) return false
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
  return light.opacity >= leastFieldOpacity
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
