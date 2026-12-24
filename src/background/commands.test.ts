// The manifest's keyboard shortcuts: fill login, fill code, a new password in the field in focus, lock, and the one that waits for the
// vault to be opened.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PopupView } from '../shared/api'
import { commandActions } from './commands'
import { harness, report, start, until, useClock, type Harness } from './test/harness'

const orbit = 'https://accounts.orbit-cloud.com/sign-in'
const loginFields = [
  { id: 'u', kind: 'username' },
  { id: 'p', kind: 'password' },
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

const tab = () => h.mock.tabs.get(7) as chrome.tabs.Tab
const press = (command: string) => h.bg.onCommand(command, tab())
const kind = (sent: { message: unknown }) => (sent.message as { kind: string }).kind
const fills = () =>
  h.mock.sentToTabs
    .filter((sent) => kind(sent) === 'fill')
    .map((sent) => sent.message as { fieldId: string; value: string })
const asked = () => h.mock.sentToTabs.map(kind)

/** The frame's script says which field the person is in. */
const focused = (target: object | null) => {
  h.mock.tabReply = (sent) => (kind(sent) === 'focusTarget' ? target : undefined)
}
const popupUrl = 'chrome-extension://kemlockid/src/popup/index.html?tabId=7'

describe('the shortcuts the manifest declares', () => {
  it('are the ones the background answers, and open Klavidor is the browser’s own', () => {
    expect(Object.keys(commandActions).sort()).toEqual([
      'fill-code',
      'fill-login',
      'generate-password',
      'lock-vault',
    ])
  })

  it('does nothing for a command it does not know', async () => {
    await press('_execute_action')
    await press('something-else')
    expect(h.mock.sentToTabs).toEqual([])
    expect(h.mock.createdTabs).toEqual([])
  })
})

describe('fill login', () => {
  it('fills the field the person is in, with the site’s one login', async () => {
    await report(h, orbit, loginFields)
    focused({ fieldId: 'u', kind: 'username' })
    await press('fill-login')
    expect(asked()[0]).toBe('focusTarget')
    expect(
      fills()
        .map((fill) => fill.fieldId)
        .sort(),
    ).toEqual(['p', 'u'])
    expect(fills().find((fill) => fill.fieldId === 'u')?.value).toBe('sam@example.com')
    expect(h.mock.createdTabs).toEqual([])
  })

  it('fills the form of the field the person is in, not the frame’s first', async () => {
    await report(h, orbit, [
      { id: 'u1', kind: 'username', form: 'g1' },
      { id: 'p1', kind: 'password', form: 'g1' },
      { id: 'u2', kind: 'username', form: 'g2' },
      { id: 'p2', kind: 'password', form: 'g2' },
    ])
    focused({ fieldId: 'u2', kind: 'username' })
    await press('fill-login')
    expect(
      fills()
        .map((fill) => fill.fieldId)
        .sort(),
    ).toEqual(['p2', 'u2'])
  })

  it('fills the page’s form when no field is in focus and the site has one login', async () => {
    await report(h, orbit, loginFields)
    focused(null)
    await press('fill-login')
    expect(fills().find((fill) => fill.fieldId === 'p')?.value).toBe('Orbit-Cloud-7731!')
    expect(h.mock.createdTabs).toEqual([])
  })

  it('opens the popup when no field is in focus and the site does not have exactly one login', async () => {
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
    await report(h, orbit, loginFields)
    focused(null)
    await press('fill-login')
    expect(fills()).toEqual([])
    expect(h.mock.createdTabs).toEqual([popupUrl])
  })

  it('goes to the frame that holds the field in focus', async () => {
    await report(h, orbit, loginFields)
    await report(
      h,
      'https://accounts.orbit-cloud.com/frame',
      [
        { id: 'f', kind: 'username' },
        { id: 'g', kind: 'password' },
      ],
      7,
      2,
    )
    h.mock.tabReply = (sent) =>
      kind(sent) === 'focusTarget' && sent.options?.frameId === 2
        ? { fieldId: 'f', kind: 'username' }
        : undefined
    await press('fill-login')
    expect(
      fills()
        .map((fill) => fill.fieldId)
        .sort(),
    ).toEqual(['f', 'g'])
  })
})

describe('fill code', () => {
  it('fills the code field in focus with the site’s one code', async () => {
    await report(h, orbit, [{ id: 'c', kind: 'code' }])
    focused({ fieldId: 'c', kind: 'code' })
    await press('fill-code')
    expect(fills()).toHaveLength(1)
    expect(fills()[0]).toMatchObject({ fieldId: 'c' })
    expect(fills()[0]!.value).toMatch(/^\d{6}$/)
  })

  it('fills the page’s code field when none is in focus', async () => {
    await report(h, orbit, [{ id: 'c', kind: 'code' }])
    focused(null)
    await press('fill-code')
    expect(fills()[0]?.value).toMatch(/^\d{6}$/)
  })
})

describe('generate password', () => {
  it('puts a new password in the field in focus, and keeps it under Recently generated', async () => {
    await report(h, orbit, [{ id: 'n', kind: 'newPassword' }])
    focused({ fieldId: 'n', kind: 'newPassword' })
    await press('generate-password')
    expect(fills()).toHaveLength(1)
    expect(fills()[0]!.value).toHaveLength(20)
    expect(h.core.disk.recent).toHaveLength(1)
  })

  it('does nothing to a page when no field is in focus, and says so', async () => {
    await report(h, orbit, [{ id: 'n', kind: 'newPassword' }])
    focused(null)
    await press('generate-password')
    expect(fills()).toEqual([])
    expect(h.mock.notifications.get('kemlock-command')).toMatchObject({
      message: 'bgCommand_noField',
    })
  })
})

describe('lock', () => {
  it('locks the vault at once, with a page or without', async () => {
    await h.bg.onCommand('lock-vault')
    expect((await h.ok<PopupView>({ kind: 'popup' })).state.unlocked).toBe(false)
  })
})

describe('with the vault locked', () => {
  beforeEach(async () => {
    await report(h, orbit, loginFields)
    await h.ok({ kind: 'lock' })
    focused({ fieldId: 'u', kind: 'username' })
  })

  it('opens the popup to unlock, and goes on with the shortcut once it is open', async () => {
    await press('fill-login')
    expect(h.mock.createdTabs).toEqual([popupUrl])
    expect(fills()).toEqual([])
    await h.ok({ kind: 'unlock', password: 'correct horse' })
    await until(() => fills().length > 0)
    expect(fills().find((fill) => fill.fieldId === 'p')?.value).toBe('Orbit-Cloud-7731!')
  })

  it('lets a shortcut that waited too long go', async () => {
    await press('fill-login')
    vi.setSystemTime(start + 2 * 60_000 + 1)
    await h.ok({ kind: 'unlock', password: 'correct horse' })
    await until(() => false, 100)
    expect(fills()).toEqual([])
  })

  it('lets a shortcut go whose tab closed meanwhile', async () => {
    await press('fill-login')
    h.mock.tabs.delete(7)
    await h.ok({ kind: 'unlock', password: 'correct horse' })
    await until(() => false, 100)
    expect(fills()).toEqual([])
  })

  it('keeps only the last shortcut that waited', async () => {
    await press('fill-code')
    await press('fill-login')
    await h.ok({ kind: 'unlock', password: 'correct horse' })
    await until(() => fills().length > 0)
    expect(fills().every((fill) => ['u', 'p'].includes(fill.fieldId))).toBe(true)
  })

  it('opens the popup where it can without a tab', async () => {
    const opened: unknown[] = []
    ;(h.mock.chrome.action as unknown as Record<string, unknown>).openPopup = async () => {
      opened.push(true)
    }
    await press('fill-login')
    expect(opened).toHaveLength(1)
    expect(h.mock.createdTabs).toEqual([])
  })

  it('falls back to a tab when the browser refuses to open the popup', async () => {
    ;(h.mock.chrome.action as unknown as Record<string, unknown>).openPopup = async () => {
      throw new Error('No active browser window')
    }
    await press('fill-login')
    expect(h.mock.createdTabs).toEqual([popupUrl])
  })

  it('does not ask a page for its field while locked', async () => {
    h.mock.sentToTabs.length = 0
    await press('fill-login')
    expect(h.mock.sentToTabs).toEqual([])
  })
})
