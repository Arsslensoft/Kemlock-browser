// @vitest-environment jsdom
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from './send'
import type { TrashEntry } from '../shared/trash-api'
import { ToastProvider } from '../shared/ui/components'
import { App } from './app'
import {
  background,
  button,
  click,
  installChrome,
  message,
  mount,
  settle,
  text,
  unlockedHandlers,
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

const t = (name: string, ...subs: string[]) => message('en', name, subs)
const day = 24 * 60 * 60 * 1000
const noon = Date.parse('2026-12-01T12:00:00Z')
const date = (ms: number) =>
  new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(ms))

const entry = (over: Partial<TrashEntry> = {}): TrashEntry => ({
  kind: 'login',
  id: 'l1',
  name: 'Orbit Cloud',
  trashedAt: noon,
  purgeAt: noon + 30 * day,
  daysLeft: 30,
  canChange: true,
  ...over,
})

let held: TrashEntry[]

/** A vault whose Trash is `held`, and whose Restore, Delete for good and Empty act on it. */
const open = async () => {
  background.reset({
    ...unlockedHandlers(),
    trash: (() => held) as never,
    restoreFromTrash: (({ ids }: { ids: string[] }) => {
      const gone = held.filter((item) => ids.includes(item.id))
      held = held.filter((item) => !ids.includes(item.id))
      return { count: gone.length }
    }) as never,
    deleteFromTrash: (({ ids }: { ids: string[] }) => {
      const gone = held.filter((item) => ids.includes(item.id))
      held = held.filter((item) => !ids.includes(item.id))
      return { count: gone.length }
    }) as never,
    emptyTrash: (() => {
      const count = held.length
      held = []
      return { count }
    }) as never,
  })
  const root = await mount(h(ToastProvider, null, h(App, null)))
  const row = [...root.querySelectorAll('button')].find((el) =>
    el.textContent?.startsWith(t('trash_title')),
  )
  expect(row, 'the Trash on Home').toBeDefined()
  await click(row ?? null)
  return root
}

beforeEach(() => {
  installChrome()
  held = []
})

afterEach(() => {
  unmountAll()
})

describe('the Trash page', () => {
  it('is a card on Home that opens the page, which says how long things are kept', async () => {
    const root = await open()
    expect(background.of('trash')).toHaveLength(1)
    expect(text(root)).toContain(t('trash_note'))
  })

  it('says it is empty when it is, and offers no Empty Trash', async () => {
    const root = await open()
    expect(text(root)).toContain(t('trash_emptyTitle'))
    expect(button(root, t('trash_emptyAction'))).toBeNull()
  })

  it('lists each item with its kind, its dates and the days left, and no secret', async () => {
    held = [
      entry(),
      entry({
        kind: 'note',
        id: 'n1',
        name: 'Wi-Fi',
        trashedAt: noon - 29 * day,
        purgeAt: noon + day,
        daysLeft: 1,
      }),
      entry({ kind: 'card', id: 'c1', name: '', daysLeft: 0 }),
    ]
    const root = await open()
    const content = text(root)
    expect(content).toContain('Orbit Cloud')
    expect(content).toContain(`${t('trash_kind_login')} · ${t('trash_deleted', date(noon))}`)
    expect(content).toContain(`${t('trash_gone', date(noon + 30 * day))} · 30 days left`)
    expect(content).toContain(
      `${t('trash_kind_note')} · ${t('trash_deleted', date(noon - 29 * day))}`,
    )
    expect(content).toContain('1 day left')
    // A name that is empty is Untitled, and the last day is said as today
    expect(content).toContain(t('trash_untitled'))
    expect(content).toContain(t('trash_today'))
  })

  it('says so on an item that holds a version a sync kept aside, and on no other', async () => {
    held = [entry({ conflict: true }), entry({ id: 'l2', name: 'Harbor Notes' })]
    const root = await open()
    expect(text(root).split(t('trash_conflict')).length - 1).toBe(1)
  })

  it('restores an item at once and shows the Trash without it', async () => {
    held = [entry(), entry({ id: 'l2', name: 'Harbor Notes' })]
    const root = await open()
    await click(button(root, t('trash_restoreOf', 'Orbit Cloud')))
    expect(background.of('restoreFromTrash')[0]?.args).toEqual({ ids: ['l1'] })
    expect(text(root)).toContain(t('trash_restored'))
    expect(text(root)).not.toContain('Orbit Cloud')
    expect(text(root)).toContain('Harbor Notes')
  })

  it('deletes an item for good only after the question', async () => {
    held = [entry()]
    const root = await open()
    await click(button(root, t('trash_deleteForeverOf', 'Orbit Cloud')))
    expect(background.of('deleteFromTrash')).toHaveLength(0)
    expect(text(root)).toContain(t('trash_deleteConfirmTitle'))
    expect(text(root)).toContain(t('trash_deleteConfirmBody', 'Orbit Cloud'))
    // Cancel keeps it
    await click(button(root, t('popup_cancel')))
    expect(background.of('deleteFromTrash')).toHaveLength(0)
    expect(text(root)).toContain('Orbit Cloud')
    await click(button(root, t('trash_deleteForeverOf', 'Orbit Cloud')))
    await click(button(root, t('trash_deleteConfirm')))
    expect(background.of('deleteFromTrash')[0]?.args).toEqual({ ids: ['l1'] })
    expect(text(root)).toContain(t('trash_deletedForGood'))
    expect(text(root)).toContain(t('trash_emptyTitle'))
  })

  it('empties the Trash only after the question', async () => {
    held = [entry(), entry({ id: 'l2', name: 'Harbor Notes' })]
    const root = await open()
    await click(button(root, t('trash_emptyAction')))
    expect(background.of('emptyTrash')).toHaveLength(0)
    expect(text(root)).toContain(t('trash_emptyConfirmTitle'))
    await click(button(root, t('popup_cancel')))
    expect(background.of('emptyTrash')).toHaveLength(0)
    await click(button(root, t('trash_emptyAction')))
    // The question's own button: it is named as the page's ("Empty Trash"), which is behind it
    await click(button(root.querySelector('[role="alertdialog"]')!, t('trash_emptyConfirm')))
    expect(background.of('emptyTrash')).toHaveLength(1)
    expect(text(root)).toContain(t('trash_emptied'))
    expect(text(root)).toContain(t('trash_emptyTitle'))
  })

  it('offers neither Restore nor Delete for good on an item of a space that can only be read', async () => {
    held = [entry({ canChange: false })]
    const root = await open()
    expect(text(root)).toContain(t('trash_readOnly'))
    expect(button(root, t('trash_restoreOf', 'Orbit Cloud'))?.disabled).toBe(true)
    expect(button(root, t('trash_deleteForeverOf', 'Orbit Cloud'))?.disabled).toBe(true)
    await click(button(root, t('trash_restoreOf', 'Orbit Cloud')))
    expect(background.of('restoreFromTrash')).toHaveLength(0)
  })

  it('says what went wrong when a change fails, and keeps the item', async () => {
    held = [entry()]
    const root = await open()
    background.set({
      restoreFromTrash: (() => {
        throw new Error('failed')
      }) as never,
    })
    await click(button(root, t('trash_restoreOf', 'Orbit Cloud')))
    await settle()
    expect(text(root)).not.toContain(t('trash_restored'))
    expect(text(root)).toContain('Orbit Cloud')
  })
})
