import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import baseEn from '../../locales/en.json'
import appEn from '../../locales/app/en.json'
import usernameEn from '../../locales/parts/username.en.json'
import usernameFr from '../../locales/parts/username.fr.json'
import { usernameErrorKey, usernameProblems } from './username-api'

const src = fileURLToPath(new URL('..', import.meta.url))

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.|testing\./.test(entry.name) ? [path] : []
  })
}

const placeholders = (text: string): string[] =>
  [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).sort()

const en = usernameEn as Record<string, string>
const fr = usernameFr as Record<string, string>

describe('the username generator’s strings', () => {
  it('are the same names in English and French, with the same placeholders', () => {
    expect(Object.keys(fr).sort()).toEqual(Object.keys(en).sort())
    for (const [name, text] of Object.entries(en))
      expect(placeholders(fr[name]!), name).toEqual(placeholders(text))
  })

  it('are all named username_, once, case aside, and not named elsewhere', () => {
    const names = Object.keys(en)
    expect(names.filter((name) => !name.startsWith('username_'))).toEqual([])
    const lower = names.map((name) => name.toLowerCase())
    expect(new Set(lower).size).toBe(lower.length)
    const others = [...Object.keys(baseEn), ...Object.keys(appEn)].map((name) => name.toLowerCase())
    expect(lower.filter((name) => others.includes(name))).toEqual([])
  })

  it('word every failure the generator can give', () => {
    for (const code of usernameProblems) {
      expect(en[usernameErrorKey(code)], code).toBeTruthy()
      expect(fr[usernameErrorKey(code)], code).toBeTruthy()
    }
  })

  it('are all asked for somewhere, and every one asked for is there', () => {
    const files = [
      ...sources(join(src, 'popup')),
      ...sources(join(src, 'menu')),
      ...sources(join(src, 'shared')),
    ]
    const codes = new Set<string>(usernameProblems)
    const used = new Set(
      files
        .flatMap((file) =>
          [...readFileSync(file, 'utf8').matchAll(/['"`](username_[A-Za-z]+)['"`]/g)].map(
            (m) => m[1]!,
          ),
        )
        // `username_noWords` and the like are failure codes, worded under username_error_
        .filter((name) => !codes.has(name)),
    )
    // Built in code: username_error_<code>, and the kinds' names in a table
    const wanted = new Set([...used, ...usernameProblems.map(usernameErrorKey)])
    expect([...used].filter((name) => !(name in en))).toEqual([])
    expect(Object.keys(en).filter((name) => !wanted.has(name))).toEqual([])
  })

  it('are French that is not English again', () => {
    const same = Object.keys(en).filter((name) => fr[name] === en[name])
    expect(same).toEqual([])
  })
})
