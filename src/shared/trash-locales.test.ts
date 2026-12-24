import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import appEn from '../../locales/app/en.json'
import baseEn from '../../locales/en.json'
import popupEn from '../../locales/parts/popup.en.json'
import trashEn from '../../locales/parts/trash.en.json'
import trashFr from '../../locales/parts/trash.fr.json'
import { trashKinds } from './trash-api'

const src = join(import.meta.dirname, '..')
const fr = trashFr as Record<string, string>

/** The code that asks for Trash strings: the Trash page and its way in from Home. */
const code = readFileSync(join(src, 'popup/trash.tsx'), 'utf8')
const asked = new Set([...code.matchAll(/'(trash_[A-Za-z0-9_]+)'/g)].map((match) => match[1]!))
// Names the page builds: trash_kind_<kind>, and trash_daysLeft_<one|other> (by tCount)
const dynamic = [
  ...trashKinds.map((kind) => `trash_kind_${kind}`),
  'trash_daysLeft_one',
  'trash_daysLeft_other',
]
// tCount asks for `trash_daysLeft`, which is not a string of its own
const plural = new Set(['trash_daysLeft'])

const placeholders = (text: string): string[] => [
  ...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!)),
]

describe('the Trash strings', () => {
  it('are the same names in English and French, in order', () => {
    expect(Object.keys(fr)).toEqual(Object.keys(trashEn))
    expect(Object.keys(trashEn)).toEqual([...Object.keys(trashEn)].sort())
  })

  it('have a browser-legal name, `trash_` first, unique without regard to case or to other parts', () => {
    const names = Object.keys(trashEn)
    for (const name of names) expect(name).toMatch(/^trash_[A-Za-z0-9_]+$/)
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(names.length)
    const others = [...Object.keys(baseEn), ...Object.keys(appEn), ...Object.keys(popupEn)].map(
      (name) => name.toLowerCase(),
    )
    expect(names.filter((name) => others.includes(name.toLowerCase()))).toEqual([])
  })

  it('keep the same placeholders in both languages, and no ICU plural or select', () => {
    for (const [name, text] of Object.entries(trashEn)) {
      expect(placeholders(fr[name]!), name).toEqual(placeholders(text))
      expect(text, name).not.toMatch(/\{\s*\w+\s*,/)
      expect(fr[name], name).not.toMatch(/\{\s*\w+\s*,/)
    }
  })

  it('give both forms of the days left, each with the count', () => {
    for (const strings of [trashEn, fr] as Record<string, string>[])
      for (const form of ['one', 'other'])
        expect(strings[`trash_daysLeft_${form}`]).toContain('{count}')
  })

  it('include every name the code asks for, and every string is asked for', () => {
    const wanted = new Set([...asked, ...dynamic].filter((name) => !plural.has(name)))
    expect([...wanted].filter((name) => !(name in trashEn))).toEqual([])
    expect(Object.keys(trashEn).filter((name) => !wanted.has(name))).toEqual([])
  })

  it('write French that is French, apart from what reads the same in both', () => {
    const same = Object.entries(trashEn)
      .filter(([name, text]) => fr[name] === text)
      .map(([name]) => name)
      .sort()
    expect(same).toEqual(['trash_kind_code', 'trash_kind_note'])
  })

  it('use plain spaces in French, as the rest of the extension does', () => {
    for (const [name, text] of Object.entries(fr)) expect(text, name).not.toMatch(/[\u00a0\u202f]/)
  })

  it('never promise a Premium: Klavidor is free', () => {
    for (const text of [...Object.values(trashEn), ...Object.values(fr)])
      expect(text).not.toMatch(/premium|upgrade|paywall|subscri/i)
  })
})
