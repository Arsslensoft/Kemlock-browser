import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LoginView, NoteView } from '../shared/api'
import type { TrashCount, TrashEntry } from '../shared/trash-api'
import { content, harness, menuFrame, setup, start, useClock, type Harness } from './test/harness'

const day = 24 * 60 * 60 * 1000

let h: Harness
beforeEach(async () => {
  useClock()
  h = await harness({ unlocked: true })
})
afterEach(() => {
  vi.useRealTimers()
  h.done()
})

const trash = () => h.ok<TrashEntry[]>({ kind: 'trash' })
const logins = () => h.ok<LoginView[]>({ kind: 'logins' })
const notes = () => h.ok<NoteView[]>({ kind: 'notes' })
const saveNote = (title: string) =>
  h.ok<NoteView>({ kind: 'saveNote', id: null, input: { title, text: 'secret words' } })
const syncSoon = () => h.mock.alarms.has('kemlock-sync-soon')

describe('deleting an item', () => {
  it('moves it to the Trash, where it is listed with its dates and no secret', async () => {
    const note = await saveNote('Wi-Fi')
    await h.ok({ kind: 'deleteNote', id: note.id })
    expect(await notes()).toEqual([])
    const [entry, ...rest] = await trash()
    expect(rest).toEqual([])
    expect(entry).toMatchObject({
      kind: 'note',
      id: note.id,
      name: 'Wi-Fi',
      trashedAt: start,
      purgeAt: start + 30 * day,
      daysLeft: 30,
      canChange: true,
    })
    expect(JSON.stringify(entry)).not.toContain('secret words')
  })

  it('does that for a login too, and the most recent comes first', async () => {
    const [login] = await logins()
    await h.ok({ kind: 'deleteLogin', id: login.id })
    // A minute on: a day without use would lock the vault (the idle time)
    vi.setSystemTime(start + 60_000)
    const note = await saveNote('Later')
    await h.ok({ kind: 'deleteNote', id: note.id })
    expect((await trash()).map((entry) => [entry.kind, entry.id])).toEqual([
      ['note', note.id],
      ['login', login.id],
    ])
  })
})

describe('restoring from the Trash', () => {
  it('puts the item back, tells sync and leaves the Trash without it', async () => {
    const note = await saveNote('Wi-Fi')
    await h.ok({ kind: 'deleteNote', id: note.id })
    h.mock.alarms.delete('kemlock-sync-soon')
    expect(await h.ok<TrashCount>({ kind: 'restoreFromTrash', ids: [note.id] })).toEqual({
      count: 1,
    })
    expect((await notes()).map((item) => item.title)).toEqual(['Wi-Fi'])
    expect(await trash()).toEqual([])
    expect(syncSoon()).toBe(true)
  })

  it('counts only what was in the Trash, and tells sync only of a change', async () => {
    const note = await saveNote('Wi-Fi')
    h.mock.alarms.delete('kemlock-sync-soon')
    expect(await h.ok<TrashCount>({ kind: 'restoreFromTrash', ids: [note.id, 'nope'] })).toEqual({
      count: 0,
    })
    expect(syncSoon()).toBe(false)
  })
})

describe('deleting for good', () => {
  it('takes the item out of the Trash for good and tells sync', async () => {
    const note = await saveNote('Wi-Fi')
    await h.ok({ kind: 'deleteNote', id: note.id })
    h.mock.alarms.delete('kemlock-sync-soon')
    expect(await h.ok<TrashCount>({ kind: 'deleteFromTrash', ids: [note.id] })).toEqual({
      count: 1,
    })
    expect(await trash()).toEqual([])
    expect(await notes()).toEqual([])
    expect(syncSoon()).toBe(true)
    // There is nothing left to restore
    expect(await h.ok<TrashCount>({ kind: 'restoreFromTrash', ids: [note.id] })).toEqual({
      count: 0,
    })
  })

  it('never deletes an item that is not in the Trash', async () => {
    const note = await saveNote('Keep me')
    expect(await h.ok<TrashCount>({ kind: 'deleteFromTrash', ids: [note.id] })).toEqual({
      count: 0,
    })
    expect((await notes()).map((item) => item.title)).toEqual(['Keep me'])
  })

  it('empties the Trash and leaves the live items', async () => {
    const keep = await saveNote('Keep me')
    const one = await saveNote('One')
    const two = await saveNote('Two')
    await h.ok({ kind: 'deleteNote', id: one.id })
    await h.ok({ kind: 'deleteNote', id: two.id })
    h.mock.alarms.delete('kemlock-sync-soon')
    expect(await h.ok<TrashCount>({ kind: 'emptyTrash' })).toEqual({ count: 2 })
    expect(await trash()).toEqual([])
    expect((await notes()).map((item) => item.id)).toEqual([keep.id])
    expect(syncSoon()).toBe(true)
    // An empty Trash changes nothing, and sync is not told
    h.mock.alarms.delete('kemlock-sync-soon')
    expect(await h.ok<TrashCount>({ kind: 'emptyTrash' })).toEqual({ count: 0 })
    expect(syncSoon()).toBe(false)
  })
})

describe('the purge', () => {
  it('deletes what is 30 days old as the vault opens, and keeps the rest', async () => {
    const old = await saveNote('Old')
    await h.ok({ kind: 'deleteNote', id: old.id })
    vi.setSystemTime(start + 10 * day)
    const recent = await saveNote('Recent')
    await h.ok({ kind: 'deleteNote', id: recent.id })
    await h.ok({ kind: 'lock' })
    vi.setSystemTime(start + 31 * day)
    await h.ok({ kind: 'unlock', password: 'correct horse' })
    const left = await trash()
    expect(left.map((entry) => entry.id)).toEqual([recent.id])
    expect(left[0]).toMatchObject({ daysLeft: 9 })
  })
})

describe('who may ask', () => {
  const requests = [
    { kind: 'trash' },
    { kind: 'restoreFromTrash', ids: ['x'] },
    { kind: 'deleteFromTrash', ids: ['x'] },
    { kind: 'emptyTrash' },
  ]

  it('is the popup and the setup tab, and nothing else', async () => {
    for (const message of requests) {
      expect(await h.send(message, menuFrame)).toEqual({ ok: false, error: 'refused' })
      expect(await h.send(message, content('https://example.com/'))).toEqual({
        ok: false,
        error: 'refused',
      })
      expect(await h.send(message, setup)).not.toEqual({ ok: false, error: 'refused' })
    }
  })

  it('answers locked while the vault is shut, and changes nothing', async () => {
    const note = await saveNote('Wi-Fi')
    await h.ok({ kind: 'deleteNote', id: note.id })
    await h.ok({ kind: 'lock' })
    for (const message of requests)
      expect(await h.send(message), message.kind).toEqual({ ok: false, error: 'locked' })
    await h.ok({ kind: 'unlock', password: 'correct horse' })
    expect((await trash()).map((entry) => entry.id)).toEqual([note.id])
  })

  it('refuses a request that is malformed', async () => {
    expect(await h.send({ kind: 'restoreFromTrash', ids: 'a' })).toEqual({
      ok: false,
      error: 'malformed',
    })
    expect(await h.send({ kind: 'deleteFromTrash' })).toEqual({ ok: false, error: 'malformed' })
  })
})
