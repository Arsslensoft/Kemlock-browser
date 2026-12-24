import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import appEn from '../../locales/app/en.json'
import baseEn from '../../locales/en.json'
import shellEn from '../../locales/parts/shell.en.json'
import shellFr from '../../locales/parts/shell.fr.json'
import { themes } from '../shared/theme'

const src = join(import.meta.dirname, '..')
const parts = join(import.meta.dirname, '..', '..', 'locales', 'parts')
const fr = shellFr as Record<string, string>

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sources(path)
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\.|testing\./.test(entry.name) ? [path] : []
  })
}

const asked = new Set(
  [...sources(join(src, 'popup')), ...sources(join(src, 'shared')), ...sources(join(src, 'menu'))]
    .map((file) => readFileSync(file, 'utf8'))
    .flatMap((code) => [...code.matchAll(/['"`](shell_[A-Za-z0-9]+)['"`]/g)].map((m) => m[1]!)),
)
// Names built in code: shell_theme_<theme>
const dynamic = themes.map((theme) => `shell_theme_${theme}`)

const placeholders = (text: string): string[] => [
  ...new Set([...text.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!)),
]

function otherNames(): string[] {
  const others = readdirSync(parts)
    .filter((file) => file.endsWith('.en.json') && file !== 'shell.en.json')
    .flatMap((file) =>
      Object.keys(JSON.parse(readFileSync(join(parts, file), 'utf8')) as Record<string, string>),
    )
  return [...others, ...Object.keys(baseEn), ...Object.keys(appEn)].map((name) =>
    name.toLowerCase(),
  )
}

describe('the browser shell strings', () => {
  it('are the same names in English and French', () => {
    expect(Object.keys(fr).sort()).toEqual(Object.keys(shellEn).sort())
  })

  it('have a browser-legal name, `shell_` first, unique without regard to case or to other parts', () => {
    const names = Object.keys(shellEn)
    for (const name of names) expect(name).toMatch(/^shell_[A-Za-z0-9_]+$/)
    expect(new Set(names.map((name) => name.toLowerCase())).size).toBe(names.length)
    const others = otherNames()
    expect(names.filter((name) => others.includes(name.toLowerCase()))).toEqual([])
  })

  it('keep the same placeholders in both languages, and no plural or select', () => {
    for (const [name, text] of Object.entries(shellEn)) {
      expect(placeholders(fr[name]!), name).toEqual(placeholders(text))
      expect(text, name).not.toMatch(/\{\s*\w+\s*,/)
    }
  })

  it('include every name the code asks for, and every string is asked for', () => {
    const wanted = new Set([...asked, ...dynamic])
    expect([...wanted].filter((name) => !(name in shellEn))).toEqual([])
    expect(Object.keys(shellEn).filter((name) => !wanted.has(name))).toEqual([])
  })

  it('write French that is French, apart from what reads the same in both', () => {
    const same = Object.entries(shellEn)
      .filter(([name, text]) => fr[name] === text)
      .map(([name]) => name)
      .sort()
    expect(same).toEqual(['shell_passkeyNote'])
  })

  it('never promise a Premium: Klavidor is free', () => {
    for (const text of [...Object.values(shellEn), ...Object.values(fr)])
      expect(text).not.toMatch(/premium|upgrade|paywall|subscri/i)
  })
})
