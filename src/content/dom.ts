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

/** The elements of [root] that [pick] takes, in page order, inside open shadow roots too. */
function collect<T extends Element>(
  root: Document | ShadowRoot,
  pick: (element: Element) => element is T,
): T[] {
  const out: T[] = []
  const doc = root instanceof Document ? root : root.ownerDocument
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const element = node as Element
    if (pick(element)) out.push(element)
    if (element.shadowRoot) out.push(...collect(element.shadowRoot, pick))
  }
  return out
}

export interface Controls {
  /** Every input that takes text, select and text area, in page order, inside open shadow roots too. */
  fields: FieldElement[]
  /** Whether the frame has an open shadow root: what comes and goes in one shows no mutation of the document's. */
  shadowed: boolean
}

/** One walk of the page for all a scan reads: a long page is walked once, not once for each kind of field. */
export function controlsIn(doc: Document): Controls {
  let shadowed = false
  const fields = collect(doc, (element): element is FieldElement => {
    if (element.shadowRoot !== null) shadowed = true
    const tag = element.localName
    if (tag === 'input') return !notText.has((element as HTMLInputElement).type)
    return tag === 'select' || tag === 'textarea'
  })
  return { fields, shadowed }
}

const holder = 'input, select, textarea'

/** Whether [root], or something in it, is a field or may hold one out of sight: a shadow root, or an element of the page's own. */
function mayHold(root: Element): boolean {
  if (root.matches(holder)) return true
  return [root, ...Array.from(root.querySelectorAll('*'))].some(
    (element) =>
      element.matches(holder) || element.shadowRoot !== null || element.localName.includes('-'),
  )
}

/** Whether [inner] is in [outer], through shadow roots. */
function holds(outer: Element, inner: Element): boolean {
  for (let at: Element | null = inner; at !== null; at = parentOf(at))
    if (at === outer) return true
  return false
}

/**
 * Whether a mutation can change what the frame's fields are, so that it is read again at once. A page that animates or writes
 * text far from any field is not: what only CSS then shows (a sibling's class) is found by the timed scan. [known] are the fields
 * found so far.
 */
export function mayChangeFields(
  records: readonly MutationRecord[],
  known: readonly Element[],
): boolean {
  const looked = new Set<Node>()
  return records.some((record) => {
    const target = record.target
    if (!(target instanceof Element)) return true
    if (record.type === 'childList') {
      // Words of a form, a label or a button say what its fields are for
      if (target.closest('form, label, button') !== null) return true
      return [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)].some(
        (node) => node instanceof Element && mayHold(node),
      )
    }
    // Only style and class are what an animation writes, over and over
    if (record.attributeName !== 'style' && record.attributeName !== 'class') return true
    if (looked.has(target)) return false
    looked.add(target)
    return (
      target.matches(holder) ||
      target.shadowRoot !== null ||
      target.localName.includes('-') ||
      target.querySelector(holder) !== null ||
      known.some((field) => holds(target, field))
    )
  })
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
 * What [input] says of itself: its name and id, its placeholder, and what its labels and screen readers say. Every rule reads
 * these.
 */
function wordsOf(input: HTMLInputElement): string[] {
  return [
    input.getAttribute('name'),
    input.getAttribute('id'),
    input.getAttribute('placeholder'),
    input.getAttribute('aria-label'),
    ...Array.from(input.labels ?? [], (label) => text(label.textContent)),
    ...referenced(input, 'aria-labelledby'),
  ].filter((word): word is string => word !== null && word.trim() !== '')
}

/** The most characters of a title or a description that are read: the start of a long help text says what the field is for. */
const longestHint = 80

/**
 * What [input]'s title and the text that describes it say. Only the sign-in's first step reads these, to know the field is who
 * the person is: a help text says too much else ("enter your current password to confirm", "forgot your username?") for the
 * other rules.
 */
function hintsOf(input: HTMLInputElement): string[] {
  return [input.getAttribute('title'), ...referenced(input, 'aria-describedby')]
    .map((hint) => text(hint).slice(0, longestHint))
    .filter((hint) => hint !== '')
}

/** Whether the person can type in [control]: neither disabled (itself or by a fieldset) nor read-only. */
function typable(control: HTMLInputElement | HTMLTextAreaElement): boolean {
  return !control.disabled && !control.readOnly && !control.matches(':disabled')
}

/** The most characters of a form's own words or its button's that are read. */
const longestFormWord = 100

/**
 * What [form] says of itself: its id, name, class and action, and what its buttons that send it say. Only the sign-in's first
 * step reads these, to leave out a newsletter's, a comment's or a contact form's field.
 */
function formWordsOf(form: HTMLFormElement): string[] {
  const buttons = Array.from(
    form.querySelectorAll<HTMLElement>(
      'button:not([type=button]):not([type=reset]), input[type=submit]',
    ),
  )
    .slice(0, 4)
    .flatMap((button) => [
      button.localName === 'input' ? button.getAttribute('value') : button.textContent,
      button.getAttribute('aria-label'),
    ])
  return [
    form.getAttribute('id'),
    form.getAttribute('name'),
    form.getAttribute('class'),
    form.getAttribute('action'),
    ...buttons,
  ]
    .map((word) => text(word).slice(0, longestFormWord))
    .filter((word) => word !== '')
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
  controls: Controls = controlsIn(doc),
): FieldDescription[] {
  const focused = focusedElement(doc)
  const inputs = controls.fields.filter(
    (element): element is HTMLInputElement => element.localName === 'input',
  )
  // The fields a person types words in, to tell a form with one of them (a sign-in's first step) from one with several (a
  // contact form, a comment's, a sign-up's)
  const typed: (HTMLInputElement | HTMLTextAreaElement)[] = [
    ...inputs.filter((input) => ['text', 'email', 'tel'].includes(input.type)),
    ...controls.fields.filter(
      (element): element is HTMLTextAreaElement => element.localName === 'textarea',
    ),
  ]
  const seen = new Map<Element, boolean>()
  const shown = (element: Element) => {
    let answer = seen.get(element)
    if (answer === undefined) {
      answer = visible(element, geometry)
      seen.set(element, answer)
    }
    return answer
  }
  const formWords = new Map<HTMLFormElement, string[]>()
  const isTyped = new Set<Element>(typed)
  const counts = (element: HTMLInputElement | HTMLTextAreaElement) =>
    typable(element) && shown(element)
  // How many fields of each form (null: of none) a person can type words in and sees, counted once for all of them: comparing
  // each field with every other stalls a page of a few thousand hidden or read-only ones
  let usable: Map<HTMLFormElement | null, number> | undefined
  const usableIn = (form: HTMLFormElement | null) => {
    if (usable === undefined) {
      usable = new Map()
      for (const other of typed)
        if (counts(other)) usable.set(other.form, (usable.get(other.form) ?? 0) + 1)
    }
    return usable.get(form) ?? 0
  }
  return inputs.map((input) => {
    const maxLength = input.maxLength
    const inputMode = input.getAttribute('inputmode')?.toLowerCase()
    const rules = input.getAttribute('passwordrules')
    const hints = hintsOf(input)
    const form = input.form
    let words = form === null ? undefined : formWords.get(form)
    if (form !== null && words === undefined) formWords.set(form, (words = formWordsOf(form)))
    const crowded = isTyped.has(input) && usableIn(form) > (counts(input) ? 1 : 0)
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
      ...(hints.length > 0 ? { hints } : {}),
      ...(words !== undefined && words.length > 0 ? { formWords: words } : {}),
      ...(crowded ? { crowded } : {}),
      ...(rules !== null ? { passwordRules: rules } : {}),
      visible: shown(input),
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
