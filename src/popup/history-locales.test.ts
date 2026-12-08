import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import appEn from '../../locales/app/en.json'
import baseEn from '../../locales/en.json'
import historyEn from '../../locales/parts/history.en.json'
import historyFr from '../../locales/parts/history.fr.json'
import itemsEn from '../../locales/parts/items.en.json'
import popupEn from '../../locales/parts/popup.en.json'

const src = fileURLToPath(new URL('..', import.meta.url))

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.|testing\./.test(entry.name) ? [path] : []
  })
}

const used = new Set(
  sources(src).flatMap((file) =>
    [...readFileSync(file, 'utf8').matchAll(/['"`](itemhist_[A-Za-z0-9_]*)['"`]/g)]
      .map((m) => m[1]!)
      .filter((name) => !name.endsWith('_')),
  ),
)

const placeholders = (text: string): string[] =>
  [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort()

describe('the strings of the item history', () => {
  it('has every string the extension asks for, in English and in French', () => {
    const missing = [...used].filter((name) => !(name in historyEn) || !(name in historyFr))
    expect(missing).toEqual([])
  })

  it('has no string the extension never asks for', () => {
    expect(Object.keys(historyEn).filter((name) => !used.has(name))).toEqual([])
  })

  it('has the same strings in both languages, with the same placeholders', () => {
    expect(Object.keys(historyFr).sort()).toEqual(Object.keys(historyEn).sort())
    for (const [name, text] of Object.entries(historyEn))
      expect(placeholders((historyFr as Record<string, string>)[name]!), name).toEqual(
        placeholders(text),
      )
  })

  it('has no name the build would see twice, case aside', () => {
    const others = [
      ...Object.keys(baseEn),
      ...Object.keys(appEn),
      ...Object.keys(popupEn),
      ...Object.keys(itemsEn),
    ].map((name) => name.toLowerCase())
    const names = Object.keys(historyEn).map((name) => name.toLowerCase())
    expect(new Set(names).size).toBe(names.length)
    expect(names.filter((name) => others.includes(name))).toEqual([])
  })
})
