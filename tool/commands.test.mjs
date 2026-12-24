// The keyboard shortcuts (`commands`) of each browser's manifest as the build makes it: what each one is called, that the browser's
// own limits and clashes are kept to, and that the background answers each of them.
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { applyRemovals, mergeManifest, targets } from './build.mjs'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const readText = (path) => readFile(join(root, path), 'utf8')
const readJson = async (path) => JSON.parse(await readText(path))

const manifestOf = async (browser) =>
  applyRemovals(
    mergeManifest(
      await readJson('manifests/base.json'),
      await readJson(`manifests/${browser}.json`),
    ),
  )

const names = ['_execute_action', 'fill-login', 'fill-code', 'generate-password', 'lock-vault']
const browsers = Object.keys(targets)
const platforms = ['default', 'mac']
// What a browser takes as a shortcut: modifiers, then one key
const shape =
  /^(?:(?:Ctrl|Alt|Shift|Command|MacCtrl)\+)+(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|Comma|Period|Home|End|PageUp|PageDown|Space|Insert|Delete|Up|Down|Left|Right)$/

describe.each(browsers)('the %s manifest’s shortcuts', (browser) => {
  it('has the five commands, each with a description the locales have in both languages', async () => {
    const { commands } = await manifestOf(browser)
    expect(Object.keys(commands).sort()).toEqual([...names].sort())
    const en = await readJson('locales/parts/fill.en.json')
    const fr = await readJson('locales/parts/fill.fr.json')
    for (const name of names) {
      const match = /^__MSG_([A-Za-z0-9_]+)__$/.exec(commands[name].description ?? '')
      expect(match, name).not.toBeNull()
      expect(en[match[1]], `${name} in English`).toBeTruthy()
      expect(fr[match[1]], `${name} in French`).toBeTruthy()
    }
  })

  it('spells every key as the browser reads one, with a modifier', async () => {
    const { commands } = await manifestOf(browser)
    for (const [name, command] of Object.entries(commands))
      for (const key of Object.values(command.suggested_key ?? {})) {
        expect(key, name).toMatch(shape)
        expect(key, name).toMatch(/Ctrl|Alt|Command|MacCtrl/)
      }
  })

  it('gives no two commands the same key on one platform', async () => {
    const { commands } = await manifestOf(browser)
    for (const platform of platforms) {
      const keys = Object.entries(commands)
        .map(([, command]) => command.suggested_key?.[platform] ?? command.suggested_key?.default)
        .filter((key) => key !== undefined)
      expect(new Set(keys).size, platform).toBe(keys.length)
    }
  })

  it('opens Klavidor with the browser’s own command', async () => {
    const manifest = await manifestOf(browser)
    expect(manifest.action).toBeDefined()
    expect(manifest.commands._execute_action.suggested_key).toBeDefined()
  })

  it('asks for no permission to have commands', async () => {
    const manifest = await manifestOf(browser)
    expect(manifest.permissions).not.toContain('commands')
  })
})

describe('Chrome and Edge', () => {
  it('suggest at most four keys, and leave lock without one', async () => {
    const { commands } = await manifestOf('chrome')
    const keyed = Object.keys(commands).filter((name) => commands[name].suggested_key !== undefined)
    expect(keyed.length).toBeLessThanOrEqual(4)
    expect(commands['lock-vault'].suggested_key).toBeUndefined()
  })

  it('use Command for Ctrl on a Mac, and no key Chrome keeps for itself', async () => {
    const { commands } = await manifestOf('chrome')
    for (const command of Object.values(commands)) {
      if (command.suggested_key === undefined) continue
      expect(command.suggested_key.mac).toBe(
        command.suggested_key.default.replace('Ctrl', 'Command'),
      )
    }
    // Chrome's own: new window and incognito (N), new tab (T), close (W), reopen (T), clear data (Delete)
    const reserved = [
      'Ctrl+Shift+N',
      'Ctrl+Shift+T',
      'Ctrl+Shift+W',
      'Ctrl+Shift+Delete',
      'Ctrl+Shift+B',
    ]
    for (const command of Object.values(commands))
      expect(reserved).not.toContain(command.suggested_key?.default)
  })
})

describe('Firefox', () => {
  it('opens Klavidor with Alt+Shift+K, since Ctrl+Shift+K is the web console', async () => {
    const { commands } = await manifestOf('firefox')
    expect(commands._execute_action.suggested_key).toEqual({
      default: 'Alt+Shift+K',
      mac: 'Alt+Shift+K',
    })
  })

  it('keeps no shortcut that Firefox itself has', async () => {
    const { commands } = await manifestOf('firefox')
    // Ctrl+Shift+L is nothing in Firefox, but Ctrl+Shift+K (console), Ctrl+Shift+I (tools) and Ctrl+Shift+E are
    const taken = ['Ctrl+Shift+K', 'Ctrl+Shift+I', 'Ctrl+Shift+E', 'Ctrl+Shift+J', 'Ctrl+Shift+C']
    for (const command of Object.values(commands))
      expect(taken).not.toContain(command.suggested_key?.default)
  })
})

describe('Safari', () => {
  it('uses Control, not Command, on a Mac, so a page’s and the browser’s own are left alone', async () => {
    const { commands } = await manifestOf('safari')
    for (const name of ['_execute_action', 'fill-login', 'fill-code', 'generate-password']) {
      const { suggested_key: key } = commands[name]
      expect(key.mac).toBe(key.default.replace('Ctrl', 'MacCtrl'))
      expect(key.mac).not.toContain('Command')
    }
  })
})

describe('the background', () => {
  it('answers every command but the browser’s own', async () => {
    const source = await readText('src/background/commands.ts')
    for (const name of names.filter((each) => each !== '_execute_action'))
      expect(source, name).toContain(`'${name}'`)
    expect(source).not.toMatch(/['"]_execute_action['"]\s*:/)
  })
})
