import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GeneratedPassword } from '../shared/api'
import type { GeneratedUsername, UsernameSettings } from '../shared/username-api'
import { content, harness, menuFrame, report, setup, useClock, type Harness } from './test/harness'

let h: Harness
beforeEach(async () => {
  useClock()
  h = await harness({ unlocked: true })
})
afterEach(() => {
  vi.useRealTimers()
  h.done()
})

const url = 'https://harbornotes.app/sign-in'
const secret = 'sl-token-0123456789'
const settings = () => h.ok<UsernameSettings>({ kind: 'usernameSettings' })
const save = (patch: object) => h.ok<UsernameSettings>({ kind: 'saveUsernameSettings', patch })
const recent = () => h.ok<GeneratedPassword[]>({ kind: 'recentPasswords' })
const fills = () =>
  h.mock.sentToTabs.filter((sent) => (sent.message as { kind: string }).kind === 'fill')

/** Opens a menu on the first field of a page, as its content script would. */
async function openMenu(fields: { id: string; kind: string }[]) {
  await report(h, url, fields)
  const { token } = await h.ok<{ token: string }>(
    { kind: 'openMenu', fieldId: fields[0]!.id },
    content(url),
  )
  return token
}
const userAndPassword = [
  { id: 'u', kind: 'username' },
  { id: 'p', kind: 'password' },
]
const menuGenerate = (token: string, over: object = {}) =>
  h.send<GeneratedUsername>(
    { kind: 'generateUsername', token, tabId: 7, frameId: 0, fieldId: 'u', ...over },
    menuFrame,
  )

describe('the username settings', () => {
  it('start as a random word, with no service and no token', async () => {
    expect(await settings()).toMatchObject({
      type: 'word',
      capitalise: false,
      includeNumber: false,
      baseEmail: '',
      catchAllDomain: '',
      forwarder: null,
    })
  })

  it('keep a token without ever giving it back', async () => {
    const saved = await save({
      type: 'forwarded',
      forwarder: 'simplelogin',
      forwarders: { simplelogin: { token: secret } },
    })
    expect(saved.forwarders.simplelogin).toMatchObject({ hasToken: true })
    expect(JSON.stringify(saved)).not.toContain(secret)
    expect(JSON.stringify(await settings())).not.toContain(secret)
    // The token stays when a change names none, and goes when it is emptied
    expect((await save({ capitalise: true })).forwarders.simplelogin!.hasToken).toBe(true)
    expect(
      (await save({ forwarders: { simplelogin: { token: '' } } })).forwarders.simplelogin!.hasToken,
    ).toBe(false)
  })

  it('belong to the vault, which restarts with them', async () => {
    await save({ type: 'plus', baseEmail: 'sam@example.com' })
    const again = await h.restart()
    try {
      await again.ok({ kind: 'unlock', password: 'correct horse' })
      expect(await again.ok<UsernameSettings>({ kind: 'usernameSettings' })).toMatchObject({
        type: 'plus',
        baseEmail: 'sam@example.com',
      })
    } finally {
      again.done()
    }
  })

  it('are read by the popup and setup, and changed by the popup alone', async () => {
    expect(await h.send({ kind: 'usernameSettings' }, setup)).toMatchObject({ ok: true })
    for (const sender of [setup, menuFrame, content(url)])
      expect(
        await h.send({ kind: 'saveUsernameSettings', patch: { type: 'plus' } }, sender),
      ).toEqual({
        ok: false,
        error: 'refused',
      })
    expect((await settings()).type).toBe('word')
  })

  it('are refused while the vault is locked', async () => {
    await h.ok({ kind: 'lock' })
    for (const message of [
      { kind: 'usernameSettings' },
      { kind: 'saveUsernameSettings', patch: {} },
      { kind: 'generateUsername' },
      { kind: 'rememberGenerated', value: 'x', what: 'username' },
    ])
      expect(await h.send(message), message.kind).toEqual({ ok: false, error: 'locked' })
  })

  it('are not read by a page’s content script or by a menu without its secret', async () => {
    expect(await h.send({ kind: 'usernameSettings' }, content(url))).toEqual({
      ok: false,
      error: 'refused',
    })
    await openMenu(userAndPassword)
    expect(await h.send({ kind: 'usernameSettings' }, menuFrame)).toEqual({
      ok: false,
      error: 'refused',
    })
    expect(await h.send({ kind: 'usernameSettings', token: '0'.repeat(32) }, menuFrame)).toEqual({
      ok: false,
      error: 'refused',
    })
  })
})

describe('a generated username', () => {
  it('is a word, a plus address or a catch-all address, by the settings', async () => {
    const word = await h.ok<GeneratedUsername>({ kind: 'generateUsername' })
    expect(word.value).toMatch(/^[a-z]+$/)
    expect(word.via).toBeUndefined()
    await save({ type: 'plus', baseEmail: 'sam@example.com' })
    expect((await h.ok<GeneratedUsername>({ kind: 'generateUsername' })).value).toMatch(
      /^sam\+[a-z0-9]{8}@example\.com$/,
    )
    await save({ type: 'catchall', catchAllDomain: 'Example.ORG' })
    expect((await h.ok<GeneratedUsername>({ kind: 'generateUsername' })).value).toMatch(
      /^[a-z0-9]{8}@example\.org$/,
    )
  })

  it('says why it could not be made, by a code the page words', async () => {
    await save({ type: 'plus' })
    expect(await h.send({ kind: 'generateUsername' })).toEqual({
      ok: false,
      error: 'username_noBaseAddress',
    })
    await save({ type: 'forwarded', forwarder: 'relay' })
    expect(await h.send({ kind: 'generateUsername' })).toEqual({
      ok: false,
      error: 'forwarder_notConfigured',
    })
  })

  it('is not kept in Recently generated until the popup asks, except an alias, which is kept at once', async () => {
    await h.ok({ kind: 'generateUsername' })
    expect(await recent()).toEqual([])
    await save({ type: 'forwarded', forwarder: 'addy', forwarders: { addy: { token: secret } } })
    const alias = await h.ok<GeneratedUsername>({
      kind: 'generateUsername',
      website: 'https://harbornotes.app/sign-up',
    })
    expect(alias.via).toBe('addy.io')
    expect(await recent()).toMatchObject([
      { value: alias.value, kind: 'username', via: 'addy.io', site: 'harbornotes.app' },
    ])
  })

  it('is kept by the popup’s own generator when it asks, as a username that lives longer than a password', async () => {
    await h.ok({
      kind: 'rememberGenerated',
      value: 'jolly-otter',
      what: 'username',
      site: 'harbornotes.app',
    })
    expect(await recent()).toMatchObject([{ value: 'jolly-otter', kind: 'username' }])
    expect(
      await h.send({ kind: 'rememberGenerated', value: 'x', what: 'username' }, menuFrame),
    ).toEqual({
      ok: false,
      error: 'refused',
    })
    // 31 days on: the password is gone, the username stays
    await h.ok({ kind: 'rememberGenerated', value: 'Pw-from-popup-1', what: 'password' })
    await vi.advanceTimersByTimeAsync(31 * 24 * 3600 * 1000)
    const left = await recent()
    expect(left.map((entry) => entry.value)).toEqual(['jolly-otter'])
  })
})

describe('a username asked for by the in-page menu', () => {
  it('is made for the field and frame the menu was opened on, and no other', async () => {
    const token = await openMenu(userAndPassword)
    await save({ type: 'plus', baseEmail: 'sam@example.com' })
    expect(await menuGenerate(token)).toMatchObject({ ok: true })
    // Another field, frame or tab, a password field, or a forged secret
    expect(await menuGenerate(token, { fieldId: 'p' })).toEqual({ ok: false, error: 'refused' })
    expect(await menuGenerate(token, { frameId: 3 })).toEqual({ ok: false, error: 'refused' })
    expect(await menuGenerate(token, { tabId: 8 })).toEqual({ ok: false, error: 'refused' })
    expect(await menuGenerate('0'.repeat(32))).toEqual({ ok: false, error: 'refused' })
  })

  it('needs the tab, frame and field named, and a username field', async () => {
    const token = await openMenu([
      { id: 'u', kind: 'username' },
      { id: 'p', kind: 'password' },
    ])
    expect(await h.send({ kind: 'generateUsername', token }, menuFrame)).toEqual({
      ok: false,
      error: 'refused',
    })
    expect(
      await h.send({ kind: 'generateUsername', token, tabId: 7, frameId: 0 }, menuFrame),
    ).toEqual({ ok: false, error: 'refused' })
  })

  it('makes an alias for the site of the frame, whatever the menu says', async () => {
    const token = await openMenu(userAndPassword)
    await save({ type: 'forwarded', forwarder: 'relay', forwarders: { relay: { token: secret } } })
    const answer = await menuGenerate(token, { website: 'https://evil.example/' })
    expect(answer).toMatchObject({ ok: true, value: { via: 'Firefox Relay' } })
    expect(await recent()).toMatchObject([{ kind: 'username', site: 'harbornotes.app' }])
  })

  it('is refused to a menu opened for a tab the menu isn’t in', async () => {
    const token = await openMenu(userAndPassword)
    expect(
      await h.send(
        { kind: 'generateUsername', token, tabId: 7, frameId: 0, fieldId: 'u' },
        { ...menuFrame, tab: { id: 9 } as chrome.tabs.Tab },
      ),
    ).toEqual({ ok: false, error: 'refused' })
  })

  it('fills the field and keeps the username under Recently generated, once', async () => {
    const token = await openMenu(userAndPassword)
    await h.ok(
      { kind: 'fill', tabId: 7, frameId: 0, fieldId: 'u', newUsername: 'jolly-otter', token },
      menuFrame,
    )
    expect(fills()).toHaveLength(1)
    expect(fills()[0]!.message).toMatchObject({ fieldId: 'u', value: 'jolly-otter' })
    expect(await recent()).toMatchObject([
      { value: 'jolly-otter', kind: 'username', site: 'harbornotes.app' },
    ])
    // The secret was single use
    expect(
      await h.send(
        { kind: 'fill', tabId: 7, frameId: 0, fieldId: 'u', newUsername: 'again', token },
        menuFrame,
      ),
    ).toEqual({ ok: false, error: 'refused' })
  })

  it('never fills a password field with one', async () => {
    const token = await openMenu(userAndPassword)
    expect(
      await h.send(
        { kind: 'fill', tabId: 7, frameId: 0, fieldId: 'p', newUsername: 'jolly', token },
        menuFrame,
      ),
    ).toMatchObject({ ok: false })
    expect(fills()).toEqual([])
    expect(await recent()).toEqual([])
  })

  it('is not asked for by a page’s content script, or kept by one', async () => {
    await report(h, url, userAndPassword)
    for (const message of [
      { kind: 'generateUsername' },
      { kind: 'rememberGenerated', value: 'x', what: 'username' },
    ])
      expect(await h.send(message, content(url)), message.kind).toEqual({
        ok: false,
        error: 'refused',
      })
  })
})
