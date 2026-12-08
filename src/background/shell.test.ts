// The browser shell's requests through the router: who may ask, a new vault password, the PIN that opens the locked vault for the
// browser session, and a passkey's label and note (docs/plans/add-browser-shell.md).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PopupView } from '../shared/api'
import type { PasskeyView } from '../shared/passkeys'
import type { PinResult, PinStatus } from '../shared/ui-api'
import { installChromeMock } from './test/chrome-mock'
import { creation } from './test/passkey-kit'
import { content, harness, popup, setup, useClock, type Harness } from './test/harness'
import { pinSessionKey } from './shell'

let h: Harness
beforeEach(async () => {
  useClock()
  h = await harness({ unlocked: true })
})
afterEach(() => {
  vi.useRealTimers()
  h.done()
})

const pinSet = (pin = '246810', password = 'correct horse') =>
  h.ok<PinStatus>({ kind: 'pinSet', password, pin })
const pinUnlock = (pin: string) => h.send<PinResult>({ kind: 'pinUnlock', pin })
const unlocked = async () => (await h.ok<PopupView>({ kind: 'popup' })).state.unlocked

describe('who may ask', () => {
  it('is the popup only, in whichever of its pages: the setup tab, a content script and the menu are refused', async () => {
    const asks = [
      { kind: 'changePassword', current: 'correct horse', next: 'another long password' },
      { kind: 'pinStatus' },
      { kind: 'pinSet', password: 'correct horse', pin: '246810' },
      { kind: 'pinRemove' },
      { kind: 'pinUnlock', pin: '246810' },
      { kind: 'updatePasskey', id: 'x', label: 'y' },
    ]
    const menu = { ...popup, url: 'chrome-extension://kemlockid/src/menu/index.html' }
    for (const sender of [setup, menu, content('https://orbit-cloud.com/')]) {
      for (const ask of asks) {
        expect(await h.send(ask, sender), `${ask.kind}`).toEqual({ ok: false, error: 'refused' })
      }
    }
  })

  it('takes the popup in a tab and in the side panel as the popup', async () => {
    for (const page of ['tab', 'panel']) {
      const sender = { ...popup, url: `chrome-extension://kemlockid/src/popup/${page}.html` }
      expect((await h.send<PinStatus>({ kind: 'pinStatus' }, sender)).ok).toBe(true)
    }
  })

  it('refuses a password or PIN that is too short, or not text, before the core is asked', async () => {
    expect(
      await h.send({ kind: 'changePassword', current: 'correct horse', next: 'short' }),
    ).toEqual({ ok: false, error: 'malformed' })
    expect(await h.send({ kind: 'pinSet', password: 'correct horse', pin: '12' })).toEqual({
      ok: false,
      error: 'malformed',
    })
    expect(await h.send({ kind: 'pinUnlock', pin: 12 })).toEqual({ ok: false, error: 'malformed' })
    expect(h.core.calls).not.toContain('changePassword')
  })
})

describe('a new vault password', () => {
  it('is checked against the current one, opens the vault afterwards, and the old one no longer does', async () => {
    await h.ok({ kind: 'changePassword', current: 'correct horse', next: 'a better horse battery' })
    await h.ok({ kind: 'lock' })
    expect(
      await h.ok<{ ok: boolean }>({ kind: 'unlock', password: 'correct horse' }),
    ).toMatchObject({
      ok: false,
    })
    expect(
      await h.ok<{ ok: boolean }>({ kind: 'unlock', password: 'a better horse battery' }),
    ).toMatchObject({ ok: true })
  })

  it('says wrongPassword for a wrong current one and changes nothing', async () => {
    expect(
      await h.send({
        kind: 'changePassword',
        current: 'wrong horse',
        next: 'a better horse battery',
      }),
    ).toEqual({ ok: false, error: 'wrongPassword' })
    await h.ok({ kind: 'lock' })
    expect(
      await h.ok<{ ok: boolean }>({ kind: 'unlock', password: 'correct horse' }),
    ).toMatchObject({
      ok: true,
    })
  })

  it('needs the vault open', async () => {
    await h.ok({ kind: 'lock' })
    expect(
      await h.send({
        kind: 'changePassword',
        current: 'correct horse',
        next: 'a better horse battery',
      }),
    ).toEqual({ ok: false, error: 'locked' })
  })
})

describe('the PIN', () => {
  it('is set with the password, kept in the session only, and offered at the lock screen', async () => {
    expect(await h.ok<PinStatus>({ kind: 'pinStatus' })).toEqual({ available: true, set: false })
    expect(await pinSet()).toEqual({ available: true, set: true })
    const kept = h.mock.session.get(pinSessionKey) as { blob: string; tries: number }
    expect(kept.tries).toBe(0)
    expect([...h.mock.local.keys()].some((key) => key.includes('kemlock_pin'))).toBe(false)
    await h.ok({ kind: 'lock' })
    expect(await h.ok<PinStatus>({ kind: 'pinStatus' })).toEqual({ available: true, set: true })
  })

  it('is refused for a wrong password, and sets nothing', async () => {
    expect(await h.send({ kind: 'pinSet', password: 'wrong horse', pin: '246810' })).toEqual({
      ok: false,
      error: 'wrongPassword',
    })
    expect(h.mock.session.has(pinSessionKey)).toBe(false)
  })

  it('opens the locked vault like a password does: the session, the icon and the idle time', async () => {
    await pinSet()
    await h.ok({ kind: 'lock' })
    expect(h.mock.icons.at(-1)).toBe('icons/locked-16.png')
    expect(await pinUnlock('246810')).toEqual({ ok: true, value: { ok: true } })
    expect(await unlocked()).toBe(true)
    expect(h.mock.icons.at(-1)).toBe('icons/unlocked-16.png')
    expect(h.mock.session.get('kemlock_session')).toMatch(/^fake-session/)
    expect(h.mock.alarms.has('kemlock-idle')).toBe(true)
    // A good try puts the count back to none
    expect((h.mock.session.get(pinSessionKey) as { tries: number }).tries).toBe(0)
  })

  it('counts each wrong try, and the fifth wipes it so only the password opens the vault', async () => {
    await pinSet()
    await h.ok({ kind: 'lock' })
    for (const left of [4, 3, 2, 1]) {
      expect(await pinUnlock('0000')).toEqual({ ok: true, value: { ok: false, left } })
      expect((h.mock.session.get(pinSessionKey) as { tries: number }).tries).toBe(5 - left)
    }
    expect(await pinUnlock('0000')).toEqual({ ok: true, value: { ok: false, wiped: true } })
    expect(h.mock.session.has(pinSessionKey)).toBe(false)
    // The right PIN is no use now
    expect(await pinUnlock('246810')).toEqual({ ok: true, value: { ok: false, wiped: true } })
    expect(await unlocked()).toBe(false)
    expect(await h.ok<PinStatus>({ kind: 'pinStatus' })).toEqual({ available: true, set: false })
    expect(
      await h.ok<{ ok: boolean }>({ kind: 'unlock', password: 'correct horse' }),
    ).toMatchObject({
      ok: true,
    })
  })

  it('keeps the count across a stopped worker, so waking it is not a way to more tries', async () => {
    await pinSet()
    await h.ok({ kind: 'lock' })
    await pinUnlock('0000')
    await pinUnlock('0000')
    const woken = await h.restart()
    expect(await woken.send<PinResult>({ kind: 'pinUnlock', pin: '0000' })).toEqual({
      ok: true,
      value: { ok: false, left: 2 },
    })
  })

  it('is wiped without a try when the count was already at the limit, as a stopped worker leaves it', async () => {
    await pinSet()
    await h.ok({ kind: 'lock' })
    const kept = h.mock.session.get(pinSessionKey) as { blob: string }
    h.mock.session.set(pinSessionKey, { blob: kept.blob, tries: 5 })
    // The right PIN is no use: the fifth try was under way and never answered
    expect(await pinUnlock('246810')).toEqual({ ok: true, value: { ok: false, wiped: true } })
    expect(h.mock.session.has(pinSessionKey)).toBe(false)
    expect(await unlocked()).toBe(false)
  })

  it('is gone with the browser session: a restart has the password', async () => {
    await pinSet()
    await h.ok({ kind: 'lock' })
    h.mock.session.clear()
    expect(await h.ok<PinStatus>({ kind: 'pinStatus' })).toEqual({ available: true, set: false })
    expect(await pinUnlock('246810')).toEqual({ ok: true, value: { ok: false, wiped: true } })
  })

  it('is removed on request, and is not kept where the session is not closed to content scripts', async () => {
    await pinSet()
    expect(await h.ok<PinStatus>({ kind: 'pinRemove' })).toEqual({ available: true, set: false })
    expect(h.mock.session.has(pinSessionKey)).toBe(false)
    // Safari: no setAccessLevel, so nothing that opens the vault goes in the session
    h.done()
    const mock = installChromeMock()
    delete (mock.chrome.storage.session as { setAccessLevel?: unknown }).setAccessLevel
    h = await harness({ mock, unlocked: true })
    expect(await h.ok<PinStatus>({ kind: 'pinStatus' })).toEqual({ available: false, set: false })
    expect(await h.send({ kind: 'pinSet', password: 'correct horse', pin: '246810' })).toEqual({
      ok: false,
      error: 'unsupported',
    })
  })

  it('has no effect on an open vault, and is not asked for one that does not exist', async () => {
    await pinSet()
    expect(await pinUnlock('0000')).toEqual({ ok: true, value: { ok: true } })
    h.done()
    h = await harness({ sample: false })
    expect(await pinUnlock('246810')).toEqual({ ok: false, error: 'noVault' })
  })
})

describe('"never lock"', () => {
  it('is turned on only with the vault password, and any other time needs none', async () => {
    expect(await h.send({ kind: 'saveSettings', settings: { autoLockMinutes: -1 } })).toEqual({
      ok: false,
      error: 'invalid',
    })
    expect(
      await h.send({
        kind: 'saveSettings',
        settings: { autoLockMinutes: -1 },
        password: 'wrong horse',
      }),
    ).toEqual({ ok: false, error: 'wrongPassword' })
    expect(
      await h.ok<{ autoLockMinutes: number }>({
        kind: 'saveSettings',
        settings: { autoLockMinutes: -1 },
        password: 'correct horse',
      }),
    ).toMatchObject({ autoLockMinutes: -1 })
    expect(
      await h.ok<{ autoLockMinutes: number }>({
        kind: 'saveSettings',
        settings: { autoLockMinutes: 15 },
      }),
    ).toMatchObject({ autoLockMinutes: 15 })
  })

  it('is refused where the session is not closed to content scripts', async () => {
    h.done()
    const mock = installChromeMock()
    delete (mock.chrome.storage.session as { setAccessLevel?: unknown }).setAccessLevel
    h = await harness({ mock, unlocked: true })
    expect(
      await h.send({
        kind: 'saveSettings',
        settings: { autoLockMinutes: -1 },
        password: 'correct horse',
      }),
    ).toEqual({ ok: false, error: 'unsupported' })
  })
})

describe('a passkey’s label and note', () => {
  const made = async () =>
    (await h.core.createPasskey(creation(), 'https://orbit-cloud.com')).passkeyId

  it('are edited, listed, kept by a patch that leaves them out, and taken away by an empty one', async () => {
    const id = await made()
    const view = await h.ok<PasskeyView>({
      kind: 'updatePasskey',
      id,
      label: 'Work account',
      note: 'Recovery on the fridge',
    })
    expect(view).toMatchObject({
      name: 'Work account',
      label: 'Work account',
      note: 'Recovery on the fridge',
    })
    expect((await h.ok<PasskeyView[]>({ kind: 'passkeys' }))[0]).toMatchObject({
      note: 'Recovery on the fridge',
    })
    const kept = await h.ok<PasskeyView>({ kind: 'updatePasskey', id, label: 'Home account' })
    expect(kept).toMatchObject({ label: 'Home account', note: 'Recovery on the fridge' })
    const cleared = await h.ok<PasskeyView>({ kind: 'updatePasskey', id, label: '', note: '' })
    expect(cleared.label).toBeUndefined()
    expect(cleared.note).toBeUndefined()
    expect(cleared.name).toBe('Orbit Cloud')
  })

  it('say notFound for a passkey the vault does not have, and need the vault open', async () => {
    expect(await h.send({ kind: 'updatePasskey', id: 'nope', label: 'x' })).toEqual({
      ok: false,
      error: 'notFound',
    })
    const id = await made()
    await h.ok({ kind: 'lock' })
    expect(await h.send({ kind: 'updatePasskey', id, label: 'x' })).toEqual({
      ok: false,
      error: 'locked',
    })
  })
})
