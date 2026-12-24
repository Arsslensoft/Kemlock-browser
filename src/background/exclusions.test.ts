// The sites the person keeps Klavidor out of: kept by name in the vault and as a digest outside it, listed and edited from Settings,
// refused to every page but the popup and setup, and honoured while the vault is locked.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ExcludedSites } from '../shared/fill-api'
import { isButtonHidden, isExcludedAnywhere, neverOffer, normalizeHost } from './exclusions'
import { isOffHere } from './passkey-prefs'
import { isNeverSave, neverKey } from './prefs'
import { content, harness, menuFrame, report, type Harness } from './test/harness'

let h: Harness
beforeEach(async () => {
  h = await harness({ unlocked: true })
})
afterEach(() => h.done())

const list = () => h.ok<ExcludedSites>({ kind: 'excludedSites' })
const exclude = (host: string, what: string) =>
  h.ok<ExcludedSites>({ kind: 'excludeSite', host, what })
const include = (host: string, what: string) =>
  h.ok<ExcludedSites>({ kind: 'includeSite', host, what })

describe('the host an address names', () => {
  it.each([
    ['https://www.Example.com/path?x=1', 'example.com'],
    ['Example.COM', 'example.com'],
    ['example.com:8443', 'example.com'],
    ['  shop.example.co.uk. ', 'shop.example.co.uk'],
    ['http://192.168.1.20/admin', '192.168.1.20'],
    ['http://NAS:5000/login', 'nas'],
    ['http://[FD00:0::1]:8443/', '[fd00::1]'],
    ['fd00::1', '[fd00::1]'],
  ])('is %s: %s', (typed, host) => {
    expect(normalizeHost(typed)).toBe(host)
  })

  it.each(['', '   ', 'two words', 'https://', 'a/b c', 'exa mple.com'])(
    'is none for %j',
    (typed) => {
      expect(normalizeHost(typed)).toBeNull()
    },
  )
})

describe('the prompt’s Never', () => {
  it('is kept for a one-label and an IPv6 host as their pages give them', async () => {
    for (const host of ['nas', '[fd00::1]']) {
      await neverOffer(h.core, host)
      expect(await isNeverSave(host), host).toBe(true)
    }
    expect(await isNeverSave('nas.example.com')).toBe(false)
  })

  it('is kept for a host the list can name, and by digest for one it cannot', async () => {
    await neverOffer(h.core, 'shop.example.com')
    expect(await isNeverSave('shop.example.com')).toBe(true)
    expect((await list()).sites.map((site) => site.host)).toContain('shop.example.com')
    await neverOffer(h.core, 'two words')
    expect(await isNeverSave('two words')).toBe(true)
  })
})

describe('excluding a site', () => {
  it('keeps its name and what is left out there, in the order the kinds are listed', async () => {
    await exclude('https://www.Example.com/login', 'passkeys')
    expect(await exclude('example.com', 'save')).toEqual({
      sites: [{ host: 'example.com', kinds: ['save', 'passkeys'] }],
      older: 0,
    })
    await exclude('other.test', 'button')
    expect((await list()).sites).toEqual([
      { host: 'example.com', kinds: ['save', 'passkeys'] },
      { host: 'other.test', kinds: ['button'] },
    ])
  })

  it('takes effect for the site and its www name, for each kind', async () => {
    await exclude('example.com', 'save')
    await exclude('example.com', 'button')
    await exclude('example.com', 'passkeys')
    for (const host of ['example.com', 'www.example.com']) {
      expect(await isNeverSave(host)).toBe(true)
      expect(await isButtonHidden(host)).toBe(true)
      expect(await isOffHere(host)).toBe(true)
    }
    expect(await isExcludedAnywhere('another.test')).toBe(false)
  })

  it('is taken back one kind at a time', async () => {
    await exclude('example.com', 'save')
    await exclude('example.com', 'button')
    expect(await include('example.com', 'save')).toEqual({
      sites: [{ host: 'example.com', kinds: ['button'] }],
      older: 0,
    })
    expect(await isNeverSave('example.com')).toBe(false)
    expect(await isButtonHidden('example.com')).toBe(true)
    expect((await include('www.example.com', 'button')).sites).toEqual([])
    expect(await isExcludedAnywhere('example.com')).toBe(false)
  })

  it('refuses what is not a site, and a kind it does not know', async () => {
    // The background refuses a name that is no host, as the parser does for a kind it has no word for
    expect(await h.send({ kind: 'excludeSite', host: 'two words', what: 'save' })).toMatchObject({
      ok: false,
    })
    expect(
      await h.send({ kind: 'excludeSite', host: 'example.com', what: 'everything' }),
    ).toMatchObject({ ok: false })
    expect(await h.send({ kind: 'excludeSite', host: 'example.com' })).toMatchObject({ ok: false })
    expect((await list()).sites).toEqual([])
  })
})

describe('older entries', () => {
  it('count what only a digest remembers, and are cleared apart from the named sites', async () => {
    // A site excluded before the names were kept: a digest of the host as typed, and nothing in the vault
    const digest = async (text: string) =>
      Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))),
        (byte) => byte.toString(16).padStart(2, '0'),
      ).join('')
    await chrome.storage.local.set({ [neverKey]: [await digest('old.example')] })
    expect(await isNeverSave('old.example')).toBe(true)
    await exclude('named.example', 'save')
    expect(await list()).toEqual({
      sites: [{ host: 'named.example', kinds: ['save'] }],
      older: 1,
    })
    expect(await h.ok<ExcludedSites>({ kind: 'clearOlderExclusions' })).toEqual({
      sites: [{ host: 'named.example', kinds: ['save'] }],
      older: 0,
    })
    expect(await isNeverSave('old.example')).toBe(false)
    expect(await isNeverSave('named.example')).toBe(true)
  })
})

describe('while the vault is locked', () => {
  it('still stays out of a site that was excluded, and lists nothing', async () => {
    await exclude('example.com', 'save')
    await exclude('example.com', 'passkeys')
    await exclude('example.com', 'button')
    await h.ok({ kind: 'lock' })
    expect(await isNeverSave('example.com')).toBe(true)
    expect(await isOffHere('example.com')).toBe(true)
    expect(await isButtonHidden('example.com')).toBe(true)
    expect(await h.send({ kind: 'excludedSites' })).toEqual({ ok: false, error: 'locked' })
  })

  it('does not change the list', async () => {
    await h.ok({ kind: 'lock' })
    expect(await h.send({ kind: 'excludeSite', host: 'example.com', what: 'save' })).toEqual({
      ok: false,
      error: 'locked',
    })
  })
})

describe('who may ask', () => {
  it('keeps the list and its changes from a page of a site and from the menu frame', async () => {
    const sender = content('https://evil.test/')
    for (const message of [
      { kind: 'excludedSites' },
      { kind: 'excludeSite', host: 'example.com', what: 'save' },
      { kind: 'includeSite', host: 'example.com', what: 'save' },
      { kind: 'clearOlderExclusions' },
    ]) {
      expect(await h.send(message, sender), message.kind).toEqual({ ok: false, error: 'refused' })
      expect(await h.send(message, menuFrame), message.kind).toEqual({
        ok: false,
        error: 'refused',
      })
    }
    expect((await list()).sites).toEqual([])
  })
})

describe('the button on a page', () => {
  const orbit = 'https://accounts.orbit-cloud.com/login'
  const fields = [
    { id: 'u', kind: 'username' },
    { id: 'p', kind: 'password' },
  ]

  it('is not drawn on a site that hid it, and is on the others', async () => {
    h.mock.granted.add('<all_urls>')
    await h.ok({ kind: 'saveSettings', settings: { buttonsOnPages: true } })
    expect(await report(h, orbit, fields)).toEqual({ buttons: true, listOnFocus: true })
    // A site is its own host: another name of the same domain is not it
    await exclude('orbit-cloud.com', 'button')
    expect(await report(h, 'https://accounts.orbit-cloud.com/other', fields)).toEqual({
      buttons: true,
      listOnFocus: true,
    })
    await exclude('accounts.orbit-cloud.com', 'button')
    expect(await report(h, orbit, fields)).toEqual({ buttons: false, listOnFocus: false })
  })
})
