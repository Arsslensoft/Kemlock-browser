// Custom fields filled on a page: a login's own fields ("Customer number", "Memorable word") go into the page fields they name. A page
// field is one of them when its `name`, `id`, label, `aria-label` or `autocomplete` is the custom field's name, with case, spaces and
// punctuation ignored ("customer_number", "Customer Number" and "customerNumber" are one name). Only a plain, visible, editable field
// that Klavidor did not already take as a sign-in, code, card or identity field is filled, and a name that more than one such field
// has, or that more than one custom field has, is left alone: nothing guesses between two. The text fields and the hidden ones fill;
// a yes-or-no field has no page field to say yes to.
import { pageGeometry, type FieldElement, type Geometry } from './dom'
import { fillFormEntry } from './form-fill'
import { strictlyVisible, type Box } from './strict'

/** A custom field to put on the page: its name and its value, which is never more than text. */
export interface CustomEntry {
  name: string
  value: string
}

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

/** A name as it is compared: letters and digits only, in lower case, without accents. */
export function foldName(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

/** Every text field, text area and select of [root], in page order, inside open shadow roots too. */
function controlsOf(root: Document | ShadowRoot): FieldElement[] {
  const out: FieldElement[] = []
  for (const element of Array.from(root.querySelectorAll('*'))) {
    if (element instanceof HTMLInputElement) {
      if (!notText.has(element.type)) out.push(element)
    } else if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
      out.push(element)
    }
    if (element.shadowRoot) out.push(...controlsOf(element.shadowRoot))
  }
  return out
}

/** What a field calls itself, folded: name, id, labels, `aria-label` and the `autocomplete` words. */
export function namesOf(element: FieldElement): Set<string> {
  const words = [
    element.getAttribute('name'),
    element.getAttribute('id'),
    element.getAttribute('aria-label'),
    ...Array.from(element.labels ?? [], (label) => label.textContent),
    ...(element.getAttribute('autocomplete') ?? '').split(/\s+/),
  ]
  const folded = new Set<string>()
  for (const word of words) {
    const name = word === null || word === undefined ? '' : foldName(word)
    if (name !== '') folded.add(name)
  }
  return folded
}

const canTake = (element: FieldElement): boolean =>
  !element.disabled && (element instanceof HTMLSelectElement || !element.readOnly)

/**
 * The page field each entry names: by the entry's index. [taken] are the elements Klavidor already reports for another purpose.
 * An entry whose name is empty or shared with another entry, or that no field or several fields have, has none.
 */
export function targetsOf(
  doc: Document,
  entries: readonly CustomEntry[],
  taken: ReadonlySet<Element>,
  geometry: Geometry = pageGeometry(doc),
): Map<number, FieldElement> {
  const folded = entries.map((entry) => foldName(entry.name))
  const count = new Map<string, number>()
  for (const name of folded) count.set(name, (count.get(name) ?? 0) + 1)
  const eligible = controlsOf(doc).filter(
    (element) => !taken.has(element) && canTake(element) && strictlyVisible(element, geometry),
  )
  const names = eligible.map((element) => ({ element, names: namesOf(element) }))
  const found = new Map<number, FieldElement>()
  folded.forEach((name, index) => {
    if (name === '' || count.get(name) !== 1) return
    const matches = names.filter((candidate) => candidate.names.has(name))
    if (matches.length === 1) found.set(index, matches[0]!.element)
  })
  // One field for one entry: two entries that name the same field are both left out
  const users = new Map<FieldElement, number>()
  for (const element of found.values()) users.set(element, (users.get(element) ?? 0) + 1)
  for (const [index, element] of [...found]) if ((users.get(element) ?? 0) > 1) found.delete(index)
  return found
}

/** Fills what the entries name; how many fields were filled. */
export function fillCustom(
  doc: Document,
  entries: readonly CustomEntry[],
  taken: ReadonlySet<Element>,
  geometry?: Geometry,
  near?: Box,
): number {
  const place = geometry ?? pageGeometry(doc)
  let filled = 0
  for (const [index, element] of targetsOf(doc, entries, taken, place)) {
    const entry = entries[index]!
    if (
      fillFormEntry(
        { id: `custom${index}`, kind: 'manual', elements: [element] },
        entry.value,
        [],
        place,
        near,
      )
    )
      filled++
  }
  return filled
}
