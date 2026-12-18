// The popup's Fill on a tab whose document was replaced since its frames reported (a reload, or a navigation inside the site):
// the worker is told no address for it, so the frames it stored are checked with a ping before they are trusted.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoginView } from '../shared/api'
import { content, harness, popup, report, useClock, type Harness } from './test/harness'

const orbit = 'https://accounts.orbit-cloud.com/sign-in'
const frameUrl = 'https://auth.orbit-cloud.com/embedded'
const loginFields = [
  { id: 'u', kind: 'username' },
  { id: 'p', kind: 'password' },
]

let h: Harness
/** The frames whose content script is in their document: what a ping reaches. */
let alive: Set<number>
let pings: { frameId?: number; documentId?: string }[]

beforeEach(async () => {
  useClock()
  h = await harness({ unlocked: true })
  h.mock.tabs.set(7, { id: 7, url: orbit, active: true, windowId: 1 })
  alive = new Set()
  pings = []
  h.mock.tabReply = (sent) => {
    const { kind } = sent.message as { kind: string }
    const frameId = sent.options?.frameId ?? 0
    if (kind === 'ping') {
      pings.push({ frameId, documentId: (sent.options as { documentId?: string }).documentId })
      if (!alive.has(frameId)) throw new Error('Could not establish connection')
      return { ok: true }
    }
    return { ok: true }
  }
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  h.done()
})

const loginId = async () => (await h.ok<LoginView[]>({ kind: 'logins' }))[0]!.id
const fills = () =>
  h.mock.sentToTabs
    .filter((sent) => (sent.message as { kind: string }).kind === 'fill')
    .map((sent) => ({
      fieldId: (sent.message as { fieldId: string }).fieldId,
      frameId: sent.options?.frameId,
    }))
const fill = async (extra: object = {}) =>
  h.send({ kind: 'fill', tabId: 7, loginId: await loginId(), ...extra }, popup)
/** The page's frames get the script, and report, as they do when it is injected. */
const injectsAndReports = (frames: { frameId: number; url: string }[]) => {
  h.mock.onInject = async () => {
    for (const { frameId, url } of frames) {
      alive.add(frameId)
      await report(h, url, frameId === 0 ? loginFields : [], 7, frameId)
    }
  }
}

describe('a tab that reloaded', () => {
  it('puts the script in again when what the frames reported no longer answers, and fills', async () => {
    await report(h, orbit, loginFields)
    alive.add(0)
    expect(await fill()).toMatchObject({ ok: true })
    expect(h.mock.injected).toEqual([])
    // The page reloaded: no script, no new address for the worker
    alive.clear()
    h.mock.sentToTabs.length = 0
    injectsAndReports([{ frameId: 0, url: orbit }])
    expect(await fill()).toMatchObject({ ok: true })
    expect(h.mock.injected).toEqual([{ tabId: 7, frameIds: undefined, files: ['content.js'] }])
    expect(fills().map((f) => f.fieldId)).toEqual(['u', 'p'])
  })

  it('leaves the script alone when every frame answers, and asks the document it reported', async () => {
    await report(h, orbit, loginFields)
    alive.add(0)
    expect(await fill()).toMatchObject({ ok: true })
    expect(h.mock.injected).toEqual([])
    expect(pings).toEqual([{ frameId: 0, documentId: 'doc-7-0' }])
    expect(fills().map((f) => f.fieldId)).toEqual(['u', 'p'])
  })

  it('injects when only a frame inside the page went, so the others report again', async () => {
    await report(h, orbit, loginFields)
    await h.ok({ kind: 'fields', fields: loginFields }, content(frameUrl, 7, 3))
    alive.add(0)
    injectsAndReports([
      { frameId: 0, url: orbit },
      { frameId: 3, url: frameUrl },
    ])
    expect(await fill()).toMatchObject({ ok: true })
    expect(h.mock.injected).toHaveLength(1)
  })

  it('counts a frame that does not answer in time as gone, and does not wait for it', async () => {
    await report(h, orbit, loginFields)
    h.mock.tabReply = (sent) => {
      const { kind } = sent.message as { kind: string }
      if (kind === 'ping') return new Promise(() => undefined)
      return { ok: true }
    }
    injectsAndReports([{ frameId: 0, url: orbit }])
    const done = fill()
    await vi.advanceTimersByTimeAsync(499)
    expect(h.mock.injected).toEqual([])
    await vi.advanceTimersByTimeAsync(2)
    expect(await done).toMatchObject({ ok: true })
    expect(h.mock.injected).toHaveLength(1)
  })

  it('does not fill a field of a document that is gone, and forgets its frame', async () => {
    await report(h, orbit, loginFields)
    expect(await fill({ frameId: 0, fieldId: 'p' })).toEqual({ ok: false, error: 'unknownField' })
    expect(fills()).toEqual([])
    expect(h.mock.injected).toEqual([])
    // Forgotten: the next fill with no field reports nothing stored, so it injects
    injectsAndReports([{ frameId: 0, url: orbit }])
    expect(await fill()).toMatchObject({ ok: true })
    expect(h.mock.injected).toHaveLength(1)
  })

  it('fills the field of a live document by its id', async () => {
    await report(h, orbit, loginFields)
    alive.add(0)
    expect(await fill({ frameId: 0, fieldId: 'p' })).toMatchObject({ ok: true })
    expect(fills().map((f) => f.fieldId)).toContain('p')
    expect(h.mock.injected).toEqual([])
  })

  it('says it has no permission when the script cannot go in again', async () => {
    await report(h, orbit, loginFields)
    h.mock.onInject = () => {
      throw new Error('Cannot access contents of the page')
    }
    expect(await fill()).toEqual({ ok: false, error: 'noPermission' })
  })
})
