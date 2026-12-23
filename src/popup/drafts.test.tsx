// @vitest-environment jsdom
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from './send'
import type { NoteFull } from '../shared/api'
import { ToastProvider } from '../shared/ui/components'
import { App } from './app'
import {
  background,
  button,
  change,
  click,
  input,
  installChrome,
  login,
  message,
  mount,
  note,
  submit,
  text,
  unlockedHandlers,
  unmountAll,
  type FakeChrome,
  type World,
} from './testing'

vi.mock('./send', async (importActual) => {
  const actual = await importActual<typeof Send>()
  const { background } = await import('./testing')
  return {
    ...actual,
    ask: (...args: [string, Record<string, unknown>?]) => background.ask(...args),
  }
})

const openPopup = () => mount(h(ToastProvider, null, h(App, null)))
const t = (name: string, ...subs: string[]) => message('en', name, subs)

const wifi = note({ id: 'n1', title: 'Wi-Fi' })
const wifiFull: NoteFull = { ...wifi, text: 'the password is hunter2', attachments: [] }
const orbit = login({ id: 'l1', name: 'Orbit' })

const handlers = (w: Partial<World> = {}) => ({
  ...unlockedHandlers({ codes: [], logins: [orbit], notes: [wifi], ...w }),
  revealNote: (() => wifiFull) as never,
  saveNote: (() => wifi) as never,
  showPassword: (() => 'current-pw') as never,
  saveLogin: (() => orbit) as never,
})

let browser: FakeChrome
beforeEach(() => {
  browser = installChrome()
  background.reset(handlers())
})
afterEach(() => {
  unmountAll()
  background.reset()
})

const kept = () => browser.session['kemlock_draft']

/** The popup is closed, as far as the page goes, and opened again. */
async function reopen(): Promise<HTMLElement> {
  unmountAll()
  return openPopup()
}

async function editNote(): Promise<HTMLElement> {
  const root = await openPopup()
  await click(button(root, 'Notes 1'))
  await click(button(root, 'Open Wi-Fi'))
  await click(button(root, t('popup_edit')))
  return root
}

const offered = async (root: HTMLElement) =>
  vi.waitFor(() => expect(text(root)).toContain(t('popup_draft_note')))

describe('a form the popup closed on', () => {
  it('is kept sealed, offered again, and gives back what was typed over the entry', async () => {
    let root = await editNote()
    await change(input(root, t('items_fieldTitle')), 'Wi-Fi upstairs')
    await vi.waitFor(() => expect(kept()).toBeDefined())
    expect(JSON.stringify(browser.session)).not.toContain('upstairs')

    root = await reopen()
    await offered(root)
    await click(button(root, t('popup_draftContinue')))
    expect(input(root, t('items_fieldTitle'))?.value).toBe('Wi-Fi upstairs')
    // What was not typed comes from the note
    await submit(root.querySelector('form'))
    expect(background.of('saveNote')[0]?.args).toMatchObject({
      id: 'n1',
      input: { title: 'Wi-Fi upstairs', text: 'the password is hunter2' },
    })
    await vi.waitFor(() => expect(kept()).toBeUndefined())
  })

  it('goes with Cancel and with Discard', async () => {
    let root = await editNote()
    await change(input(root, t('items_fieldTitle')), 'Other')
    await vi.waitFor(() => expect(kept()).toBeDefined())
    await click(button(root, t('popup_cancel')))
    await vi.waitFor(() => expect(kept()).toBeUndefined())

    root = await reopen()
    await click(button(root, 'Notes 1'))
    await click(button(root, 'Open Wi-Fi'))
    await click(button(root, t('popup_edit')))
    await change(input(root, t('items_fieldTitle')), 'Other')
    await vi.waitFor(() => expect(kept()).toBeDefined())
    root = await reopen()
    await offered(root)
    await click(button(root, t('popup_draftDiscard')))
    expect(text(root)).not.toContain(t('popup_draft_note'))
    await vi.waitFor(() => expect(kept()).toBeUndefined())
  })

  it('keeps of a login only what was typed, so the password read is not replaced', async () => {
    let root = await openPopup()
    await click(button(root, 'Logins 1'))
    await click(button(root, 'Open Orbit'))
    await click(button(root, t('popup_edit')))
    await change(input(root, t('popup_fieldName')), 'Orbit Cloud')
    await vi.waitFor(() => expect(kept()).toBeDefined())

    root = await reopen()
    await vi.waitFor(() => expect(text(root)).toContain(t('popup_draft_login')))
    await click(button(root, t('popup_draftContinue')))
    expect(input(root, t('popup_fieldName'))?.value).toBe('Orbit Cloud')
    expect(input(root, t('popup_fieldPassword'))?.value).toBe('current-pw')
  })

  it('is not offered for an entry that is gone', async () => {
    const root = await editNote()
    await change(input(root, t('items_fieldTitle')), 'Other')
    await vi.waitFor(() => expect(kept()).toBeDefined())
    background.reset(handlers({ notes: [] }))
    const again = await reopen()
    // Read, and still nothing to offer
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(text(again)).not.toContain(t('popup_draft_note'))
  })
})
