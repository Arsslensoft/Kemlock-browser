// @vitest-environment jsdom
// "Send the password" on a login's page: only where the vault syncs with Klavidor Server and the password is not one a space hides, through
// the background (which holds the password), and into the Sends tab with a token and never the password.
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from './send'
import { ToastProvider } from '../shared/ui/components'
import { App } from './app'
import {
  background,
  button,
  click,
  installChrome,
  login,
  message,
  mount,
  syncStatus,
  text,
  unlockedHandlers,
  unmountAll,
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
const t = (name: string, ...subs: string[]) => message('en', name, subs)

let fake: FakeChrome
beforeEach(() => {
  fake = installChrome()
  background.reset()
})
afterEach(() => {
  unmountAll()
})

const open = async (
  extra: Parameters<typeof background.reset>[0] = {},
  item = login({ id: 'l1' }),
) => {
  background.reset({ ...unlockedHandlers({ codes: [], logins: [item] }), ...extra })
  const root = await openPopup()
  await click(button(root, 'Logins 1'))
  await click(button(root, 'Open Orbit Cloud'))
  return root
}

describe('Send the password', () => {
  it('opens the Sends tab with the token the background gave, and puts no password in the address', async () => {
    const root = await open({
      syncStatus: (() => syncStatus({ place: 'kemlock' })) as never,
      sendFromLogin: (() => ({ ok: true, value: { token: 'tok-1' } })) as never,
    })
    await click(button(root, t('sends_sendPassword')))
    expect(background.of('sendFromLogin').map((call) => call.args)).toEqual([{ id: 'l1' }])
    expect(fake.tabsCreated).toEqual(['chrome-extension://kemlock/src/sends/index.html#new:tok-1'])
  })

  it('is not offered where the vault syncs with another place, or with none', async () => {
    let root = await open({ syncStatus: (() => syncStatus({ place: 'webdav' })) as never })
    expect(button(root, t('sends_sendPassword'))).toBeNull()
    unmountAll()
    root = await open({ syncStatus: (() => null) as never })
    expect(button(root, t('sends_sendPassword'))).toBeNull()
  })

  it('is not offered for a login with no password, nor for one a space hides', async () => {
    const sync = { syncStatus: (() => syncStatus({ place: 'kemlock' })) as never }
    let root = await open(sync, login({ id: 'l1', hasPassword: false }))
    expect(button(root, t('sends_sendPassword'))).toBeNull()
    unmountAll()
    const space = { id: 's1', name: 'Example Co', canEdit: true, passwordHidden: true }
    root = await open(sync, login({ id: 'l1', space }))
    expect(button(root, t('sends_sendPassword'))).toBeNull()
  })

  it('says why when the background refuses, and opens nothing', async () => {
    const root = await open({
      syncStatus: (() => syncStatus({ place: 'kemlock' })) as never,
      sendFromLogin: (() => ({ ok: false, problem: 'noSync', place: 'webdav' })) as never,
    })
    await click(button(root, t('sends_sendPassword')))
    expect(text(root)).toContain(t('sends_otherPlace', t('popup_placeWebdav')))
    expect(fake.tabsCreated).toEqual([])
  })
})
