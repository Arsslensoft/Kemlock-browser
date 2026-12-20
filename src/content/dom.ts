// Reads a frame's fields into the descriptions src/content/fields.ts takes
// (design decision 7): what each field says of itself, and whether the
// person can see it. Inside open shadow roots too.

import type { FieldDescription } from './fields'

/** What a field of a form is: an input, a select (a month, a country) or a text area (an address). */
export type FieldElement = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement

/** Where things are on screen: the page's own, or a stand-in in the tests. */
export interface Geometry {
  rect(element: Element): { left: number; top: number; width: number; height: number }
  /** The elements at a point of the viewport, topmost first. */
  elementsAt(x: number, y: number): Element[]
  viewport(): { width: number; height: number }
}

/**
 * The elements at a point, topmost first, through open shadow roots. A document's `elementsFromPoint` stops at each shadow host
 * (a web component such as Authentik's `ak-flow-executor`), so a field inside one would look covered by its own host: each
 * host with an open root has the elements of its root at the point just before it, and so on down. A closed root (Kemlock's
 * own button and menu) is not opened.
 */
export function elementsAtPoint(doc: Document, x: number, y: number): Element[] {
  const open = (list: Element[], depth: number): Element[] =>
    list.flatMap((element) => {
      const root = element.shadowRoot
      if (root === null || depth > 32) return [element]
      // The root's own elements over its host: its list, in paint order, also has the host and the page around it. One listed
      // after the host is painted under the host's own box (a field at z-index -1 behind it), so the person doesn't see it
      const list = root.elementsFromPoint(x, y)
      const at = list.indexOf(element)
      const own = (at >= 0 ? list.slice(0, at) : list).filter(
        (inner) => inner.getRootNode() === root,
      )
      return [...open(own, depth + 1), element]
    })
  return open(doc.elementsFromPoint(x, y), 0)
}

/**
 * The part of the viewport the page is drawn in: without its scroll bars. The window's inner size has them, and a card placed
 * against it lies partly under the bar on a page that scrolls (Linux and Windows draw a bar that takes room), where nothing
 * of it is found on top, so its gate took no click. The root scroller's client size is the viewport without them (in quirks
 * mode too, where that is the body); a document with none falls back to the inner size.
 */
export function viewportOf(doc: Document): { width: number; height: number } {
  const view = doc.defaultView
  const outer = { width: view?.innerWidth ?? 0, height: view?.innerHeight ?? 0 }
  const root = doc.scrollingElement
  if (root === null) return outer
  const inner = (client: number, whole: number) => (client > 0 ? Math.min(client, whole) : whole)
  return {
    width: inner(root.clientWidth, outer.width),
    height: inner(root.clientHeight, outer.height),
  }
}

export const pageGeometry = (doc: Document): Geometry => ({
  rect: (element) => element.getBoundingClientRect(),
  elementsAt: (x, y) => elementsAtPoint(doc, x, y),
  viewport: () => viewportOf(doc),
})

// Inputs that never take text typed into them
const notText = new Set([
  'hidden',
  'submit',
  'button',
  'reset',
  'image',
  'checkbox',
  'radio',
  'file',
  'range',
  'color',
])

/** Below this, with its ancestors', a field is faded out of sight. */
const leastOpacity = 0.1

/** Every text input of [root], in page order, inside open shadow roots too. */
function inputsOf(root: Document | ShadowRoot): HTMLInputElement[] {
  const out: HTMLInputElement[] = []
  const doc = root instanceof Document ? root : root.ownerDocument
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const element = node as Element
    if (element.localName === 'input' && !notText.has((element as HTMLInputElement).type))
      out.push(element as HTMLInputElement)
    if (element.shadowRoot) out.push(...inputsOf(element.shadowRoot))
  }
  return out
}

/** The element in focus, through open shadow roots. */
function focusedElement(doc: Document): Element | null {
  let active = doc.activeElement
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
  return active
}

const text = (value: string | null | undefined) => value?.replace(/\s+/g, ' ').trim() ?? ''

/** The text of the elements [input] names by id in [attribute], in its own document or shadow root. */
function referenced(input: HTMLInputElement, attribute: string): string[] {
  const root = input.getRootNode() as Document | ShadowRoot
  return (input.getAttribute(attribute) ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => text(root.getElementById?.(id)?.textContent))
}

/**
 * What [input] says of itself: its name and id, its placeholder, its title, and what its labels, screen readers and the text
 * that describes it say.
 */
function wordsOf(input: HTMLInputElement): string[] {
  return [
    input.getAttribute('name'),
    input.getAttribute('id'),
    input.getAttribute('placeholder'),
    input.getAttribute('aria-label'),
    input.getAttribute('title'),
    ...Array.from(input.labels ?? [], (label) => text(label.textContent)),
    ...referenced(input, 'aria-labelledby'),
    ...referenced(input, 'aria-describedby'),
  ].filter((word): word is string => word !== null && word.trim() !== '')
}

/** Whether the person can see [input]: on screen, shown, not faded out, and not covered at its centre. */
export function isVisible(input: Element, geometry: Geometry): boolean {
  const view = input.ownerDocument.defaultView
  if (view === null) return false
  const box = geometry.rect(input)
  if (box.width < 1 || box.height < 1) return false
  if (box.left + box.width <= 0 || box.top + box.height <= 0) return false
  const style = view.getComputedStyle(input)
  if (style.visibility === 'hidden' || style.visibility === 'collapse') return false
  let opacity = 1
  for (let at: Element | null = input; at !== null; at = parentOf(at)) {
    const own = view.getComputedStyle(at)
    if (own.display === 'none') return false
    opacity *= Number.parseFloat(own.opacity || '1')
  }
  if (opacity <= leastOpacity) return false
  // On top at its centre, when the centre is in view
  const x = box.left + box.width / 2
  const y = box.top + box.height / 2
  const { width, height } = geometry.viewport()
  if (x < 0 || y < 0 || x >= width || y >= height) return true
  const top = geometry.elementsAt(x, y)[0]
  return top === undefined || top === input || input.contains(top) || labelsOf(input).includes(top)
}

/** An element's parent, across a shadow root's boundary. */
export function parentOf(element: Element): Element | null {
  if (element.parentElement) return element.parentElement
  const root = element.getRootNode()
  return root instanceof ShadowRoot ? root.host : null
}

const labelsOf = (element: Element): Element[] =>
  element instanceof HTMLInputElement ? Array.from(element.labels ?? []) : []

/** The frame's text inputs as the rules read them, each named by [nameOf]. */
export function readFields(
  doc: Document,
  nameOf: (input: HTMLInputElement) => string,
  geometry: Geometry = pageGeometry(doc),
  visible: (input: Element, geometry: Geometry) => boolean = isVisible,
): FieldDescription[] {
  const focused = focusedElement(doc)
  return inputsOf(doc).map((input) => {
    const maxLength = input.maxLength
    const inputMode = input.getAttribute('inputmode')?.toLowerCase()
    const rules = input.getAttribute('passwordrules')
    return {
      id: nameOf(input),
      tag: 'input',
      type: input.type,
      autocomplete: (input.getAttribute('autocomplete') ?? '')
        .toLowerCase()
        .split(/\s+/)
        .filter(Boolean),
      ...(inputMode ? { inputMode } : {}),
      ...(maxLength > 0 ? { maxLength } : {}),
      words: wordsOf(input),
      ...(rules !== null ? { passwordRules: rules } : {}),
      visible: visible(input, geometry),
      focused: input === focused,
    }
  })
}

/** Names fields by the order the frame first showed them: f1, f2… Kept while the element lives. */
export function fieldNames(): (input: FieldElement) => string {
  const names = new WeakMap<FieldElement, string>()
  let next = 1
  return (input) => {
    let name = names.get(input)
    if (name === undefined) {
      name = `f${next++}`
      names.set(input, name)
    }
    return name
  }
}
