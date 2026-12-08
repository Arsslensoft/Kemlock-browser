// Sends and logins in the background: "Send the password" (the popup asks the background to hold a login's password for the Sends tab, which
// takes it once under a token, as a note's text), the link's QR code, and the list kept for a server out of reach.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoginView } from '../shared/api'
import type { SendDraft, SendResult, SendsListing } from '../shared/sends'
import type { QrModules } from '../shared/transfer'
import { content, harness, menuFrame, popup, setup, useClock, type Harness } from './test/harness'

const sendsTab = {
  id: 'kemlockid',
  url: 'chrome-extension://kemlockid/src/sends/index.html',
  origin: 'chrome-extension://kemlockid',
}

let h: Harness
beforeEach(async () => {
  useClock()
  h = await harness({ unlocked: true })
})
afterEach(() => {
  vi.useRealTimers()
  h.done()
})

const syncsWithKemlock = () => {
  h.core.disk.sync = { place: 'kemlock', server: 'https://kem.example', running: false }
}
const makeLogin = (name: string, password = 'Hunter2-hunter2', username = 'sam@example.com') =>
  h.ok<LoginView>({
    kind: 'saveLogin',
    id: null,
    input: { name, username, password, websites: ['orbit-cloud.com'] },
  })
const fromLogin = (id: string) =>
  h.ok<SendResult<{ token: string }>>({ kind: 'sendFromLogin', id }, popup)
const take = (token: string) => h.ok<SendDraft | null>({ kind: 'sendTakeDraft', token }, sendsTab)

describe('Send the password', () => {
  it('is the popup’s to ask, and no other page’s, menu frame’s or web page’s', async () => {
    syncsWithKemlock()
    const login = await makeLogin('Orbit Cloud')
    for (const sender of [sendsTab, setup, menuFrame, content('https://evil.example/')])
      expect(await h.send({ kind: 'sendFromLogin', id: login.id }, sender)).toEqual({
        ok: false,
        error: 'refused',
      })
  })

  it('names the place the vault syncs with instead, and holds nothing, where Sends are not', async () => {
    const login = await makeLogin('Orbit Cloud')
    expect(await fromLogin(login.id)).toEqual({ ok: false, problem: 'noSync', place: null })
    h.core.disk.sync = { place: 'webdav', server: 'https://dav.example', running: false }
    expect(await fromLogin(login.id)).toEqual({ ok: false, problem: 'noSync', place: 'webdav' })
  })

  it('answers a token and never the password, and the Sends tab takes the login’s name and password once', async () => {
    syncsWithKemlock()
    const login = await makeLogin('Orbit Cloud', 'Correct-Horse-9')
    const made = await fromLogin(login.id)
    expect(made.ok).toBe(true)
    expect(JSON.stringify(made)).not.toContain('Correct-Horse')
    if (!made.ok) return
    expect(await take(made.value.token)).toEqual({ name: 'Orbit Cloud', text: 'Correct-Horse-9' })
    // Once: the next ask, with this token or another, finds nothing
    expect(await take(made.value.token)).toBeNull()
  })

  it('names the Send after the username when the login has no name', async () => {
    syncsWithKemlock()
    const login = await makeLogin('', 'Hunter2-hunter2', 'sam@example.com')
    const made = await fromLogin(login.id)
    if (!made.ok) throw new Error('refused')
    expect(await take(made.value.token)).toEqual({
      name: 'sam@example.com',
      text: 'Hunter2-hunter2',
    })
  })

  it('has no Send to make of a login without a password', async () => {
    syncsWithKemlock()
    const login = await makeLogin('Orbit Cloud', '')
    expect(await fromLogin(login.id)).toEqual({ ok: false, problem: 'invalid', reason: 'noText' })
  })

  it('refuses a password a space hides, as Show and Copy do, and holds nothing', async () => {
    syncsWithKemlock()
    const login = await makeLogin('Orbit Cloud', 'Correct-Horse-9')
    const core = h.core as unknown as { hiddenLoginIds: () => Promise<string[]> }
    core.hiddenLoginIds = async () => [login.id]
    expect(await h.send({ kind: 'sendFromLogin', id: login.id }, popup)).toEqual({
      ok: false,
      error: 'refused',
    })
  })

  it('is kept two minutes, and let go of when the vault locks', async () => {
    syncsWithKemlock()
    const login = await makeLogin('Orbit Cloud')
    const kept = await fromLogin(login.id)
    const locked = await fromLogin(login.id)
    if (!kept.ok || !locked.ok) throw new Error('refused')
    await h.ok({ kind: 'lock' }, popup)
    await h.ok({ kind: 'unlock', password: 'correct horse' }, popup)
    expect(await take(locked.value.token)).toBeNull()
    await vi.advanceTimersByTimeAsync(2 * 60_000 + 1000)
    expect(await take(kept.value.token)).toBeNull()
  })

  it('says a login that is not there is not there', async () => {
    syncsWithKemlock()
    expect(await h.send({ kind: 'sendFromLogin', id: 'nope' }, popup)).toMatchObject({ ok: false })
  })
})

describe('the QR code of a Send’s link', () => {
  const planted = () => {
    h.core.sends.plant({ name: 'Wi-Fi', text: 'on the fridge' })
    return h.core.sends.sends[0]!.id
  }
  const qr = (id: string, sender = popup) =>
    h.send({ kind: 'sendQr', id }, sender) as Promise<{
      ok: boolean
      value?: SendResult<QrModules>
      error?: string
    }>

  it('is the popup’s to ask, and gives modules and no text of the link', async () => {
    syncsWithKemlock()
    const id = planted()
    const answer = await h.ok<SendResult<QrModules>>({ kind: 'sendQr', id }, popup)
    expect(answer.ok).toBe(true)
    if (!answer.ok) return
    expect(answer.value.modules).toHaveLength(answer.value.size * answer.value.size)
    expect(answer.value.modules).toMatch(/^[01]+$/)
    const key = h.core.sends.sends[0]!.key
    expect(JSON.stringify(answer)).not.toContain(key)
    for (const sender of [sendsTab, setup, menuFrame, content('https://evil.example/')])
      expect(await qr(id, sender as typeof popup)).toEqual({ ok: false, error: 'refused' })
  })

  it('names the place the vault syncs with instead where Sends are not, and says no Send is not there', async () => {
    const id = planted()
    expect(await h.ok<SendResult<QrModules>>({ kind: 'sendQr', id }, popup)).toEqual({
      ok: false,
      problem: 'noSync',
      place: null,
    })
    syncsWithKemlock()
    expect(await h.ok<SendResult<QrModules>>({ kind: 'sendQr', id: 'nope' }, popup)).toEqual({
      ok: false,
      problem: 'notFound',
    })
  })
})

describe('the list when the server can’t be reached', () => {
  const list = () => h.ok<SendResult<SendsListing>>({ kind: 'sends' }, popup)

  it('is the list as it was last read, marked with when, and nothing else works', async () => {
    syncsWithKemlock()
    h.core.sends.plant({ name: 'Wi-Fi', text: 'on the fridge' })
    const first = await list()
    expect(first).toMatchObject({ ok: true, value: { available: true } })
    expect(JSON.stringify(first)).not.toContain('offline')

    h.core.sends.reachable = false
    const offline = await list()
    if (!offline.ok || !offline.value.available) throw new Error('not listed')
    expect(offline.value.sends.map((send) => send.name)).toEqual(['Wi-Fi'])
    expect(offline.value.offline).toEqual({ at: expect.any(Number) })

    const id = offline.value.sends[0]!.id
    for (const request of [
      { kind: 'sendGet', id },
      { kind: 'sendCopyLink', id },
      { kind: 'sendQr', id },
      { kind: 'sendDelete', id },
      { kind: 'sendUpdate', id, patch: { disabled: true } },
    ])
      expect(await h.ok<SendResult<unknown>>(request, popup), request.kind).toEqual({
        ok: false,
        problem: 'network',
      })
  })

  it('says it can’t be reached when no list was read before', async () => {
    syncsWithKemlock()
    h.core.sends.reachable = false
    expect(await list()).toEqual({ ok: false, problem: 'network' })
  })

  it('does not bring a Send that was deleted back', async () => {
    syncsWithKemlock()
    h.core.sends.plant({ name: 'Wi-Fi', text: 'a' })
    h.core.sends.plant({ name: 'Router', text: 'b' })
    const read = await list()
    if (!read.ok || !read.value.available) throw new Error('not listed')
    const gone = read.value.sends.find((send) => send.name === 'Wi-Fi')!
    await h.ok({ kind: 'sendDelete', id: gone.id }, popup)
    h.core.sends.reachable = false
    const offline = await list()
    if (!offline.ok || !offline.value.available) throw new Error('not listed')
    expect(offline.value.sends.map((send) => send.name)).toEqual(['Router'])
  })
})
