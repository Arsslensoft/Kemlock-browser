// What a frame holds that Klavidor may fill: the fields found by the rules (decision 7), named, the
// elements behind each name, and the report the background gets. A fill later names a field by this
// registry, and only a field still in it, connected and visible, takes a value.

import type { FormPart } from '../shared/api'
import type { FieldReport } from '../shared/messages'
import { readFields, type Controls, type FieldElement, type Geometry } from './dom'
import {
  findCodeFields,
  findLoginFields,
  newByAutocompleteOnly,
  type FieldDescription,
} from './fields'
import { siteRulesOf } from './rules'
import { signInVisible } from './strict'

/** A field the frame reported: its elements (several for a code in boxes), in order. */
export interface Registered {
  id: string
  /** `manual`: a field the person right-clicked, which no rule found. */
  kind: FieldReport['kind'] | 'manual'
  elements: FieldElement[]
  /** A card or identity field: what it asks for, and the block it is in (src/content/scan-forms.ts). */
  part?: FormPart
  group?: string
  /** The format the field shows (`len:5;year:2`), which only shapes the text put in it. */
  format?: string
}

export type Registry = Map<string, Registered>

/** A field as reported: a new password also says the site's rules for it (decision 11). */
export type Reported = FieldReport & { rules?: string }

export interface Scan {
  reports: Reported[]
  registry: Registry
  /** The new-password fields' elements, in page order, for the site's rules. */
  newPasswords: HTMLInputElement[]
}

/** Whether the person can type in [input]: neither disabled (itself or by a fieldset) nor read-only. */
export const editable = (input: HTMLInputElement) =>
  !input.disabled && !input.readOnly && !input.matches(':disabled')

/**
 * Reads the frame. [nameOf] gives each input its stable name; the elements are remembered as the
 * names are asked for.
 */
export function scanFrame(
  doc: Document,
  nameOf: (input: HTMLInputElement) => string,
  geometry?: Geometry,
  controls?: Controls,
): Scan {
  const elements = new Map<string, HTMLInputElement>()
  const describe = (input: HTMLInputElement) => {
    const id = nameOf(input)
    elements.set(id, input)
    return id
  }
  const descriptions: FieldDescription[] = readFields(
    doc,
    describe,
    geometry,
    signInVisible,
    controls,
  )
  const codes = findCodeFields(descriptions)
  const login = findLoginFields(descriptions)
  const registry: Registry = new Map()
  const reports: Reported[] = []
  const rules = siteRulesOf(
    login.newPasswords
      .map((id) => elements.get(id))
      .filter((element): element is HTMLInputElement => element !== undefined),
  )

  // The forms the sign-in fields are in, named in page order (a form's field is told by its `form` property: the element it is
  // in, or the one its `form` attribute names), so the background knows which fields go together
  const forms = new Map<HTMLFormElement, string>()
  const formOf = (input: HTMLInputElement) => {
    if (input.form === null) return undefined
    let name = forms.get(input.form)
    if (name === undefined) {
      name = `g${forms.size + 1}`
      forms.set(input.form, name)
    }
    return name
  }

  // The one new password of a form that has no other password field and says it is new by its autocomplete alone: a sign-in that
  // mislabels its password. A saved login picked in the form fills it (the generator is still offered on it)
  const lone =
    login.password === null && login.newPasswords.length === 1 ? login.newPasswords[0] : null
  const mislabelled = (id: string): boolean => {
    if (id !== lone) return false
    const field = descriptions.find((description) => description.id === id)
    const input = elements.get(id)
    if (field === undefined || input === undefined || !newByAutocompleteOnly(field)) return false
    const passwords = descriptions.filter(
      (description) =>
        description.type === 'password' && elements.get(description.id)?.form === input.form,
    )
    return passwords.length === 1
  }

  const add = (id: string, kind: FieldReport['kind'], boxes?: string[]) => {
    const own = (boxes ?? [id]).map((name) => elements.get(name))
    if (own.some((element) => element === undefined)) return
    const inputs = own as HTMLInputElement[]
    // A locked field is never the target of a fill: it is no field of the frame as far as the background knows
    if (!inputs.every(editable)) return
    registry.set(id, { id, kind, elements: inputs })
    const report: Reported = boxes === undefined ? { id, kind } : { id, kind, boxes: boxes.length }
    if (kind === 'newPassword' && rules !== undefined) report.rules = rules
    if (kind === 'newPassword' && mislabelled(id)) report.signIn = true
    const form = kind === 'code' ? undefined : formOf(inputs[0])
    if (form !== undefined) report.form = form
    reports.push(report)
  }

  const isBoxes = codes.length > 0 && codes[0].character !== null
  const codeIds = new Set(codes.map((field) => field.id))
  // Page order, as the descriptions have it
  const wanted = new Map<string, FieldReport['kind']>()
  if (login.username !== null) wanted.set(login.username, 'username')
  if (login.password !== null) wanted.set(login.password, 'password')
  for (const id of login.newPasswords) wanted.set(id, 'newPassword')
  for (const description of descriptions) {
    if (codeIds.has(description.id)) {
      if (isBoxes) {
        if (description.id === codes[0].id)
          add(
            description.id,
            'code',
            codes.map((field) => field.id),
          )
      } else add(description.id, 'code')
      continue
    }
    const kind = wanted.get(description.id)
    if (kind !== undefined) add(description.id, kind)
  }
  return {
    reports,
    registry,
    newPasswords: login.newPasswords
      .map((id) => elements.get(id))
      .filter((element): element is HTMLInputElement => element !== undefined),
  }
}

/** A string that changes when the report does, so an unchanged frame says nothing again. */
export const signatureOfReports = (reports: Reported[]) =>
  reports
    .map(
      (r) =>
        `${r.id}:${r.kind}:${r.boxes ?? ''}:${r.rules ?? ''}:${r.part ?? ''}:${r.group ?? ''}:${r.form ?? ''}:${r.focus === true ? 'f' : ''}:${r.signIn === true ? 's' : ''}`,
    )
    .join('|')
