import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mirrorPrefs, readPrefs } from './prefs'
import { installChromeMock, type ChromeMock } from './test/chrome-mock'

let mock: ChromeMock
beforeEach(() => {
  mock = installChromeMock()
})
afterEach(() => mock.uninstall())

const store = (prefs: object) => chrome.storage.local.set({ kemlock_prefs: prefs })

describe('the settings mirrored for the content script', () => {
  it('turn the list on focus on with the buttons, before anything is mirrored', async () => {
    expect(await readPrefs()).toEqual({
      buttonsOnPages: true,
      listOnFocus: true,
      offerToSave: true,
    })
  })

  it('keep the list on focus off for someone who had turned the buttons off before it existed (KB-9)', async () => {
    await store({ buttonsOnPages: false, offerToSave: true })
    expect(await readPrefs()).toEqual({
      buttonsOnPages: false,
      listOnFocus: false,
      offerToSave: true,
    })
  })

  it('keep a choice that was mirrored', async () => {
    await store({ buttonsOnPages: false, listOnFocus: true, offerToSave: true })
    expect((await readPrefs()).listOnFocus).toBe(true)
    await mirrorPrefs({ buttonsOnPages: false, listOnFocus: false, offerToSave: true })
    expect((await readPrefs()).listOnFocus).toBe(false)
    await mirrorPrefs({ buttonsOnPages: true, listOnFocus: true, offerToSave: false })
    expect(await readPrefs()).toEqual({
      buttonsOnPages: true,
      listOnFocus: true,
      offerToSave: false,
    })
  })
})
