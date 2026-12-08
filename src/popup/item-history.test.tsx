// @vitest-environment jsdom
// The History section of an item's page, over a fake background: the versions newest first, what differs from the item now, a secret
// that stays dots until asked for, a conflict said as such, and Restore, which asks first.
import { h, type ComponentChild } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import historyEn from '../../locales/parts/history.en.json'
import historyFr from '../../locales/parts/history.fr.json'
import type * as Send from './send'
import type { ItemHistoryView, ItemRef } from '../shared/api'
import { ToastProvider } from '../shared/ui/components'
import { HistorySection, historyFieldName } from './item-history'
import {
  background,
  button,
  click,
  installChrome,
  mount,
  settle,
  text,
  unmountAll,
} from './testing'

vi.mock('./send', async (importActual) => {
  const actual = await importActual<typeof Send>()
  const { background } = await import('./testing')
  return {
    ...actual,
    ask: (...args: [string, Record<string, unknown>?]) => background.ask(...args),
  }
})

/** The strings of this stream, with their `{name}` placeholders filled in order of first appearance. */
const say = (lang: 'en' | 'fr', name: string, ...subs: (string | number)[]): string => {
  const raw = ((lang === 'en' ? historyEn : historyFr) as Record<string, string>)[name]
  if (raw === undefined) throw new Error(`no string ${name}`)
  const names: string[] = []
  return raw.replace(/\{(\w+)\}/g, (_, placeholder: string) => {
    if (!names.includes(placeholder)) names.push(placeholder)
    return String(subs[names.indexOf(placeholder)] ?? '')
  })
}
const t = (name: string, ...subs: (string | number)[]) => say('en', name, ...subs)

function installStrings(lang: 'en' | 'fr' = 'en') {
  installChrome(lang)
  const base = chrome.i18n.getMessage.bind(chrome.i18n)
  Object.assign(chrome.i18n, {
    getMessage: (name: string, subs?: string | string[]) =>
      name.startsWith('itemhist_')
        ? say(lang, name, ...(subs === undefined ? [] : Array.isArray(subs) ? subs : [subs]))
        : base(name, subs),
  })
}

beforeEach(() => {
  installStrings()
  background.reset()
})

afterEach(() => {
  unmountAll()
})

const page = (node: ComponentChild) => mount(h(ToastProvider, null, node))

const loginRef: ItemRef = { kind: 'login', id: 'l1' }

const history = (over: Partial<ItemHistoryView> = {}): ItemHistoryView => ({
  passwordsHidden: false,
  versions: [
    {
      index: 0,
      at: Date.UTC(2026, 11, 5, 9, 30),
      conflict: false,
      changes: [
        {
          key: 'username',
          kind: 'changed',
          secret: false,
          before: 'ada@example.org',
          after: 'ada@work.example',
        },
        { key: 'password', kind: 'changed', secret: true },
        { key: 'fields:PIN', kind: 'removed', secret: true },
      ],
    },
    {
      index: 1,
      at: Date.UTC(2026, 11, 1, 18, 3),
      conflict: true,
      changes: [{ key: 'note', kind: 'added', secret: false, after: 'new note' }],
    },
  ],
  ...over,
})

describe('the history section', () => {
  it('shows nothing while the item has no earlier version', async () => {
    background.reset({ itemHistory: (() => history({ versions: [] })) as never })

    const root = await page(h(HistorySection, { item: loginRef }))

    expect(text(root)).toBe('')
  })

  it('lists the versions newest first and says a lost sync was a change on two devices at once', async () => {
    background.reset({ itemHistory: (() => history()) as never })

    const root = await page(h(HistorySection, { item: loginRef }))

    expect(background.of('itemHistory')[0]?.args).toEqual({ ref: loginRef })
    expect(text(root)).toContain(t('itemhist_title'))
    expect(text(root)).toContain(t('itemhist_versions', 2))
    const heads = [...root.querySelectorAll('.history-head')]
    expect(heads).toHaveLength(2)
    expect(heads[0]?.textContent).not.toContain(t('itemhist_conflict'))
    expect(heads[1]?.textContent).toContain(t('itemhist_conflict'))
  })

  it('opens a version to what differs, with a secret as dots until Show asks for it', async () => {
    background.reset({
      itemHistory: (() => history()) as never,
      revealHistoryValue: (() => 'old-secret') as never,
      copy: () => undefined,
    })
    const root = await page(h(HistorySection, { item: loginRef }))

    await click(root.querySelectorAll('.history-head')[0] ?? null)

    expect(text(root)).toContain(t('itemhist_differs'))
    expect(text(root)).toContain(t('itemhist_field_username'))
    expect(text(root)).toContain('ada@example.org')
    expect(text(root)).toContain('ada@work.example')
    expect(text(root)).toContain('PIN')
    expect(text(root)).not.toContain('old-secret')
    expect(background.of('revealHistoryValue')).toHaveLength(0)

    await click(button(root, t('itemhist_showSecret', t('itemhist_field_password'))))
    expect(background.of('revealHistoryValue')[0]?.args).toEqual({
      ref: loginRef,
      index: 0,
      key: 'password',
    })
    expect(text(root)).toContain('old-secret')

    await click(button(root, t('itemhist_copySecret', t('itemhist_field_password'))))
    expect(background.of('copy')[0]?.args).toEqual({
      what: 'history',
      id: 'l1',
      ref: loginRef,
      index: 0,
      key: 'password',
    })
  })

  it('shows no Show or Copy for a secret when the space hides passwords', async () => {
    background.reset({ itemHistory: (() => history({ passwordsHidden: true })) as never })
    const root = await page(h(HistorySection, { item: loginRef }))

    await click(root.querySelectorAll('.history-head')[0] ?? null)

    expect(text(root)).toContain(t('itemhist_hiddenNote'))
    expect(button(root, t('itemhist_showSecret', t('itemhist_field_password')))).toBeNull()
    expect(button(root, t('itemhist_copySecret', t('itemhist_field_password')))).toBeNull()
  })

  it('asks before it restores, restores the version it names, and loads again', async () => {
    const reloaded = vi.fn()
    background.reset({
      itemHistory: (() => history()) as never,
      restoreHistory: (() => undefined) as never,
    })
    const root = await page(h(HistorySection, { item: loginRef, onChanged: reloaded }))
    await click(root.querySelectorAll('.history-head')[0] ?? null)

    await click(button(root, t('itemhist_restore')))
    expect(text(root)).toContain(t('itemhist_restoreTitle'))
    expect(background.of('restoreHistory')).toHaveLength(0)

    await click(button(root, t('itemhist_cancel')))
    expect(background.of('restoreHistory')).toHaveLength(0)

    await click(button(root, t('itemhist_restore')))
    await click(button(root, t('itemhist_restoreConfirm')))
    expect(background.of('restoreHistory')[0]?.args).toEqual({
      ref: loginRef,
      index: 0,
      at: Date.UTC(2026, 11, 5, 9, 30),
    })
    expect(reloaded).toHaveBeenCalled()
    expect(background.of('itemHistory').length).toBeGreaterThan(1)
  })

  it('offers no Restore on an item that can’t be changed', async () => {
    background.reset({ itemHistory: (() => history()) as never })
    const root = await page(h(HistorySection, { item: loginRef, readOnly: true }))

    await click(root.querySelectorAll('.history-head')[0] ?? null)
    await settle()

    expect(button(root, t('itemhist_restore'))).toBeNull()
  })
})

describe('the names of fields', () => {
  it('uses the message of a known key, the name of a custom field, and a key it does not know as it is', () => {
    expect(historyFieldName('username')).toBe(t('itemhist_field_username'))
    expect(historyFieldName('fields:Employee ID')).toBe('Employee ID')
    expect(historyFieldName('fields:PIN#2')).toBe('PIN')
    expect(historyFieldName('fields:Room #5')).toBe('Room #5')
    expect(historyFieldName('colour')).toBe('colour')
  })
})

describe('in French', () => {
  it('says the history in French', async () => {
    installStrings('fr')
    background.reset({ itemHistory: (() => history()) as never })

    const root = await page(h(HistorySection, { item: loginRef }))

    expect(text(root)).toContain(say('fr', 'itemhist_title'))
    expect(text(root)).toContain(say('fr', 'itemhist_versions', 2))
    expect(text(root)).toContain(say('fr', 'itemhist_conflict'))
  })
})
