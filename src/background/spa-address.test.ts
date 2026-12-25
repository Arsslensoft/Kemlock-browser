// A single-page site that changes its address (history.pushState or replaceState) keeps its document, but the browser tells the
// worker a page is loading, and the worker forgets what the tab's frames reported. It asks them to report again, or the button's
// menu on that page finds no field (LinkedIn's /login becomes /login/ after the fields were reported).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { content, harness, menuFrame, report, useClock, type Harness } from './test/harness'

const signIn = 'https://www.orbit-cloud.com/login'
const loginFields = [
  { id: 'u', kind: 'username' },
  { id: 'p', kind: 'password' },
]

let h: Harness

beforeEach(async () => {
  useClock()
  h = await harness({ unlocked: true })
  h.mock.tabs.set(7, { id: 7, url: signIn, active: true, windowId: 1 })
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  h.done()
})

const reportsAsked = () =>
  h.mock.sentToTabs.filter((sent) => (sent.message as { kind: string }).kind === 'report')

describe('a tab whose address changed', () => {
  it("forgets its frames' fields and asks every frame of the tab to report them again", async () => {
    await report(h, signIn, loginFields)
    await h.bg.onTabUpdated(7, { status: 'loading', url: `${signIn}/` })
    expect(reportsAsked()).toEqual([{ tabId: 7, message: { kind: 'report' }, options: undefined }])
    // What the frame reported is gone: its field opens no menu until it reports again
    expect(await h.send({ kind: 'openMenu', fieldId: 'u' }, content(`${signIn}/`))).toMatchObject({
      ok: false,
    })
  })

  it('opens the menu again once the frame reported', async () => {
    await report(h, signIn, loginFields)
    await h.bg.onTabUpdated(7, { status: 'loading', url: `${signIn}/` })
    expect(await h.send({ kind: 'openMenu', fieldId: 'u' }, content(`${signIn}/`))).toMatchObject({
      ok: false,
    })
    await report(h, `${signIn}/`, loginFields)
    expect(await h.ok({ kind: 'openMenu', fieldId: 'u' }, content(`${signIn}/`))).toMatchObject({
      token: expect.stringMatching(/^[0-9a-f]{32}$/),
    })
  })

  it('keeps what the new page reported, and the list it opened, while the old page is being forgotten', async () => {
    await report(h, signIn, loginFields)
    const code = 'https://www.orbit-cloud.com/code'
    // The new page is quicker than the storage the worker waits for
    const forgotten = h.bg.onTabUpdated(7, { status: 'loading', url: code })
    await report(h, code, [{ id: 'c', kind: 'code' }])
    const { token } = await h.ok<{ token: string }>(
      { kind: 'openMenu', fieldId: 'c' },
      content(code),
    )
    await forgotten
    expect(
      await h.send({ kind: 'menu', tabId: 7, frameId: 0, fieldId: 'c', token }, menuFrame),
    ).toMatchObject({ ok: true })
  })

  it("asks nothing when only the tab's state changed, not its address", async () => {
    await report(h, signIn, loginFields)
    await h.bg.onTabUpdated(7, { status: 'loading' })
    await h.bg.onTabUpdated(7, { status: 'complete' })
    expect(reportsAsked()).toEqual([])
  })

  it('takes a tab with no content script to answer in its stride', async () => {
    h.mock.tabReply = (sent) => {
      if ((sent.message as { kind: string }).kind === 'report')
        throw new Error('Could not establish connection')
      return undefined
    }
    await expect(
      h.bg.onTabUpdated(7, { status: 'loading', url: `${signIn}/` }),
    ).resolves.toBeUndefined()
    await vi.advanceTimersByTimeAsync(10)
  })
})
