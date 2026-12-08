// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { applyTheme, isTheme, readTheme, saveTheme, startTheme, themeKey } from './theme'

type Listener = (changes: Record<string, { newValue?: unknown }>, area: string) => void

let stored: Record<string, unknown>
let listeners: Listener[]

beforeEach(() => {
  stored = {}
  listeners = []
  Object.assign(globalThis, {
    chrome: {
      storage: {
        local: {
          get: async (key: string) => (key in stored ? { [key]: stored[key] } : {}),
          set: async (items: Record<string, unknown>) => {
            Object.assign(stored, items)
          },
        },
        onChanged: { addListener: (listener: Listener) => listeners.push(listener) },
      },
    },
  })
  delete document.documentElement.dataset.theme
})
afterEach(() => {
  delete (globalThis as { chrome?: unknown }).chrome
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('the theme', () => {
  it('knows the three and nothing else', () => {
    expect(['system', 'light', 'dark'].every(isTheme)).toBe(true)
    expect(isTheme('sepia')).toBe(false)
    expect(isTheme(undefined)).toBe(false)
  })

  it('is no attribute for the system’s, so the tokens’ own rules apply, and an attribute for light and dark', () => {
    applyTheme('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    applyTheme('light')
    expect(document.documentElement.dataset.theme).toBe('light')
    applyTheme('system')
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  })

  it('is the system’s when none is kept, or the kept one is not a theme, or storage fails', async () => {
    expect(await readTheme()).toBe('system')
    stored[themeKey] = 'neon'
    expect(await readTheme()).toBe('system')
    ;(globalThis as { chrome: { storage: { local: { get: unknown } } } }).chrome.storage.local.get =
      async () => {
        throw new Error('no storage')
      }
    expect(await readTheme()).toBe('system')
  })

  it('is kept in plain local storage, under its own key, and put on the page', async () => {
    await saveTheme('dark')
    expect(stored).toEqual({ [themeKey]: 'dark' })
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(await readTheme()).toBe('dark')
  })

  it('is read when a page starts, and followed when another page changes it', async () => {
    stored[themeKey] = 'light'
    startTheme()
    await settle()
    expect(document.documentElement.dataset.theme).toBe('light')
    listeners[0]?.({ [themeKey]: { newValue: 'dark' } }, 'local')
    expect(document.documentElement.dataset.theme).toBe('dark')
    // Another key, or another area, is not the theme
    listeners[0]?.({ other: { newValue: 'light' } }, 'local')
    listeners[0]?.({ [themeKey]: { newValue: 'light' } }, 'session')
    expect(document.documentElement.dataset.theme).toBe('dark')
    // A value that is no theme is the system's
    listeners[0]?.({ [themeKey]: { newValue: 'neon' } }, 'local')
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false)
  })

  it('starts on a page whose browser has no change events', async () => {
    delete (globalThis as { chrome: { storage: { onChanged?: unknown } } }).chrome.storage.onChanged
    stored[themeKey] = 'dark'
    startTheme()
    await settle()
    expect(document.documentElement.dataset.theme).toBe('dark')
  })
})
