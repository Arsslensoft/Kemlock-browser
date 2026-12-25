// The security reports' requests of the background: the notification for logins that a list refresh put on breached sites (it holds a
// count and no name), and the requests a page may not make.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SecurityReport } from '../shared/reports-api'
import { hitsNotification } from './reports'
import { content, harness, useClock, type Harness } from './test/harness'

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

/** The core's report, with the count a list refresh would have added. */
const withHits = async (newHits: number) => {
  const report = await h.core.securityReport()
  vi.spyOn(h.core, 'securityReport').mockResolvedValue({ ...report, newHits })
}

describe('the list-hit notification', () => {
  it('says how many logins are on newly breached sites, with no name', async () => {
    await withHits(3)
    const getMessage = vi.spyOn(chrome.i18n, 'getMessage')
    const report = await h.ok<SecurityReport>({ kind: 'securityReport' })
    expect(report.newHits).toBe(3)
    expect([...h.mock.notifications.keys()]).toEqual([hitsNotification])
    const shown = h.mock.notifications.get(hitsNotification)
    expect(shown).toMatchObject({ type: 'basic', title: 'reports_hitsTitle' })
    expect(getMessage).toHaveBeenCalledWith('reports_hitsBody', ['3'])
    // Nothing of the vault goes in it: no login, site or breach
    const everything = JSON.stringify(shown)
    for (const login of await h.core.logins()) {
      expect(everything).not.toContain(login.name)
      for (const site of login.websites) expect(everything).not.toContain(site)
    }
    expect(everything).not.toContain('OrbitCloud')
  })

  it('says nothing when the refresh found nothing new', async () => {
    await withHits(0)
    await h.ok({ kind: 'securityReport' })
    expect(h.mock.notifications.size).toBe(0)
  })

  it('is one notification at a time: a later one replaces the earlier', async () => {
    await withHits(1)
    await h.ok({ kind: 'securityReport' })
    vi.restoreAllMocks()
    await withHits(2)
    await h.ok({ kind: 'securityReport' })
    expect([...h.mock.notifications.keys()]).toEqual([hitsNotification])
  })

  it('is not an error in a browser without notifications', async () => {
    await withHits(2)
    const chromeLike = chrome as unknown as { notifications?: unknown }
    const had = chromeLike.notifications
    delete chromeLike.notifications
    try {
      expect(await h.ok<SecurityReport>({ kind: 'securityReport' })).toMatchObject({ newHits: 2 })
    } finally {
      chromeLike.notifications = had
    }
  })

  it('is never made for a content script, which may not ask for the report', async () => {
    await withHits(2)
    const answer = await h.send({ kind: 'securityReport' }, content('https://example.com/'))
    expect(answer.ok).toBe(false)
    expect(h.mock.notifications.size).toBe(0)
  })
})

describe('the count for the popup’s home', () => {
  it('is of the findings that ask for something, and notifies of nothing', async () => {
    await withHits(2)
    const { findings } = await h.core.securityReport()
    const asking = findings.filter((finding) => finding.severity !== 'info').length
    expect(asking).toBeGreaterThan(0)
    expect(await h.ok<number>({ kind: 'openFindings' })).toBe(asking)
    expect(h.mock.notifications.size).toBe(0)
  })

  it('is not for a content script, nor while the vault is locked', async () => {
    expect((await h.send({ kind: 'openFindings' }, content('https://example.com/'))).ok).toBe(false)
    await h.ok({ kind: 'lock' })
    expect(await h.send({ kind: 'openFindings' })).toEqual({ ok: false, error: 'locked' })
  })
})

describe('the settings the pages may write', () => {
  it('keep the age of an old password in the synced settings, and 0 turns the report off', async () => {
    expect(
      await h.ok({ kind: 'saveReportSettings', settings: { oldPasswordDays: 90 } }),
    ).toMatchObject({ oldPasswordDays: 90 })
    expect(
      await h.ok({ kind: 'saveReportSettings', settings: { oldPasswordDays: 0 } }),
    ).toMatchObject({ oldPasswordDays: 0 })
    expect(await h.ok({ kind: 'reportSettings' })).toMatchObject({ oldPasswordDays: 0 })
  })
})
