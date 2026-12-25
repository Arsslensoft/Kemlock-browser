// @vitest-environment jsdom
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from './send'
import type { NoteFull } from '../shared/api'
import { ToastProvider } from '../shared/ui/components'
import { App } from './app'
import { dropDraft, keepDraft, readDraft, renameDraft } from '../shared/drafts'
import { overNow } from './use-draft'
import {
  background,
  button,
  change,
  click,
  code,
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
  vi.waitFor(() => expect(text(root)).toContain(t('popup_draftNote')))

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

  it('is not kept where a content script could read the session', async () => {
    const session = chrome.storage.session as unknown as { setAccessLevel: () => Promise<void> }
    session.setAccessLevel = async () => {
      throw new Error('refused')
    }
    const root = await editNote()
    await change(input(root, t('items_fieldTitle')), 'Other')
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(kept()).toBeUndefined()
  })

  it('keeps the forms of two windows apart, and drops one at a time', async () => {
    await keepDraft({ form: 'note', id: 'n1', values: { title: 'one' } })
    await keepDraft({ form: 'login', id: 'l1', values: { name: 'two' } })
    expect((await readDraft())?.values).toEqual({ name: 'two' })
    await dropDraft('login', 'l1')
    expect((await readDraft())?.values).toEqual({ title: 'one' })
    await dropDraft('note', 'n1')
    expect(kept()).toBeUndefined()
  })

  it('holds the recovery codes pasted in, until they are saved or cancelled', async () => {
    const typing = {
      ...handlers({ codes: [code()] }),
      parseBackupCodes: ((args: { text: string }) =>
        args.text.split(/\s+/).filter((part) => part !== '')) as never,
      addBackupService: (() => ({ serviceId: 's9', issuer: 'Google' })) as never,
    }
    background.reset(typing)
    const addCodes = async (root: HTMLElement) => {
      await click(button(root, 'MFA codes 1'))
      await click(root.querySelector('button.link-card'))
      await click(button(root, t('tools_addServiceCodes')))
      await change(input(root, t('tools_serviceName')), 'Google')
      await change(input(root, t('tools_backupCodes')), 'abcd-1234')
      await vi.waitFor(() => expect(kept()).toBeDefined())
    }
    const resume = async () => {
      const root = await reopen()
      await vi.waitFor(() => expect(text(root)).toContain(t('popup_draftBackup')))
      await click(button(root, t('popup_draftContinue')))
      expect(input(root, t('tools_serviceName'))?.value).toBe('Google')
      expect(input(root, t('tools_backupCodes'))?.value).toBe('abcd-1234')
      return root
    }

    await addCodes(await openPopup())
    expect(JSON.stringify(browser.session)).not.toContain('abcd-1234')
    let root = await resume()
    await click(button(root, t('popup_cancel')))
    await vi.waitFor(() => expect(kept()).toBeUndefined())

    await addCodes(await reopen())
    root = await resume()
    // The button counts the codes, once the core has read them
    await vi.waitFor(() => expect(button(root, t('tools_saveCodes_one', '1'))).not.toBeNull())
    await submit(root.querySelector('form'))
    expect(background.of('addBackupService')[0]?.args).toEqual({
      name: 'Google',
      text: 'abcd-1234',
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
    expect(text(root)).not.toContain(t('popup_draftNote'))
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
    await vi.waitFor(() => expect(text(root)).toContain(t('popup_draftLogin')))
    await click(button(root, t('popup_draftContinue')))
    expect(input(root, t('popup_fieldName'))?.value).toBe('Orbit Cloud')
    expect(input(root, t('popup_fieldPassword'))?.value).toBe('current-pw')
  })

  it('puts a typed custom field over the login as it is by now', async () => {
    const field = (index: number, name: string, value: string) => ({
      index,
      name,
      kind: 'text' as const,
      value,
      hasValue: value !== '',
      editable: true,
    })
    const account = field(0, 'Account', '123')
    background.reset(handlers({ logins: [{ ...orbit, fields: [account] }] }))
    let root = await openPopup()
    await click(button(root, 'Logins 1'))
    await click(button(root, 'Open Orbit'))
    await click(button(root, t('popup_edit')))
    await change(input(root, t('extras_fieldValueN', '1')), '456')
    await vi.waitFor(() => expect(kept()).toBeDefined())

    // Another device added a field meanwhile
    const now = [account, field(1, 'Branch', 'north')]
    background.reset(handlers({ logins: [{ ...orbit, fields: now }] }))
    root = await reopen()
    await vi.waitFor(() => expect(text(root)).toContain(t('popup_draftLogin')))
    await click(button(root, t('popup_draftContinue')))
    await submit(root.querySelector('form'))
    expect(background.of('saveLogin')[0]?.args).toMatchObject({
      input: {
        fields: [
          { name: 'Account', value: '456' },
          { name: 'Branch', value: 'north' },
        ],
        fieldsBase: [{ name: 'Account' }, { name: 'Branch' }],
      },
    })
  })

  it('is not offered for an entry that is gone', async () => {
    const root = await editNote()
    await change(input(root, t('items_fieldTitle')), 'Other')
    await vi.waitFor(() => expect(kept()).toBeDefined())
    background.reset(handlers({ notes: [] }))
    const again = await reopen()
    // Read, and still nothing to offer
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(text(again)).not.toContain(t('popup_draftNote'))
  })
})

describe('a draft of an item that takes a new id', () => {
  it('follows it, with what it names it by', async () => {
    await keepDraft({ form: 'login', id: 'l1', values: { name: 'Orbit', accountId: 'l1' } })

    await renameDraft('l1', 'l9')

    expect(await readDraft()).toEqual({
      form: 'login',
      id: 'l9',
      values: { name: 'Orbit', accountId: 'l9' },
    })
  })

  it('gives way to the form of the entry it is joined with', async () => {
    await keepDraft({ form: 'login', id: 'l9', values: { name: 'Held' } })
    await keepDraft({ form: 'login', id: 'l1', values: { name: 'Orbit' } })

    await renameDraft('l1', 'l9')

    expect(await readDraft()).toEqual({ form: 'login', id: 'l9', values: { name: 'Held' } })
  })
})

describe('a list from a draft, over the entry as it is by now', () => {
  type Row = { id: string; value: string }
  const over = (rows: Row[], base: Row[], now: Row[]) =>
    overNow(rows, base, now, {
      made: (mine) => base.find((row) => row.id === mine.id),
      held: (was) => now.find((row) => row.id === was.id),
      changed: (mine, was) => mine.value !== was.value,
      moved: (mine) => mine,
    })
  const row = (id: string, value = id): Row => ({ id, value })

  it('keeps what was added elsewhere, and what was changed and added here', () => {
    const base = [row('a'), row('b')]
    expect(
      over([row('a', 'typed'), row('b'), row('mine')], base, [...base, row('theirs')]),
    ).toEqual([row('a', 'typed'), row('b'), row('mine'), row('theirs')])
  })

  it('leaves out what either removed, and takes a change made elsewhere to a row left alone', () => {
    const base = [row('a'), row('b'), row('c')]
    expect(over([row('a'), row('b')], base, [row('a', 'newer'), row('c')])).toEqual([
      row('a', 'newer'),
    ])
  })
})
