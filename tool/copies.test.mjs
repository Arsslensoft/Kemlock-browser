import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { appMobile, hasApp } from './app.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))

// What the extension keeps a copy of so it builds and tests without the
// app's checkout, by the app's path for it.
const copies = [
  { ours: 'fonts', app: join('assets', 'fonts') },
  { ours: join('test', 'fixtures', 'autofill'), app: join('test', 'fixtures', 'autofill') },
  // The website rules' cases, which the core's Dart tests run through the matcher (add-browser-extension task 7.6)
  { ours: join('test', 'fixtures', 'websites'), app: join('test', 'fixtures', 'websites') },
  // The files the core reads: the Public Suffix List, EFF's word list and the 2FA directory. core/data/reports holds core's own
  // data (copied from the pinned Klavidor-core's data/reports, not from the app), so only the files at the top are compared
  { ours: join('core', 'data'), app: join('assets', 'data') },
  // The marks the pages show (src/shared/brand/brand.tsx beside them is the extension's own)
  { ours: join('src', 'shared', 'brand'), app: join('assets', 'brand'), only: '.svg' },
]

describe.skipIf(!hasApp)("the copies of the app's files", () => {
  for (const { ours, app, only } of copies) {
    it(`${ours} holds the app's mobile/${app.replace(/\\/g, '/')}, byte for byte`, async () => {
      const entries = await readdir(join(root, ours), { withFileTypes: true })
      for (const file of entries
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name)
        .filter((name) => !only || name.endsWith(only))) {
        // An SVG is text, which a checkout may give either line ending: compare it with LF
        const read = async (path) => {
          const bytes = await readFile(path)
          if (!file.endsWith('.svg')) return bytes
          return Buffer.from(bytes.toString('utf8').replace(/\r\n/g, '\n'))
        }
        const mine = await read(join(root, ours, file))
        const theirs = await read(join(appMobile, app, file))
        expect(mine.equals(theirs), `${ours}/${file}: copy it again from the app`).toBe(true)
      }
    })
  }
})
