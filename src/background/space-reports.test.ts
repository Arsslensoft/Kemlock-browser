// The space reports' requests of the background, over the fake core (src/background/core/fake-space-reports.ts): who may run a space's
// report, the findings grouped by site with the critical sites first, passwords a grant hides, the critical sites under optimistic
// concurrency (a stale revision is read again and the same change applied), the change-password requests with their banner and their
// two ways to clear, and the requests a content script or the in-page menu may not make.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoginView } from '../shared/api'
import type {
  CriticalSiteResult,
  PasswordChangeRequest,
  SpaceReport,
  SpaceReportSpace,
} from '../shared/reports-api'
import type { StoredLogin } from './core/fake'
import type { FakeGrant, FakeSpace } from './core/fake-space-reports'
import { content, harness, menuFrame, start, useClock, type Harness } from './test/harness'

let h: Harness
beforeEach(async () => {
  useClock()
  h = await harness({ unlocked: true })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  h.done()
})

const now = Math.floor(start / 1000)

/** A login of the fake's: in a space, in a collection of it. */
const sharedLogin = (
  id: string,
  name: string,
  websites: string[],
  collection: string,
  over: Partial<StoredLogin> = {},
): StoredLogin => ({
  id,
  name,
  username: 'sam',
  password: 'abc',
  websites,
  tags: [],
  order: 10,
  previous: [],
  ignored: false,
  space: 'space-1',
  collection,
  ...over,
})

/** A space of the fake with two logins: "Bank" in finance (http://, a weak password) and "Docs" in everyone (the same password). */
function team(over: Partial<FakeSpace> = {}, logins: StoredLogin[] = []): FakeSpace {
  const space: FakeSpace = {
    id: 'space-1',
    name: 'Team',
    role: 'owner',
    grants: {},
    criticalSites: [],
    revision: 0,
    requests: [],
    ...over,
  }
  const disk = h.core.disk
  ;(disk.reports ??= {}).spaces = [space]
  disk.logins.push(
    sharedLogin('sp-fin', 'Bank', ['http://bank.com/login'], 'finance'),
    sharedLogin('sp-all', 'Docs', ['other.com'], 'everyone'),
    ...logins,
  )
  return space
}

const spaces = () => h.ok<SpaceReportSpace[]>({ kind: 'spaceReportSpaces' })
const report = () => h.ok<SpaceReport>({ kind: 'spaceReport', spaceId: 'space-1' })
const reset = () => h.ok<CriticalSiteResult>({ kind: 'resetCriticalSites', spaceId: 'space-1' })
const critical = (domain: string, on: boolean) =>
  h.ok<CriticalSiteResult>({ kind: 'setCriticalSite', spaceId: 'space-1', domain, critical: on })
const kindsOf = (site: SpaceReport['bySite'][number]) => site.findings.map((f) => f.kind)

describe('who runs a space report', () => {
  it('is an Owner or Admin, or a member who manages a collection, and nobody else', async () => {
    team({ role: 'owner' })
    expect(await spaces()).toEqual([
      { id: 'space-1', name: 'Team', role: 'owner', canMarkCritical: true },
    ])
    team({ role: 'admin' })
    expect(await spaces()).toMatchObject([{ role: 'admin', canMarkCritical: true }])
    team({ role: 'member', grants: { finance: 'manage' } })
    expect(await spaces()).toMatchObject([{ role: 'member', canMarkCritical: false }])
  })

  it('shows a member who may only edit or view nothing, and refuses them the report and a request', async () => {
    const variants: Record<string, FakeGrant>[] = [{ everyone: 'edit' }, { finance: 'view' }]
    for (const grants of variants) {
      team({ role: 'member', grants })
      expect(await spaces()).toEqual([])
      const answer = await h.send({ kind: 'spaceReport', spaceId: 'space-1' })
      expect(answer).toEqual({ ok: false, error: 'space_notManager' })
      const asked = await h.send({
        kind: 'requestPasswordChange',
        spaceId: 'space-1',
        loginId: 'sp-all',
      })
      expect(asked).toEqual({ ok: false, error: 'space_notManager' })
      h.core.disk.logins = h.core.disk.logins.filter((login) => login.space === undefined)
    }
  })

  it('shows a manager of finance only what finance holds', async () => {
    team({ role: 'member', grants: { finance: 'manage', everyone: 'edit' } })
    const data = await report()
    expect(data.bySite.map((site) => site.domain)).toEqual(['bank.com'])
    expect(Object.keys(data.items)).toEqual(['sp-fin'])
    // The weak password is shared with a login that is out of the report, so nothing is "reused" in it
    expect(kindsOf(data.bySite[0]!)).toEqual(expect.arrayContaining(['weak', 'unsecured']))
    expect(kindsOf(data.bySite[0]!)).not.toContain('reused')
    expect(data.canMarkCritical).toBe(false)
  })
})

describe('the report of a space', () => {
  it('groups the findings by site, each in the group of every site it names, with a score', async () => {
    team({ role: 'owner' })
    const data = await report()
    expect(new Set(data.bySite.map((site) => site.domain))).toEqual(
      new Set(['bank.com', 'other.com']),
    )
    const bank = data.bySite.find((site) => site.domain === 'bank.com')!
    const other = data.bySite.find((site) => site.domain === 'other.com')!
    expect(kindsOf(bank)).toEqual(expect.arrayContaining(['weak', 'reused', 'unsecured']))
    expect(kindsOf(other)).toEqual(expect.arrayContaining(['weak', 'reused']))
    expect(bank.itemIds).toEqual(['sp-fin'])
    // The reused finding names both logins, and is whole in both groups
    expect(bank.findings.find((f) => f.kind === 'reused')!.itemIds).toEqual(['sp-all', 'sp-fin'])
    expect(data.items['sp-fin']).toMatchObject({ kind: 'login', name: 'Bank' })
    expect(data.score).toEqual(expect.any(Number))
    expect(data.links['sp-fin']?.site).toBe('https://bank.com/')
    expect(data.hiddenItems).toBe(0)
  })

  it('puts a group with no site last, and critical sites first', async () => {
    team({ role: 'owner', criticalSites: ['other.com'] }, [
      sharedLogin('sp-none', 'Notes only', [], 'everyone', { password: 'xyz' }),
    ])
    const data = await report()
    expect(data.bySite[0]).toMatchObject({ domain: 'other.com', critical: true })
    expect(data.bySite.at(-1)).toMatchObject({ domain: '', critical: false })
    expect(data.criticalSites).toEqual(['other.com'])
  })

  it('skips the password checks of a login whose password a grant hides, and still checks its site', async () => {
    team({ role: 'admin', grants: { finance: 'view-hide-passwords' } })
    const data = await report()
    const bank = data.bySite.find((site) => site.domain === 'bank.com')!
    expect(kindsOf(bank)).toContain('unsecured')
    expect(kindsOf(bank)).not.toContain('weak')
    expect(kindsOf(bank)).not.toContain('reused')
    expect(data.items['sp-fin']).toMatchObject({ passwordHidden: true })
    expect(data.hiddenItems).toBe(1)
    // An Admin with no grant of everyone is not hidden from: its login is checked as usual
    const other = data.bySite.find((site) => site.domain === 'other.com')!
    expect(kindsOf(other)).toContain('weak')
    expect(data.items['sp-all']?.passwordHidden).toBeUndefined()
  })

  it('does not name the password in anything it answers', async () => {
    team({ role: 'admin', grants: { finance: 'view-hide-passwords' } })
    const text = JSON.stringify(await report())
    expect(text).not.toContain('abc')
  })

  it('is refused for a space the core has not verified', async () => {
    team()
    expect(await h.send({ kind: 'spaceReport', spaceId: 'nowhere' })).toEqual({
      ok: false,
      error: 'space_notChecked',
    })
  })
})

describe('the critical sites', () => {
  it('are marked by an Owner or Admin and put first, and the mark comes off again', async () => {
    const space = team({ role: 'owner' })
    expect(await critical('Bank.com ', true)).toEqual({
      status: 'saved',
      criticalSites: ['bank.com'],
    })
    expect(space.revision).toBe(1)
    const data = await report()
    expect(data.bySite[0]).toMatchObject({ domain: 'bank.com', critical: true })
    expect(await critical('bank.com', false)).toEqual({ status: 'saved', criticalSites: [] })
    expect((await report()).criticalSites).toEqual([])
  })

  it('say nothing was written when they already are what was asked', async () => {
    const space = team({ role: 'admin', criticalSites: ['bank.com'] })
    expect(await critical('bank.com', true)).toEqual({
      status: 'unchanged',
      criticalSites: ['bank.com'],
    })
    expect(await critical('other.com', false)).toMatchObject({ status: 'unchanged' })
    expect(space.puts ?? 0).toBe(0)
  })

  it('are refused to a member who manages a collection, who sees them but may not write them', async () => {
    const space = team({
      role: 'member',
      grants: { finance: 'manage' },
      criticalSites: ['bank.com'],
    })
    expect(await critical('other.com', true)).toEqual({ status: 'forbidden' })
    expect(space.criticalSites).toEqual(['bank.com'])
    expect((await report()).criticalSites).toEqual(['bank.com'])
  })

  it('read again after a stale revision and apply the same change, so another manager’s change is kept', async () => {
    // Another manager marks mail.com between this client's read and its write
    const space = team({ role: 'owner', raceSites: [['mail.com']] })
    expect(await critical('bank.com', true)).toEqual({
      status: 'saved',
      criticalSites: ['bank.com', 'mail.com'],
    })
    expect(space.stale).toBe(1)
    expect(space.puts).toBe(2)
    expect(space.criticalSites).toEqual(['bank.com', 'mail.com'])
    // The list the other manager wrote is not undone by a later unmark of another site
    expect(await critical('bank.com', false)).toMatchObject({ criticalSites: ['mail.com'] })
  })

  it('give up after four lost races, and write nothing of the change', async () => {
    const space = team({
      role: 'owner',
      raceSites: [['a.com'], ['b.com'], ['c.com'], ['d.com']],
    })
    expect(await critical('bank.com', true)).toEqual({ status: 'contended' })
    expect(space.stale).toBe(4)
    expect(space.criticalSites).not.toContain('bank.com')
    // The other managers' writes stand
    expect(space.criticalSites).toEqual(['a.com', 'b.com', 'c.com', 'd.com'])
  })

  it('say why a write could not be made, each in its own word, and change nothing', async () => {
    for (const blocked of [
      'keysMoved',
      'keysPending',
      'homeOnly',
      'keyMissing',
      'unreadable',
    ] as const) {
      const space = team({ role: 'owner', blocked })
      expect(await critical('bank.com', true)).toEqual({ status: blocked })
      expect(space.criticalSites).toEqual([])
      h.core.disk.logins = h.core.disk.logins.filter((login) => login.space === undefined)
    }
  })

  it('are left out of the report, with the reason, when this device can not read them', async () => {
    team({ role: 'owner', criticalSites: ['bank.com'], blocked: 'keyMissing' })
    expect(await report()).toMatchObject({ criticalSites: [], criticalProblem: 'keyMissing' })
  })

  it('are refused for an empty domain', async () => {
    team({ role: 'owner' })
    expect(
      (await h.send({ kind: 'setCriticalSite', spaceId: 'space-1', domain: '  ', critical: true }))
        .ok,
    ).toBe(false)
  })
})

describe('a list sealed under a replaced key', () => {
  it('is said to be replaced, and an owner or admin may reset it', async () => {
    team({ role: 'owner', criticalSites: ['bank.com'], blocked: 'replaced' })
    expect(await report()).toMatchObject({
      criticalSites: [],
      criticalProblem: 'replaced',
      canResetCritical: true,
    })
  })

  it('is told to a member who manages a collection, who may not reset it', async () => {
    team({ role: 'member', grants: { finance: 'manage' }, blocked: 'replaced' })
    const data = await report()
    expect(data.criticalProblem).toBe('replaced')
    expect(data.canResetCritical).toBeUndefined()
    expect(await reset()).toEqual({ status: 'forbidden' })
  })

  it('is reset to an empty list, which opens again and takes new marks', async () => {
    const space = team({ role: 'admin', criticalSites: ['bank.com'], blocked: 'replaced' })
    expect(await reset()).toEqual({ status: 'saved', criticalSites: [] })
    expect(space.criticalSites).toEqual([])
    expect(space.blocked).toBeUndefined()
    expect(space.revision).toBe(1)
    const data = await report()
    expect(data.criticalProblem).toBeUndefined()
    expect(data.canResetCritical).toBeUndefined()
    expect(await critical('bank.com', true)).toMatchObject({ status: 'saved' })
  })

  it('is not written over by a mark, which says the key is missing', async () => {
    const space = team({ role: 'owner', criticalSites: ['bank.com'], blocked: 'replaced' })
    expect(await critical('other.com', true)).toEqual({ status: 'keyMissing' })
    expect(space.criticalSites).toEqual(['bank.com'])
  })

  it('is the only list a reset replaces: one that opens, or a key still to fetch, is left alone', async () => {
    for (const blocked of [undefined, 'keyMissing', 'unreadable'] as const) {
      const space = team({
        role: 'owner',
        criticalSites: ['bank.com'],
        ...(blocked ? { blocked } : {}),
      })
      expect(await reset(), String(blocked)).toEqual({ status: 'notResettable' })
      expect(space.criticalSites).toEqual(['bank.com'])
      expect(space.revision).toBe(0)
      h.core.disk.logins = h.core.disk.logins.filter((login) => login.space === undefined)
    }
  })

  it('waits for the space’s keys to settle', async () => {
    team({ role: 'owner', blocked: 'keysPending' })
    expect(await reset()).toEqual({ status: 'keysPending' })
  })
})

describe('a space that is a replica', () => {
  it('says its report data is kept at its home server, by name when it has one', async () => {
    team({ role: 'owner', blocked: 'homeOnly', homeServer: 'home.kemlock.example' })
    expect(await report()).toMatchObject({
      criticalSites: [],
      criticalProblem: 'homeOnly',
      homeServer: 'home.kemlock.example',
    })
    expect(await critical('bank.com', true)).toEqual({
      status: 'homeOnly',
      homeServer: 'home.kemlock.example',
    })
    expect(await reset()).toEqual({ status: 'homeOnly', homeServer: 'home.kemlock.example' })
  })

  it('leaves the name out when the server gave none', async () => {
    team({ role: 'owner', blocked: 'homeOnly' })
    expect((await report()).homeServer).toBeUndefined()
    expect(await critical('bank.com', true)).toEqual({ status: 'homeOnly' })
  })

  it('answers a request to change a password instead of failing', async () => {
    team({ role: 'owner', blocked: 'homeOnly', homeServer: 'home.kemlock.example' })
    expect(
      await h.ok({ kind: 'requestPasswordChange', spaceId: 'space-1', loginId: 'sp-fin' }),
    ).toEqual({ homeOnly: true, homeServer: 'home.kemlock.example' })
    expect(h.core.disk.reports?.spaces?.[0]?.requests).toEqual([])
  })
})

describe('change-password requests', () => {
  const logins = () => h.ok<LoginView[]>({ kind: 'logins' })
  const noteOf = async (id: string) => (await logins()).find((login) => login.id === id)?.space

  it('are asked for by a manager of the login’s collection, and a second request keeps the first', async () => {
    const space = team({ role: 'member', grants: { finance: 'manage' } })
    const first = await h.ok<PasswordChangeRequest>({
      kind: 'requestPasswordChange',
      spaceId: 'space-1',
      loginId: 'sp-fin',
    })
    expect(first).toEqual({ itemId: 'sp-fin', requestedAt: now })
    vi.setSystemTime(start + 60_000)
    const again = await h.ok<PasswordChangeRequest>({
      kind: 'requestPasswordChange',
      spaceId: 'space-1',
      loginId: 'sp-fin',
    })
    expect(again).toEqual(first)
    expect(space.requests).toEqual([{ itemId: 'sp-fin', requestedAt: now }])
    // The manager sees the date on the login, and the item of the report
    expect(await noteOf('sp-fin')).toMatchObject({
      canRequestChange: true,
      passwordRequest: { at: now },
    })
    expect((await report()).items['sp-fin']).toMatchObject({ requested: now })
  })

  it('are refused outside the person’s management, and for a login that is not in the space', async () => {
    team({ role: 'member', grants: { finance: 'manage' } })
    const other = await h.send({
      kind: 'requestPasswordChange',
      spaceId: 'space-1',
      loginId: 'sp-all',
    })
    expect(other).toEqual({ ok: false, error: 'space_notManager' })
    const unknown = await h.send({
      kind: 'requestPasswordChange',
      spaceId: 'space-1',
      loginId: 'nobody',
    })
    expect(unknown.ok).toBe(false)
    const own = h.core.disk.logins.find((login) => login.space === undefined)!
    const personal = await h.send({
      kind: 'requestPasswordChange',
      spaceId: 'space-1',
      loginId: own.id,
    })
    expect(personal.ok).toBe(false)
  })

  it('show an editor a banner while one stands, and no manager button where they manage nothing', async () => {
    team({
      role: 'member',
      grants: { everyone: 'edit' },
      requests: [{ itemId: 'sp-all', requestedAt: now - 3600 }],
    })
    expect(await noteOf('sp-all')).toMatchObject({
      canEdit: true,
      passwordRequest: { at: now - 3600 },
    })
    expect((await noteOf('sp-all'))?.canRequestChange).toBeUndefined()
    // No request on the other login, which this person may not even edit
    expect((await noteOf('sp-fin'))?.passwordRequest).toBeUndefined()
  })

  it('are taken back when the editor saves a new password, and kept by an edit that leaves it', async () => {
    const space = team({
      role: 'member',
      grants: { everyone: 'edit' },
      requests: [{ itemId: 'sp-all', requestedAt: now - 3600 }],
    })
    const input = (password: string) => ({
      name: 'Docs',
      username: 'sam',
      password,
      websites: ['other.com'],
    })
    await h.ok({ kind: 'saveLogin', id: 'sp-all', input: input('abc') })
    expect(space.requests).toHaveLength(1)
    const saved = await h.ok<LoginView>({
      kind: 'saveLogin',
      id: 'sp-all',
      input: input('A-much-longer-Password-42'),
    })
    expect(space.requests).toEqual([])
    expect(saved.space?.passwordRequest).toBeUndefined()
  })

  it('are taken back by date after a sync when the password changed since, and by no other rule', async () => {
    const space = team({
      role: 'owner',
      requests: [
        { itemId: 'sp-all', requestedAt: now - 3600 },
        { itemId: 'sp-fin', requestedAt: now - 3600 },
        { itemId: 'sp-gone', requestedAt: now - 3600 },
      ],
    })
    const disk = h.core.disk
    // A password set after the request clears it; one set before it, or with no date, does not
    disk.logins.find((l) => l.id === 'sp-all')!.passwordChangedAt = start - 60_000
    disk.logins.find((l) => l.id === 'sp-fin')!.passwordChangedAt = start - 7_200_000
    await h.core.signInKemlock({ server: 'https://k.example', email: 'a@b.c', password: 'p' })
    await h.core.syncNow()
    expect(space.requests.map((request) => request.itemId)).toEqual(['sp-fin', 'sp-gone'])
    // A login with no date never clears its request
    delete disk.logins.find((l) => l.id === 'sp-fin')!.passwordChangedAt
    await h.core.syncNow()
    expect(space.requests.map((request) => request.itemId)).toEqual(['sp-fin', 'sp-gone'])
  })
})

describe('the requests only a page of the extension may make', () => {
  const messages = [
    { kind: 'spaceReportSpaces' },
    { kind: 'spaceReport', spaceId: 'space-1' },
    { kind: 'setCriticalSite', spaceId: 'space-1', domain: 'bank.com', critical: true },
    { kind: 'resetCriticalSites', spaceId: 'space-1' },
    { kind: 'requestPasswordChange', spaceId: 'space-1', loginId: 'sp-fin' },
  ]

  it('are refused to a content script and to the in-page menu, and reach nothing', async () => {
    const space = team({ role: 'owner' })
    const spies = [
      vi.spyOn(h.core, 'spaceReportSpaces'),
      vi.spyOn(h.core, 'spaceReport'),
      vi.spyOn(h.core, 'setCriticalSite'),
      vi.spyOn(h.core, 'resetCriticalSites'),
      vi.spyOn(h.core, 'requestPasswordChange'),
    ]
    for (const message of messages)
      for (const sender of [
        content('https://bank.com/'),
        content('https://example.com/'),
        menuFrame,
      ]) {
        const answer = await h.send(message, sender)
        expect(answer.ok, `${message.kind} from ${sender.url}`).toBe(false)
      }
    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
    expect(space.criticalSites).toEqual([])
    expect(space.requests).toEqual([])
  })

  it('are refused while the vault is locked', async () => {
    team({ role: 'owner' })
    await h.ok({ kind: 'lock' })
    for (const message of messages) expect((await h.send(message)).ok, message.kind).toBe(false)
  })

  it('are cut down to known, bounded fields before the core sees them', async () => {
    team({ role: 'owner' })
    const spy = vi.spyOn(h.core, 'setCriticalSite')
    await h.ok({
      kind: 'setCriticalSite',
      spaceId: 'space-1',
      domain: 'bank.com',
      critical: true,
      extra: 'dropped',
    })
    expect(spy).toHaveBeenCalledWith('space-1', 'bank.com', true)
    for (const bad of [
      { kind: 'setCriticalSite', spaceId: 'space-1', domain: 'x'.repeat(254), critical: true },
      { kind: 'setCriticalSite', spaceId: 'space-1', domain: 'bank.com', critical: 'yes' },
      { kind: 'spaceReport', spaceId: '' },
      { kind: 'requestPasswordChange', spaceId: 'space-1' },
    ])
      expect((await h.send(bad)).ok, JSON.stringify(bad)).toBe(false)
  })
})
