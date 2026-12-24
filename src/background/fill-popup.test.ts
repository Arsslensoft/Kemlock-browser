// The popup's Fill into frames and http pages (what it asks first, and what a confirmed fill reaches) and the opt-in fill on page load.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CardView, LoginView } from '../shared/api'
import type { FillPlan } from '../shared/fill-api'
import {
  content,
  harness,
  menuFrame,
  popup,
  setup,
  until,
  useClock,
  type Harness,
} from './test/harness'

const originOf = (address: string) => new URL(address).origin
const orbit = 'https://accounts.orbit-cloud.com/sign-in'
const plain = 'http://accounts.orbit-cloud.com/sign-in'
const frameUrl = 'https://auth.orbit-cloud.com/embedded'
const lookAlike = 'https://orbit-c1oud.com/sign-in'
const elsewhere = 'https://example.org/login'
const shop = 'https://js.paymentcloud.example/card'
const loginFields = [
  { id: 'u', kind: 'username' },
  { id: 'p', kind: 'password' },
]
const cardFields = [
  { id: 'n', kind: 'card', part: 'cardNumber', group: '1' },
  { id: 'c', kind: 'card', part: 'cardCsc', group: '1' },
]

let h: Harness
beforeEach(async () => {
  useClock()
  h = await harness({ unlocked: true })
  h.mock.tabs.set(7, { id: 7, url: orbit, active: true, windowId: 1 })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  h.done()
})

/** A frame reports its fields; the tab is on the top frame's address, as the browser has it. */
const report = (url: string, fields: object[], frameId = 0, documentId?: string) => {
  if (frameId === 0) {
    const tab = h.mock.tabs.get(7)
    h.mock.tabs.set(7, { id: 7, active: true, windowId: 1, ...tab, url })
  }
  return h.ok({ kind: 'fields', fields }, content(url, 7, frameId, documentId))
}
const loginId = async () => (await h.ok<LoginView[]>({ kind: 'logins' }))[0]!.id
const fills = () =>
  h.mock.sentToTabs
    .filter((sent) => (sent.message as { kind: string }).kind === 'fill')
    .map((sent) => ({
      ...(sent.message as { fieldId: string; value: string; origin: string }),
      frameId: sent.options?.frameId,
      documentId: (sent.options as { documentId?: string } | undefined)?.documentId,
    }))
const plan = (item: object) => h.ok<FillPlan>({ kind: 'fillPlan', tabId: 7, ...item }, popup)

describe('what the popup asks before it fills', () => {
  it('asks nothing for the login of a https page’s own form', async () => {
    await report(orbit, loginFields)
    expect(await plan({ loginId: await loginId() })).toEqual({ confirm: null })
    await h.ok({ kind: 'fill', tabId: 7, loginId: await loginId() }, popup)
    expect(
      fills()
        .map((fill) => fill.fieldId)
        .sort(),
    ).toEqual(['p', 'u'])
  })

  it('asks nothing when the page has no form to fill', async () => {
    const id = await loginId()
    // The plan waits a while for the page's frames to report: the clock is the test's
    const asked = plan({ loginId: id })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await asked).toEqual({ confirm: null })
  })

  it('names an http page, and fills it only once the person confirmed it', async () => {
    await report(plain, loginFields)
    const id = await loginId()
    expect(await plan({ loginId: id })).toEqual({
      confirm: { origin: 'http://accounts.orbit-cloud.com', frameId: 0, reason: 'insecure' },
    })
    // The popup's own Fill refuses it and says why, with no word from the person
    expect(await h.send({ kind: 'fill', tabId: 7, loginId: id }, popup)).toEqual({
      ok: false,
      error: 'insecure',
    })
    expect(fills()).toEqual([])
    await h.ok(
      {
        kind: 'fill',
        tabId: 7,
        loginId: id,
        frameId: 0,
        confirmed: true,
        shownOrigin: originOf(plain),
      },
      popup,
    )
    expect(fills().find((fill) => fill.fieldId === 'p')?.value).toBe('Orbit-Cloud-7731!')
  })

  it('holds the code of an http page to the same word', async () => {
    await report(plain, [{ id: 'c', kind: 'code' }])
    const code = (await h.ok<{ id: string }[]>({ kind: 'codes' }))[0]!.id
    expect(await plan({ codeId: code })).toMatchObject({ confirm: { reason: 'insecure' } })
    expect(await h.send({ kind: 'fill', tabId: 7, codeId: code }, popup)).toEqual({
      ok: false,
      error: 'insecure',
    })
    await h.ok(
      {
        kind: 'fill',
        tabId: 7,
        codeId: code,
        frameId: 0,
        confirmed: true,
        shownOrigin: originOf(plain),
      },
      popup,
    )
    expect(fills()).toHaveLength(1)
  })

  it('fills the frame that holds the login form, with no question when it is the login’s site over https', async () => {
    await report(orbit, [])
    await report(frameUrl, loginFields, 3, 'doc-frame')
    const id = await loginId()
    expect(await plan({ loginId: id })).toEqual({ confirm: null })
    await h.ok({ kind: 'fill', tabId: 7, loginId: id }, popup)
    expect(
      fills()
        .map((fill) => fill.fieldId)
        .sort(),
    ).toEqual(['p', 'u'])
    expect(fills().every((fill) => fill.origin === 'https://auth.orbit-cloud.com')).toBe(true)
  })

  /** The top frame's answers: which iframe it is, and whether the page draws it in plain view. */
  const topSees = (ok: boolean) => {
    h.mock.tabReply = (sent) => {
      const { kind } = sent.message as { kind: string }
      return kind === 'frameIndex' ? { at: 0 } : kind === 'frameVisible' ? { ok } : undefined
    }
  }

  it('names a look-alike frame, and fills nothing there without the word', async () => {
    await report(orbit, [])
    await report(lookAlike, loginFields, 3)
    const id = await loginId()
    expect(await plan({ loginId: id })).toEqual({
      confirm: {
        origin: 'https://orbit-c1oud.com',
        frameId: 3,
        reason: 'lookAlike',
        lookAlikeOf: 'orbit-cloud.com',
      },
    })
    expect(await h.send({ kind: 'fill', tabId: 7, loginId: id }, popup)).toEqual({
      ok: false,
      error: 'noMatch',
    })
    expect(fills()).toEqual([])
    // The word is not enough for a frame the page fades or covers
    topSees(false)
    expect(
      await h.send(
        {
          kind: 'fill',
          tabId: 7,
          loginId: id,
          frameId: 3,
          confirmed: true,
          shownOrigin: originOf(lookAlike),
        },
        popup,
      ),
    ).toEqual({ ok: false, error: 'unverified' })
    expect(fills()).toEqual([])
    topSees(true)
    await h.ok(
      {
        kind: 'fill',
        tabId: 7,
        loginId: id,
        frameId: 3,
        confirmed: true,
        shownOrigin: originOf(lookAlike),
      },
      popup,
    )
    expect(fills().every((fill) => fill.origin === 'https://orbit-c1oud.com')).toBe(true)
    expect(fills()).toHaveLength(2)
  })

  it('asks nothing when an offered https frame holds the form, whatever other frames are', async () => {
    await report(orbit, loginFields)
    await report(lookAlike, loginFields, 3)
    await report(plain.replace('accounts.orbit-cloud.com', 'ads.example.net'), loginFields, 4)
    const id = await loginId()
    expect(await plan({ loginId: id })).toEqual({ confirm: null })
    await h.ok({ kind: 'fill', tabId: 7, loginId: id }, popup)
    expect(new Set(fills().map((fill) => fill.origin))).toEqual(
      new Set(['https://accounts.orbit-cloud.com']),
    )
  })

  it('names another site than the login’s', async () => {
    await report(elsewhere, loginFields)
    expect(await plan({ loginId: await loginId() })).toMatchObject({
      confirm: { origin: 'https://example.org', reason: 'site' },
    })
  })

  it('counts a sign-in newPassword field in the fill plan', async () => {
    await report(plain, [{ id: 'p', kind: 'newPassword', signIn: true }])
    expect(await plan({ loginId: await loginId() })).toEqual({
      confirm: { origin: 'http://accounts.orbit-cloud.com', frameId: 0, reason: 'insecure' },
    })
    await report(plain, [{ id: 'p', kind: 'newPassword' }])
    expect(await plan({ loginId: await loginId() })).toEqual({ confirm: null })
  })

  it('fills only the frame the person was shown', async () => {
    await report(orbit, loginFields)
    await report(lookAlike, loginFields, 3)
    const id = await loginId()
    topSees(true)
    await h.ok(
      {
        kind: 'fill',
        tabId: 7,
        loginId: id,
        frameId: 3,
        confirmed: true,
        shownOrigin: originOf(lookAlike),
      },
      popup,
    )
    expect(new Set(fills().map((fill) => fill.origin))).toEqual(
      new Set(['https://orbit-c1oud.com']),
    )
  })

  it('names a frame inside the page for a card, and fills it after the word and the top frame’s sight of it', async () => {
    const card = (
      await h.ok<CardView>({
        kind: 'saveCard',
        id: null,
        input: { name: 'Visa', number: '4111 1111 1111 1111', code: '123' },
      })
    ).id
    await report(orbit, [])
    await report(shop, cardFields, 3)
    expect(await plan({ cardId: card })).toEqual({
      confirm: { origin: 'https://js.paymentcloud.example', frameId: 3, reason: 'frame' },
    })
    expect(await h.send({ kind: 'fill', tabId: 7, cardId: card }, popup)).toEqual({
      ok: false,
      error: 'confirm',
    })
    h.mock.tabReply = (sent) => {
      const { kind } = sent.message as { kind: string }
      return kind === 'frameIndex' ? { at: 0 } : kind === 'frameVisible' ? { ok: true } : undefined
    }
    await h.ok(
      {
        kind: 'fill',
        tabId: 7,
        cardId: card,
        frameId: 3,
        confirmed: true,
        shownOrigin: originOf(shop),
      },
      popup,
    )
    expect(
      fills()
        .map((fill) => fill.fieldId)
        .sort(),
    ).toEqual(['c', 'n'])
  })

  it('still refuses a confirmed card fill the top frame will not vouch for', async () => {
    const card = (
      await h.ok<CardView>({
        kind: 'saveCard',
        id: null,
        input: { name: 'Visa', number: '4111111111111111' },
      })
    ).id
    await report(shop, cardFields, 3)
    // The frames answer a ping; the top frame will not vouch
    h.mock.tabReply = (sent) => ({ ok: (sent.message as { kind: string }).kind === 'ping' })
    expect(
      await h.send(
        {
          kind: 'fill',
          tabId: 7,
          cardId: card,
          frameId: 3,
          confirmed: true,
          shownOrigin: originOf(shop),
        },
        popup,
      ),
    ).toEqual({ ok: false, error: 'unverified' })
    expect(fills()).toEqual([])
  })

  it('fills nothing when the frame left the address the person said yes to', async () => {
    await report(plain, loginFields)
    const id = await loginId()
    const yes = { kind: 'fill', tabId: 7, loginId: id, frameId: 0, confirmed: true }
    await report(elsewhere, loginFields)
    expect(await h.send({ ...yes, shownOrigin: originOf(plain) }, popup)).toEqual({
      ok: false,
      error: 'moved',
    })
    // A confirmation that names no address confirms nothing
    expect(await h.send(yes, popup)).toEqual({ ok: false, error: 'noMatch' })
    expect(fills()).toEqual([])
  })

  it('takes the word only from the popup, never from a page of a site or the menu frame', async () => {
    await report(plain, loginFields)
    const id = await loginId()
    const args = {
      kind: 'fill',
      tabId: 7,
      loginId: id,
      frameId: 0,
      confirmed: true,
      shownOrigin: originOf(plain),
    }
    expect(await h.send(args, content(plain))).toMatchObject({ ok: false })
    expect(await h.send(args, menuFrame)).toMatchObject({ ok: false })
    expect(await h.send({ kind: 'fillPlan', tabId: 7, loginId: id }, setup)).toEqual({
      ok: false,
      error: 'refused',
    })
    expect(await h.send({ kind: 'fillPlan', tabId: 7, loginId: id }, content(plain))).toEqual({
      ok: false,
      error: 'refused',
    })
    expect(fills()).toEqual([])
  })

  it('does not take the popup’s word for the menu’s: picked still comes from the menu only', async () => {
    await report(plain, loginFields)
    const id = await loginId()
    expect(
      await h.send({ kind: 'fill', tabId: 7, loginId: id, frameId: 0, picked: true }, popup),
    ).toEqual({ ok: false, error: 'insecure' })
  })

  it('refuses a plan while the vault is locked', async () => {
    await h.ok({ kind: 'lock' })
    expect(await h.send({ kind: 'fillPlan', tabId: 7, loginId: 'x' }, popup)).toEqual({
      ok: false,
      error: 'locked',
    })
  })
})

describe('a login’s custom fields', () => {
  it('follow the login into the frame it filled, by name', async () => {
    const id = await loginId()
    await h.ok({
      kind: 'saveLogin',
      id,
      input: {
        name: 'Orbit Cloud',
        username: 'sam@example.com',
        password: 'Orbit-Cloud-7731!',
        websites: ['orbit-cloud.com'],
        fields: [
          { name: 'Customer number', kind: 'text', value: '0042' },
          { name: 'Memorable word', kind: 'hidden', value: 'tangerine' },
          { name: 'Remember me', kind: 'boolean', value: 'true' },
        ],
      },
    })
    await report(orbit, loginFields)
    await h.ok({ kind: 'fill', tabId: 7, loginId: id }, popup)
    const sent = h.mock.sentToTabs.find(
      (entry) => (entry.message as { kind: string }).kind === 'fillCustom',
    )
    expect(sent?.message).toMatchObject({
      kind: 'fillCustom',
      origin: 'https://accounts.orbit-cloud.com',
      fields: [
        { name: 'Customer number', value: '0042' },
        { name: 'Memorable word', value: 'tangerine' },
      ],
    })
  })

  it('are left to a site the login is offered for, and hidden ones to the whole-form fill', async () => {
    const id = await loginId()
    await h.ok({
      kind: 'saveLogin',
      id,
      input: {
        name: 'Orbit Cloud',
        username: 'sam@example.com',
        password: 'Orbit-Cloud-7731!',
        websites: ['orbit-cloud.com'],
        fields: [
          { name: 'Customer number', kind: 'text', value: '0042' },
          { name: 'Memorable word', kind: 'hidden', value: 'tangerine' },
        ],
      },
    })
    const customs = () =>
      h.mock.sentToTabs.filter((entry) => (entry.message as { kind: string }).kind === 'fillCustom')
    // A pick of the person's on another site gets the username and password only
    await report(elsewhere, loginFields)
    await h.ok(
      {
        kind: 'fill',
        tabId: 7,
        loginId: id,
        frameId: 0,
        confirmed: true,
        shownOrigin: originOf(elsewhere),
      },
      popup,
    )
    expect(customs()).toEqual([])
    // One field the person named takes no hidden custom field
    h.mock.sentToTabs.length = 0
    await report(orbit, loginFields)
    await h.ok({ kind: 'fill', tabId: 7, loginId: id, frameId: 0, fieldId: 'u' }, popup)
    expect(customs().map((entry) => (entry.message as { fields: object[] }).fields)).toEqual([
      [{ name: 'Customer number', value: '0042' }],
    ])
  })

  it('send nothing when the login has none', async () => {
    await report(orbit, loginFields)
    await h.ok({ kind: 'fill', tabId: 7, loginId: await loginId() }, popup)
    expect(
      h.mock.sentToTabs.some((entry) => (entry.message as { kind: string }).kind === 'fillCustom'),
    ).toBe(false)
  })
})

describe('fill on page load', () => {
  const on = () => h.ok({ kind: 'saveSettings', settings: { fillOnLoad: true } })
  const waits = () => until(() => false, 150)

  it('is off until it is turned on', async () => {
    expect(
      (await h.ok<{ fillOnLoad?: boolean }>({ kind: 'saveSettings', settings: {} })).fillOnLoad,
    ).not.toBe(true)
    await report(orbit, loginFields)
    await waits()
    expect(fills()).toEqual([])
  })

  it('fills the one login a https page’s top frame matches', async () => {
    await on()
    await report(orbit, loginFields)
    await until(() => fills().length === 2)
    expect(fills().find((fill) => fill.fieldId === 'u')?.value).toBe('sam@example.com')
    expect(fills().find((fill) => fill.fieldId === 'p')?.value).toBe('Orbit-Cloud-7731!')
  })

  it('puts no hidden custom field on the page', async () => {
    await h.ok({
      kind: 'saveLogin',
      id: await loginId(),
      input: {
        name: 'Orbit Cloud',
        username: 'sam@example.com',
        password: 'Orbit-Cloud-7731!',
        websites: ['orbit-cloud.com'],
        fields: [
          { name: 'Customer number', kind: 'text', value: '0042' },
          { name: 'Memorable word', kind: 'hidden', value: 'tangerine' },
        ],
      },
    })
    await on()
    await report(orbit, loginFields)
    await until(() => fills().length === 2)
    await until(() =>
      h.mock.sentToTabs.some((entry) => (entry.message as { kind: string }).kind === 'fillCustom'),
    )
    const sent = h.mock.sentToTabs.find(
      (entry) => (entry.message as { kind: string }).kind === 'fillCustom',
    )
    expect((sent?.message as { fields: object[] }).fields).toEqual([
      { name: 'Customer number', value: '0042' },
    ])
  })

  it('fills once for a page, again for another', async () => {
    await on()
    await report(orbit, loginFields, 0, 'doc-a')
    await until(() => fills().length === 2)
    await report(orbit, loginFields, 0, 'doc-a')
    await waits()
    expect(fills()).toHaveLength(2)
    await report(orbit, loginFields, 0, 'doc-b')
    await until(() => fills().length === 4)
  })

  it.each([
    ['an http page', plain, 0],
    ['a frame inside the page', frameUrl, 3],
    ['a look-alike address', lookAlike, 0],
    ['a site the vault has no login for', elsewhere, 0],
  ] as const)('does not fill %s', async (_name, url, frame) => {
    await on()
    await report(url, loginFields, frame)
    await waits()
    expect(fills()).toEqual([])
  })

  it('does not fill a page that has two logins for it', async () => {
    await h.ok({
      kind: 'saveLogin',
      id: null,
      input: {
        name: 'Second',
        username: 'b',
        password: 'Another-Pass-9',
        websites: ['orbit-cloud.com'],
      },
    })
    await on()
    await report(orbit, loginFields)
    await waits()
    expect(fills()).toEqual([])
  })

  it('does not fill again the page a single-page site kept when its address changed (a report the background asked for)', async () => {
    await on()
    await report(orbit, loginFields)
    await until(() => fills().length === 2)
    h.mock.sentToTabs.length = 0
    await h.bg.onTabUpdated(7, { status: 'loading', url: `${orbit}?step=2` })
    await h.ok({ kind: 'fields', fields: loginFields, asked: true }, content(orbit))
    await waits()
    expect(fills()).toEqual([])
  })

  it('does not fill the same document again after its address changed, whatever reports it next (KB-11)', async () => {
    await on()
    await report(orbit, loginFields, 0, 'doc-a')
    await until(() => fills().length === 2)
    h.mock.sentToTabs.length = 0
    await h.bg.onTabUpdated(7, { status: 'loading', url: `${orbit}?step=2` })
    // A change in the page's own markup, which a page can make as often as it likes
    await report(`${orbit}?step=2`, [...loginFields, { id: 'x', kind: 'username' }], 0, 'doc-a')
    await h.ok({ kind: 'fields', fields: loginFields }, content(`${orbit}?step=3`, 7, 0, 'doc-a'))
    await waits()
    expect(fills()).toEqual([])
    // A new document of the tab is a new page
    await report(orbit, loginFields, 0, 'doc-b')
    await until(() => fills().length === 2)
  })

  it('does not fill the same document again after the background worker restarts', async () => {
    await on()
    await report(orbit, loginFields, 0, 'doc-a')
    await until(() => fills().length === 2)
    h.mock.sentToTabs.length = 0
    // A stopped worker wakes with empty in-memory state but keeps storage.session
    h = await h.restart()
    expect((await h.core.state()).unlocked).toBe(true)
    await report(orbit, loginFields, 0, 'doc-a')
    await waits()
    expect(fills()).toEqual([])
    // A new document still fills once, and closing the tab clears its remembered documents
    await report(orbit, loginFields, 0, 'doc-b')
    await until(() => fills().length === 2)
    expect(fills()).toHaveLength(2)
    await h.bg.onTabRemoved(7)
    h.mock.sentToTabs.length = 0
    h = await h.restart()
    await report(orbit, loginFields, 0, 'doc-a')
    await until(() => fills().length === 2)
    expect(fills()).toHaveLength(2)
  })

  it('does not fill a sign-up, a code form, or a page with no password field', async () => {
    await on()
    await report(orbit, [
      { id: 'u', kind: 'username' },
      { id: 'n', kind: 'newPassword' },
    ])
    await report(orbit, [{ id: 'c', kind: 'code' }], 0, 'doc-b')
    await report(orbit, [{ id: 'u', kind: 'username' }], 0, 'doc-c')
    await waits()
    expect(fills()).toEqual([])
  })

  it.each(['save', 'button', 'passkeys'] as const)(
    'does not fill a site the person excluded for %s',
    async (what) => {
      await on()
      await h.ok({ kind: 'excludeSite', host: 'accounts.orbit-cloud.com', what })
      await report(orbit, loginFields)
      await waits()
      expect(fills()).toEqual([])
    },
  )

  it('does not fill a tab behind another, or a locked vault', async () => {
    await on()
    h.mock.tabs.set(7, { id: 7, url: orbit, active: false, windowId: 1 })
    await report(orbit, loginFields)
    await waits()
    expect(fills()).toEqual([])
    h.mock.tabs.set(7, { id: 7, url: orbit, active: true, windowId: 1 })
    await h.ok({ kind: 'lock' })
    await report(orbit, loginFields, 0, 'doc-b')
    await waits()
    expect(fills()).toEqual([])
  })

  it('is a setting the vault keeps, and the popup alone changes', async () => {
    expect(
      await h.send({ kind: 'saveSettings', settings: { fillOnLoad: true } }, content(orbit)),
    ).toEqual({
      ok: false,
      error: 'refused',
    })
    expect(
      (
        await h.ok<{ fillOnLoad?: boolean }>({
          kind: 'saveSettings',
          settings: { fillOnLoad: true },
        })
      ).fillOnLoad,
    ).toBe(true)
  })
})

describe('a pick in one field fills its form', () => {
  const two = [
    { id: 'u1', kind: 'username', form: 'g1' },
    { id: 'p1', kind: 'password', form: 'g1' },
    { id: 'u2', kind: 'username', form: 'g2' },
    { id: 'p2', kind: 'newPassword', form: 'g2' },
  ]
  const pick = async (fieldId: string | undefined) => {
    h.mock.sentToTabs.length = 0
    await h.ok({ kind: 'fill', tabId: 7, loginId: await loginId(), frameId: 0, fieldId }, popup)
    return fills()
      .map((fill) => fill.fieldId)
      .sort()
  }

  it('puts the username and password of the form the field is in, not the frame’s first', async () => {
    await report(orbit, two)
    expect(await pick('p2')).toEqual(['p2', 'u2'])
    // A sign-up form's new password is only ever put in when the person names it: its username alone otherwise, as before
    expect(await pick('u2')).toEqual(['u2'])
    expect(await pick('u1')).toEqual(['p1', 'u1'])
    expect(await pick('p1')).toEqual(['p1', 'u1'])
  })

  it('puts the password into a form’s only password field that a sign-in calls new, and into no other new password', async () => {
    await report(orbit, [
      { id: 'u', kind: 'username', form: 'g1' },
      { id: 'p', kind: 'newPassword', form: 'g1', signIn: true },
    ])
    expect(await pick('u')).toEqual(['p', 'u'])
    expect(await pick(undefined)).toEqual(['p', 'u'])
    expect(await pick('p')).toEqual(['p', 'u'])
    // A sign-up's new password and its confirmation carry no such flag
    await report(orbit, [
      { id: 'u', kind: 'username', form: 'g1' },
      { id: 'p', kind: 'newPassword', form: 'g1' },
      { id: 'c', kind: 'newPassword', form: 'g1' },
    ])
    expect(await pick('u')).toEqual(['u'])
    // Another form's flagged field is not borrowed
    await report(orbit, [
      { id: 'u', kind: 'username', form: 'g1' },
      { id: 'p', kind: 'newPassword', form: 'g2', signIn: true },
    ])
    expect(await pick('u')).toEqual(['u'])
    // A password that is called so wins over the flagged one
    await report(orbit, [
      { id: 'u', kind: 'username', form: 'g1' },
      { id: 'p', kind: 'password', form: 'g1' },
      { id: 'n', kind: 'newPassword', form: 'g1', signIn: true },
    ])
    expect(await pick('u')).toEqual(['p', 'u'])
  })

  it('puts the username alone when its form has no password: a sign-in’s first step', async () => {
    await report(orbit, [
      { id: 'u', kind: 'username', form: 'g1' },
      { id: 'p', kind: 'password', form: 'g2' },
    ])
    expect(await pick('u')).toEqual(['u'])
    // The password's own form has no username
    expect(await pick('p')).toEqual(['p'])
    await report(orbit, [{ id: 'u', kind: 'username', form: 'g1' }])
    expect(await pick('u')).toEqual(['u'])
  })

  it('takes the one field in no form when the field’s form has none of that kind, never another form’s', async () => {
    // A username in a web component beside a password in the page's form, as one login each
    await report(orbit, [
      { id: 'u', kind: 'username' },
      { id: 'p', kind: 'password', form: 'g1' },
    ])
    expect(await pick('p')).toEqual(['p', 'u'])
    expect(await pick('u')).toEqual(['p', 'u'])
    // And the other way about: a form's username, a password in no form
    await report(orbit, [
      { id: 'u', kind: 'username', form: 'g1' },
      { id: 'p', kind: 'password' },
    ])
    expect(await pick('u')).toEqual(['p', 'u'])
    expect(await pick('p')).toEqual(['p', 'u'])
    // A form of its own is not borrowed from
    await report(orbit, [
      { id: 'u', kind: 'username', form: 'g1' },
      { id: 'p', kind: 'password', form: 'g2' },
    ])
    expect(await pick('p')).toEqual(['p'])
  })

  it('puts the frame’s first of each for a field in no form, or when no field is named', async () => {
    await report(orbit, [
      { id: 'u1', kind: 'username', form: 'g1' },
      { id: 'u2', kind: 'username' },
      { id: 'p2', kind: 'password' },
    ])
    expect(await pick('u2')).toEqual(['p2', 'u2'])
    expect(await pick('p2')).toEqual(['p2', 'u1'])
    expect(await pick(undefined)).toEqual(['p2', 'u1'])
    await report(orbit, loginFields)
    expect(await pick('u')).toEqual(['p', 'u'])
  })
})
