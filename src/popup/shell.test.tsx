// @vitest-environment jsdom
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import type * as Send from './send'
import type { PasskeyView } from '../shared/passkeys'
import type { PinResult, PinStatus } from '../shared/ui-api'
import type { Settings } from '../shared/api'
import { ToastProvider } from '../shared/ui/components'
import { App } from './app'
import {
  background,
  button,
  change,
  choose,
  click,
  input,
  installChrome,
  login,
  message,
  mount,
  selectOf,
  settle,
  settings,
  submit,
  text,
  unlockedHandlers,
  unmountAll,
  vaultState,
  type FakeChrome,
} from './testing'

vi.mock('./send', async (importActual) => {
  const actual = await importActual<typeof Send>()
  const { background } = await import('./testing')
  return {
    ...actual,
    ask: (...args: [string, Record<string, unknown>?]) => background.ask(...args),
  }
})

const openPopup = () => mount(h(ToastProvider, null, h(App, null)))

let fake: FakeChrome
let current: Settings
let pin: PinStatus
let closed: MockInstance

/** Names the page's surface the way the built HTML does. */
function surfaceIs(name: 'tab' | 'panel' | undefined): void {
  document.head.querySelector('meta[name="kemlock-surface"]')?.remove()
  if (name === undefined) return
  const meta = document.createElement('meta')
  meta.name = 'kemlock-surface'
  meta.content = name
  document.head.append(meta)
}

/** The popup over a vault whose settings and PIN the test can read. */
function setUp(over: { score?: number; pin?: PinStatus } = {}) {
  current = settings()
  pin = over.pin ?? { available: true, set: false }
  background.reset({
    ...unlockedHandlers(),
    settings: (() => current) as never,
    saveSettings: ((args: { settings: Partial<Settings> }) => {
      current = { ...current, ...args.settings }
      return current
    }) as never,
    passwordStrength: (() => ({ score: over.score ?? 4 })) as never,
    pinStatus: (() => pin) as never,
    pinSet: (() => {
      pin = { ...pin, set: true }
      return pin
    }) as never,
    pinRemove: (() => {
      pin = { ...pin, set: false }
      return pin
    }) as never,
    changePassword: (() => undefined) as never,
  })
}

async function openSettings() {
  const root = await openPopup()
  await click(button(root, message('en', 'popup_settings')))
  return root
}

beforeEach(() => {
  fake = installChrome()
  closed = vi.spyOn(window, 'close').mockImplementation(() => undefined)
})

afterEach(() => {
  unmountAll()
  surfaceIs(undefined)
  delete document.documentElement.dataset.theme
  closed.mockRestore()
  vi.unstubAllGlobals()
})

describe('Settings › Vault password', () => {
  const strong = 'a long and unusual passphrase 7'

  it('asks for the current password, the new one twice, and sends the change', async () => {
    setUp()
    const root = await openSettings()
    await click(button(root, message('en', 'shell_changePassword')))
    await change(input(root, message('en', 'shell_currentPassword')), 'the old one')
    await change(input(root, message('en', 'shell_newPassword')), strong)
    await change(input(root, message('en', 'shell_confirmPassword')), strong)
    await submit(root.querySelector('form.shell-form'))
    expect(background.of('changePassword')[0]?.args).toEqual({
      current: 'the old one',
      next: strong,
    })
    expect(text(document.body)).toContain(message('en', 'shell_passwordChanged'))
    // The form is gone and nothing typed is kept
    expect(root.querySelector('form.shell-form')).toBeNull()
  })

  it('shows the strength of the new password as it is typed', async () => {
    setUp({ score: 4 })
    const root = await openSettings()
    await click(button(root, message('en', 'shell_changePassword')))
    await change(input(root, message('en', 'shell_newPassword')), strong)
    expect(root.querySelectorAll('.shell-meter .bars span.on')).toHaveLength(5)
    expect(text(root)).toContain(message('en', 'popup_strength4'))
  })

  it('does not send a short, weak or mismatched new password', async () => {
    setUp({ score: 2 })
    const root = await openSettings()
    await click(button(root, message('en', 'shell_changePassword')))
    await change(input(root, message('en', 'shell_currentPassword')), 'the old one')
    // Too short, and the hint says so
    await change(input(root, message('en', 'shell_newPassword')), 'short')
    await change(input(root, message('en', 'shell_confirmPassword')), 'short')
    expect(text(root)).toContain(message('en', 'shell_passwordLength'))
    expect(button(root, message('en', 'shell_changePassword'))?.disabled).toBe(true)
    // Long enough but weak
    await change(input(root, message('en', 'shell_newPassword')), 'aaaaaaaaaaaaaaaa')
    await change(input(root, message('en', 'shell_confirmPassword')), 'aaaaaaaaaaaaaaaa')
    expect(button(root, message('en', 'shell_changePassword'))?.disabled).toBe(true)
    await submit(root.querySelector('form.shell-form'))
    expect(background.of('changePassword')).toHaveLength(0)
  })

  it('refuses two passwords that differ', async () => {
    setUp()
    const root = await openSettings()
    await click(button(root, message('en', 'shell_changePassword')))
    await change(input(root, message('en', 'shell_currentPassword')), 'the old one')
    await change(input(root, message('en', 'shell_newPassword')), strong)
    await change(input(root, message('en', 'shell_confirmPassword')), `${strong}!`)
    expect(text(root)).toContain(message('en', 'shell_passwordMismatch'))
    expect(button(root, message('en', 'shell_changePassword'))?.disabled).toBe(true)
  })

  it('says a wrong current password is wrong, and clears it', async () => {
    setUp()
    background.set({
      changePassword: (() => {
        throw new Error('wrongPassword')
      }) as never,
    })
    const root = await openSettings()
    await click(button(root, message('en', 'shell_changePassword')))
    await change(input(root, message('en', 'shell_currentPassword')), 'not it')
    await change(input(root, message('en', 'shell_newPassword')), strong)
    await change(input(root, message('en', 'shell_confirmPassword')), strong)
    await submit(root.querySelector('form.shell-form'))
    expect(text(root)).toContain(message('en', 'shell_passwordWrong'))
    expect(input(root, message('en', 'shell_currentPassword'))?.value).toBe('')
    expect(input(root, message('en', 'shell_newPassword'))?.value).toBe(strong)
  })

  it('is written in French too', async () => {
    fake = installChrome('fr')
    setUp()
    const root = await openPopup()
    await click(button(root, message('fr', 'popup_settings')))
    expect(text(root)).toContain(message('fr', 'shell_sectionPassword'))
    expect(text(root)).toContain(message('fr', 'shell_sectionAppearance'))
    expect(button(root, message('fr', 'shell_changePassword'))).not.toBeNull()
  })
})

describe('Settings › PIN', () => {
  it('sets a PIN with the password, and then offers to change or remove it', async () => {
    setUp()
    const root = await openSettings()
    expect(text(root)).toContain(message('en', 'shell_pinNote'))
    await click(button(root, message('en', 'shell_pinSet')))
    await change(input(root, message('en', 'shell_pinField')), '482916')
    await change(input(root, message('en', 'shell_pinConfirm')), '482916')
    await change(input(root, message('en', 'shell_pinPassword')), 'the vault password')
    await submit(root.querySelector('form.shell-form'))
    expect(background.of('pinSet')[0]?.args).toEqual({
      password: 'the vault password',
      pin: '482916',
    })
    expect(text(document.body)).toContain(message('en', 'shell_pinSaved'))
    expect(button(root, message('en', 'shell_pinChange'))).not.toBeNull()
    expect(button(root, message('en', 'shell_pinRemove'))).not.toBeNull()
  })

  it('does not save a PIN that is short or typed two ways', async () => {
    setUp()
    const root = await openSettings()
    await click(button(root, message('en', 'shell_pinSet')))
    await change(input(root, message('en', 'shell_pinPassword')), 'the vault password')
    await change(input(root, message('en', 'shell_pinField')), '123')
    await change(input(root, message('en', 'shell_pinConfirm')), '123')
    expect(button(root, message('en', 'shell_pinSave'))?.disabled).toBe(true)
    await change(input(root, message('en', 'shell_pinField')), '123456')
    await change(input(root, message('en', 'shell_pinConfirm')), '1234567')
    expect(text(root)).toContain(message('en', 'shell_pinMismatch'))
    expect(button(root, message('en', 'shell_pinSave'))?.disabled).toBe(true)
    expect(background.of('pinSet')).toHaveLength(0)
  })

  it('removes the PIN in one click', async () => {
    setUp({ pin: { available: true, set: true } })
    const root = await openSettings()
    expect(text(root)).toContain(message('en', 'shell_pinOn'))
    await click(button(root, message('en', 'shell_pinRemove')))
    expect(background.of('pinRemove')).toHaveLength(1)
    expect(text(document.body)).toContain(message('en', 'shell_pinRemoved'))
    expect(button(root, message('en', 'shell_pinSet'))).not.toBeNull()
  })

  it('is not offered where the browser cannot keep it safely', async () => {
    setUp({ pin: { available: false, set: false } })
    const root = await openSettings()
    expect(text(root)).toContain(message('en', 'shell_pinUnavailable'))
    expect(button(root, message('en', 'shell_pinSet'))).toBeNull()
  })
})

describe('the lock screen’s PIN', () => {
  let unlocked: boolean
  let answers: PinResult[]

  const lockedPopup = (status: PinStatus) => {
    unlocked = false
    answers = []
    background.reset({
      ...unlockedHandlers(),
      popup: () => ({ state: vaultState({ unlocked, wrongPasswords: 0 }) }),
      pinStatus: (() => status) as never,
      pinUnlock: (() => {
        const answer = answers.shift() ?? { ok: false, left: 0 }
        if (answer.ok) unlocked = true
        return answer
      }) as never,
    })
  }

  it('is offered above the password form while a PIN is set', async () => {
    lockedPopup({ available: true, set: true })
    const root = await openPopup()
    expect(input(root, message('en', 'shell_pinUnlockField'))).not.toBeNull()
    expect(input(root, message('en', 'popup_vaultPassword'))).not.toBeNull()
  })

  it('gives way to the vault when the person comes back after opening it in another page', async () => {
    lockedPopup({ available: true, set: false })
    const root = await openPopup()
    expect(input(root, message('en', 'popup_vaultPassword'))).not.toBeNull()
    // The toolbar popup opened the vault while this tab showed the lock screen
    unlocked = true
    window.dispatchEvent(new Event('focus'))
    await settle()
    expect(input(root, message('en', 'popup_vaultPassword'))).toBeNull()
    expect(button(root, 'New item')).not.toBeNull()
  })

  it('is not offered when none is set', async () => {
    lockedPopup({ available: true, set: false })
    const root = await openPopup()
    expect(input(root, message('en', 'shell_pinUnlockField'))).toBeNull()
    expect(input(root, message('en', 'popup_vaultPassword'))).not.toBeNull()
  })

  it('counts the tries left after a wrong PIN, then opens with the right one', async () => {
    lockedPopup({ available: true, set: true })
    answers = [{ ok: false, left: 4 }, { ok: false, left: 3 }, { ok: true }]
    const root = await openPopup()
    await change(input(root, message('en', 'shell_pinUnlockField')), '0000')
    await submit(root.querySelector('form.pin-lock'))
    expect(text(root)).toContain(message('en', 'shell_pinWrong', ['4']))
    await change(input(root, message('en', 'shell_pinUnlockField')), '1111')
    await submit(root.querySelector('form.pin-lock'))
    expect(text(root)).toContain(message('en', 'shell_pinWrong', ['3']))
    await change(input(root, message('en', 'shell_pinUnlockField')), '482916')
    await submit(root.querySelector('form.pin-lock'))
    expect(background.of('pinUnlock').map((call) => call.args.pin)).toEqual([
      '0000',
      '1111',
      '482916',
    ])
    expect(root.querySelector('input[type="password"]')).toBeNull()
  })

  it('says the PIN is gone after the last wrong try, and asks for the password', async () => {
    lockedPopup({ available: true, set: true })
    answers = [{ ok: false, wiped: true, left: 0 }]
    const root = await openPopup()
    await change(input(root, message('en', 'shell_pinUnlockField')), '0000')
    await submit(root.querySelector('form.pin-lock'))
    expect(text(root)).toContain(message('en', 'shell_pinWiped'))
    expect(input(root, message('en', 'shell_pinUnlockField'))).toBeNull()
    expect(input(root, message('en', 'popup_vaultPassword'))).not.toBeNull()
  })
})

describe('Settings › Lock after', () => {
  it('offers the four-hour and eight-hour times and the browser restart', async () => {
    setUp()
    const root = await openSettings()
    const select = selectOf(root, message('en', 'popup_autoLock'))
    expect([...select!.options].map((option) => option.value)).toEqual([
      '1',
      '5',
      '15',
      '60',
      '240',
      '480',
      '0',
      '-1',
    ])
    await choose(select, '240')
    await choose(select, '480')
    await choose(select, '0')
    expect(background.of('saveSettings').map((call) => call.args.settings)).toEqual([
      { autoLockMinutes: 240 },
      { autoLockMinutes: 480 },
      { autoLockMinutes: 0 },
    ])
    expect(text(root)).toContain(message('en', 'shell_restartNote'))
  })

  it('asks before "never", and saves nothing if it is declined', async () => {
    setUp()
    const root = await openSettings()
    await choose(selectOf(root, message('en', 'popup_autoLock')), '-1')
    expect(text(root)).toContain(message('en', 'shell_neverTitle'))
    expect(background.of('saveSettings')).toHaveLength(0)
    await click(button(root, message('en', 'popup_cancel')))
    expect(background.of('saveSettings')).toHaveLength(0)
    expect(text(root)).not.toContain(message('en', 'shell_neverTitle'))
  })

  it('keeps the warning on screen once "never" is confirmed', async () => {
    setUp()
    const root = await openSettings()
    await choose(selectOf(root, message('en', 'popup_autoLock')), '-1')
    await change(input(root, message('en', 'shell_neverPassword')), 'the vault password')
    await submit(root.querySelector('form.shell-form'))
    // The password goes with the change: the key is then kept on this device
    expect(background.of('saveSettings')[0]?.args).toEqual({
      settings: { autoLockMinutes: -1 },
      password: 'the vault password',
    })
    expect(text(root)).toContain(message('en', 'shell_neverWarn'))
  })

  it('does not confirm "never" without the password', async () => {
    setUp()
    const root = await openSettings()
    await choose(selectOf(root, message('en', 'popup_autoLock')), '-1')
    await submit(root.querySelector('form.shell-form'))
    expect(background.of('saveSettings')).toHaveLength(0)
  })

  it('does not offer "never" where the session can not be kept to the extension', async () => {
    setUp()
    const stripped = globalThis.chrome as unknown as { storage: { session?: unknown } }
    delete stripped.storage.session
    const root = await openSettings()
    const values = [...selectOf(root, message('en', 'popup_autoLock'))!.options].map(
      (option) => option.value,
    )
    expect(values).not.toContain('-1')
  })

  it('does not ask again to leave "never" for another time', async () => {
    setUp()
    current = settings({ autoLockMinutes: -1 })
    const root = await openSettings()
    expect(text(root)).toContain(message('en', 'shell_neverWarn'))
    await choose(selectOf(root, message('en', 'popup_autoLock')), '15')
    expect(background.of('saveSettings')[0]?.args).toEqual({ settings: { autoLockMinutes: 15 } })
    expect(text(root)).not.toContain(message('en', 'shell_neverWarn'))
  })
})

describe('Settings › Appearance', () => {
  it('keeps the chosen theme for every page and applies it to this one', async () => {
    setUp()
    const root = await openSettings()
    const select = selectOf(root, message('en', 'shell_theme'))
    expect(select?.value).toBe('system')
    await choose(select, 'dark')
    expect(fake.storage.kemlock_theme).toBe('dark')
    expect(document.documentElement.dataset.theme).toBe('dark')
    await choose(select, 'light')
    expect(fake.storage.kemlock_theme).toBe('light')
    await choose(select, 'system')
    expect(fake.storage.kemlock_theme).toBe('system')
    expect(document.documentElement.dataset.theme).toBeUndefined()
  })

  it('shows the theme already kept', async () => {
    setUp()
    fake.storage.kemlock_theme = 'dark'
    const root = await openSettings()
    expect(selectOf(root, message('en', 'shell_theme'))?.value).toBe('dark')
  })
})

describe('a tab and the side panel', () => {
  it('offers the toolbar popup a way to open the vault in a tab, which opens the tab page', async () => {
    setUp()
    const root = await openPopup()
    await click(button(root, message('en', 'shell_openTab')))
    expect(fake.tabsCreated).toEqual(['chrome-extension://kemlock/src/popup/tab.html'])
    // The popup has done its job; a tab does not close itself
    expect(closed).toHaveBeenCalled()
  })

  it('has the same in Settings, under Vault window', async () => {
    setUp()
    const root = await openSettings()
    expect(text(root)).toContain(message('en', 'shell_sectionWindow'))
    await click(button(root, message('en', 'shell_openTab')))
    expect(fake.tabsCreated).toEqual(['chrome-extension://kemlock/src/popup/tab.html'])
  })

  it('shows no side-panel button where the browser has none', async () => {
    setUp()
    const root = await openSettings()
    expect(button(root, message('en', 'shell_openPanel'))).toBeNull()
  })

  it('opens the side panel from Settings where the browser has one', async () => {
    setUp()
    const open = vi.fn(async () => undefined)
    Object.assign(globalThis.chrome, {
      sidePanel: { open },
      windows: { getCurrent: async () => ({ id: 7 }) },
    })
    const root = await openSettings()
    await click(button(root, message('en', 'shell_openPanel')))
    expect(open).toHaveBeenCalledWith({ windowId: 7 })
  })

  it('opens the sidebar in Firefox, which has its own call', async () => {
    setUp()
    const open = vi.fn(async () => undefined)
    Object.assign(globalThis.chrome, { sidebarAction: { open } })
    const root = await openSettings()
    await click(button(root, message('en', 'shell_openPanel')))
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('asks the background for the page beside it, naming its surface, and has no open-in-tab button', async () => {
    setUp()
    surfaceIs('tab')
    const root = await openPopup()
    expect(background.of('popup')[0]?.args).toEqual({ surface: 'tab' })
    expect(button(root, message('en', 'shell_openTab'))).toBeNull()
    expect(closed).not.toHaveBeenCalled()
  })

  it('names the panel for the background too, and offers neither window button in Settings', async () => {
    setUp()
    surfaceIs('panel')
    const root = await openPopup()
    expect(background.of('popup')[0]?.args).toEqual({ surface: 'panel' })
    await click(button(root, message('en', 'popup_settings')))
    expect(text(root)).not.toContain(message('en', 'shell_sectionWindow'))
  })

  it('reads the surface from ?view= when the page names none, as the browser tests open it', async () => {
    setUp()
    window.history.replaceState(null, '', '/?view=panel')
    try {
      await openPopup()
      expect(background.of('popup')[0]?.args).toEqual({ surface: 'panel' })
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  it('shows the list and the item side by side when it is wide, with a hint where no item is open', async () => {
    setUp()
    surfaceIs('tab')
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    background.set({ logins: (() => [login()]) as never })
    const root = await openPopup()
    expect(root.querySelector('.two-pane .pane-list')).not.toBeNull()
    expect(root.querySelector('.two-pane .pane-detail')?.textContent).toContain(
      message('en', 'shell_pickItem'),
    )
  })

  it('opens what the New item menu picks in the item beside the list, even over a page of the same area', async () => {
    setUp()
    surfaceIs('tab')
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    background.set({
      logins: (() => [login()]) as never,
      keys: (() => []) as never,
      contacts: (() => []) as never,
    })
    const root = await openPopup()
    const title = () => root.querySelector('.pane-detail header h1')?.textContent
    const pick = async (kind: string) => {
      await click(button(root, 'New item'))
      await click(button(root, message('en', `extras_kind_${kind}`)))
    }
    await pick('key')
    expect(title()).toBe(message('en', 'keys_addKey'))
    // The keys screens were showing: they start again where the menu says, not where they were
    await pick('contact')
    expect(title()).toBe(message('en', 'keys_addContact'))
    await pick('key')
    expect(title()).toBe(message('en', 'keys_addKey'))
    await pick('note')
    expect(title()).toBe(message('en', 'items_newNote'))
  })

  it('stays one column when it is narrow, in a tab as in the popup', async () => {
    setUp()
    surfaceIs('tab')
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    const root = await openPopup()
    expect(root.querySelector('.two-pane')).toBeNull()
  })

  it('stays one column in the toolbar popup however wide the window says it is', async () => {
    setUp()
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }))
    const root = await openPopup()
    expect(root.querySelector('.two-pane')).toBeNull()
  })
})

describe('a passkey’s name and note', () => {
  const made = Date.parse('2026-10-01T12:00:00Z')
  let held: PasskeyView

  const passkey = (over: Partial<PasskeyView> = {}): PasskeyView => ({
    id: 'k1',
    credentialId: 'AAECAwQFBgcICQoLDA0ODw',
    rpId: 'orbit-cloud.com',
    rpName: 'Orbit Cloud',
    userName: 'sam@example.com',
    name: 'Orbit Cloud',
    createdAt: made,
    changedAt: made,
    order: 0,
    ...over,
  })

  const openPasskey = async (over: Partial<PasskeyView> = {}) => {
    held = passkey(over)
    setUp()
    background.set({
      passkeys: (() => [held]) as never,
      updatePasskey: ((args: { id: string; label?: string; note?: string }) => {
        held = {
          ...held,
          ...(args.label === undefined
            ? {}
            : { label: args.label, name: args.label || 'Orbit Cloud' }),
          ...(args.note === undefined ? {} : { note: args.note }),
        }
        return held
      }) as never,
    })
    const root = await openPopup()
    await click(button(root, 'Passkeys 1'))
    await click(button(root, message('en', 'passkeys_openOf', [held.name])))
    return root
  }

  it('edits the label and the note, sending what is typed', async () => {
    const root = await openPasskey()
    await click(button(root, message('en', 'shell_passkeyEdit')))
    await change(input(root, message('en', 'shell_passkeyLabel')), '  Work account ')
    await change(input(root, message('en', 'shell_passkeyNote')), 'Recovery is by phone')
    await submit(root.querySelector('form.shell-form'))
    expect(background.of('updatePasskey')[0]?.args).toEqual({
      id: 'k1',
      label: 'Work account',
      note: 'Recovery is by phone',
    })
    expect(text(document.body)).toContain(message('en', 'shell_passkeySaved'))
    // The page lists it again, under its new name, with the note
    expect(root.querySelector('form.shell-form')).toBeNull()
    expect(text(root)).toContain('Work account')
    expect(text(root)).toContain('Recovery is by phone')
  })

  it('sends an emptied label as empty, which takes it away', async () => {
    const root = await openPasskey({ label: 'Work account', name: 'Work account' })
    await click(button(root, message('en', 'shell_passkeyEdit')))
    await change(input(root, message('en', 'shell_passkeyLabel')), '')
    await submit(root.querySelector('form.shell-form'))
    expect(background.of('updatePasskey')[0]?.args.label).toBe('')
  })

  it('closes the form without saving when it is cancelled', async () => {
    const root = await openPasskey()
    await click(button(root, message('en', 'shell_passkeyEdit')))
    await click(button(root, message('en', 'popup_cancel')))
    expect(root.querySelector('form.shell-form')).toBeNull()
    expect(background.of('updatePasskey')).toHaveLength(0)
  })
})
