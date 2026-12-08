import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import appEn from '../../locales/app/en.json'
import baseEn from '../../locales/en.json'
import fillEn from '../../locales/parts/fill.en.json'
import fillFr from '../../locales/parts/fill.fr.json'

const src = fileURLToPath(new URL('..', import.meta.url))
const root = join(src, '..')

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.|testing\./.test(entry.name) ? [path] : []
  })
}

const code = sources(src)
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n')
const manifest = readFileSync(join(root, 'manifests', 'base.json'), 'utf8')

const used = new Set([
  ...[...code.matchAll(/['"`]((?:fill_|cmd|bgImage_|bgCommand_)[A-Za-z0-9_]*|bgMenuAddCode)['"`]/g)]
    .map((m) => m[1]!)
    // The names built in code: a prefix and what it is for
    .filter((name) => !name.endsWith('_')),
  // The name and the description are the base strings', not these
  ...[...manifest.matchAll(/__MSG_([A-Za-z0-9_]+)__/g)]
    .map((m) => m[1]!)
    .filter((name) => !/^ext[A-Z]/.test(name)),
])

const dynamic = [
  ...['save', 'button', 'passkeys'].map((kind) => `fill_kind_${kind}`),
  ...['insecure', 'frame', 'site', 'lookAlike'].flatMap((reason) => [
    `fill_confirm_${reason}`,
    `fill_confirm_${reason}_title`,
  ]),
  ...['unreadable', 'noQr', 'notOtp', 'screen'].map((problem) => `bgImage_${problem}`),
  // A count's two forms (tCount)
  'fill_excluded_older_one',
  'fill_excluded_older_other',
]

const placeholders = (text: string): string[] =>
  [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort()

describe('the strings of the autofill gaps', () => {
  it('has every string the extension asks for, in English and in French', () => {
    const wanted = [...used, ...dynamic].filter((name) => name !== 'fill_excluded_older')
    const missing = wanted.filter((name) => !(name in fillEn) || !(name in fillFr))
    expect(missing).toEqual([])
  })

  it('has no string the extension never asks for', () => {
    const wanted = new Set([...used, ...dynamic])
    expect(Object.keys(fillEn).filter((name) => !wanted.has(name))).toEqual([])
  })

  it('has the same strings in both languages, with the same placeholders', () => {
    expect(Object.keys(fillFr).sort()).toEqual(Object.keys(fillEn).sort())
    for (const [name, text] of Object.entries(fillEn))
      expect(placeholders((fillFr as Record<string, string>)[name]!), name).toEqual(
        placeholders(text),
      )
  })

  it('has no name the build would see twice, case aside', () => {
    const others = [...Object.keys(baseEn), ...Object.keys(appEn)].map((name) => name.toLowerCase())
    const parts = readdirSync(join(root, 'locales', 'parts'))
      .filter((file) => file.endsWith('.en.json') && file !== 'fill.en.json')
      .flatMap((file) =>
        Object.keys(
          JSON.parse(readFileSync(join(root, 'locales', 'parts', file), 'utf8')) as object,
        ),
      )
      .map((name) => name.toLowerCase())
    const names = Object.keys(fillEn).map((name) => name.toLowerCase())
    expect(new Set(names).size).toBe(names.length)
    expect(names.filter((name) => [...others, ...parts].includes(name))).toEqual([])
  })

  it('writes French that is French, not English again', () => {
    const same = Object.entries(fillEn)
      .filter(([name, text]) => (fillFr as Record<string, string>)[name] === text)
      .map(([name]) => name)
    expect(same).toEqual([])
  })

  it('keeps a message under what the browser takes for a name', () => {
    for (const name of Object.keys(fillEn)) expect(name).toMatch(/^[A-Za-z0-9_]+$/)
  })

  it('names an MFA code as one, in both languages', () => {
    for (const [name, text] of [...Object.entries(fillEn), ...Object.entries(fillFr)])
      expect(
        text.replace(/(MFA codes?|codes? MFA|QR code|code QR|codes? PIN)/g, ''),
        name,
      ).not.toMatch(/\bcodes?\b/i)
  })
})
