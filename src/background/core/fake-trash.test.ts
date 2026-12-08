import { describe, expect, it } from 'vitest'
import { FakeCore } from './fake'
import { FakeTrash, trashDays, type TrashedItem } from './fake-trash'

const day = 24 * 60 * 60 * 1000
const start = 1_800_000_000_000

/** A fake core with a clock the test sets, and an open vault of sample data. */
async function open() {
  const clock = { at: start }
  const core = new FakeCore({ sample: true, now: () => clock.at })
  await core.unlock('correct horse')
  return { core, clock }
}

describe('the fake core’s Trash', () => {
  it('keeps a deleted login out of the list and in the Trash, and Restore brings it back where it was', async () => {
    const { core } = await open()
    const before = (await core.logins()).map((login) => login.id)
    const target = before[0]!
    await core.deleteLogin(target)
    expect((await core.logins()).map((login) => login.id)).toEqual(before.slice(1))
    expect(await core.trash()).toMatchObject([{ kind: 'login', id: target, daysLeft: 30, canChange: true }])
    expect(await core.restoreFromTrash([target])).toEqual({ count: 1 })
    expect((await core.logins()).map((login) => login.id)).toEqual(before)
    expect(await core.trash()).toEqual([])
  })

  it('does it for notes, cards and identities, and Delete for good ends them', async () => {
    const { core } = await open()
    const note = await core.saveNote(null, { title: 'Wi-Fi', text: 'x' })
    const card = await core.saveCard(null, { name: 'Visa', number: '4111111111111111' })
    const me = await core.saveIdentity(null, { name: 'Me', email: 'me@orbit.test' })
    await core.deleteNote(note.id)
    await core.deleteCard(card.id)
    await core.deleteIdentity(me.id)
    expect((await core.trash()).map((entry) => entry.kind).sort()).toEqual(['card', 'identity', 'note'])
    expect(await core.deleteFromTrash([card.id, 'nope'])).toEqual({ count: 1 })
    expect(await core.restoreFromTrash([note.id])).toEqual({ count: 1 })
    expect((await core.notes()).map((held) => held.title)).toEqual(['Wi-Fi'])
    expect(await core.cards()).toEqual([])
    expect((await core.trash()).map((entry) => entry.id)).toEqual([me.id])
    expect(await core.emptyTrash()).toEqual({ count: 1 })
    expect(await core.identities()).toEqual([])
    expect(await core.trash()).toEqual([])
  })

  it('moves an MFA code to the Trash, and Restore brings it back where it was (the popup deletes codes)', async () => {
    const { core } = await open()
    // The sample has one code: the second shows that Restore puts the first back in its place
    await core.addCode('otpauth://totp/Mail:me?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Mail')
    const before = (await core.codes()).map((code) => code.id)
    expect(before.length).toBeGreaterThan(1)
    const target = before[0]!
    await core.deleteCode(target)
    expect((await core.codes()).map((code) => code.id)).toEqual(before.slice(1))
    expect(await core.trash()).toMatchObject([{ kind: 'code', id: target, daysLeft: 30, canChange: true }])
    expect(await core.restoreFromTrash([target])).toEqual({ count: 1 })
    expect((await core.codes()).map((code) => code.id)).toEqual(before)
    await core.deleteCode(target)
    expect(await core.deleteFromTrash([target])).toEqual({ count: 1 })
    expect((await core.codes()).map((code) => code.id)).toEqual(before.slice(1))
  })

  it('counts the days left from the clock, and purges at 30 when the vault opens', async () => {
    const { core, clock } = await open()
    const note = await core.saveNote(null, { title: 'Old', text: 'x' })
    await core.deleteNote(note.id)
    clock.at = start + 10 * day + 1
    expect((await core.trash())[0]).toMatchObject({ daysLeft: 20, trashedAt: start, purgeAt: start + trashDays * day })
    await core.lock()
    clock.at = start + 29 * day
    await core.unlock('correct horse')
    expect(await core.trash()).toHaveLength(1)
    await core.lock()
    clock.at = start + 30 * day
    await core.unlock('correct horse')
    expect(await core.trash()).toEqual([])
    expect(await core.notes()).toEqual([])
  })

  it('does nothing for a login that is not there', async () => {
    const { core } = await open()
    await expect(core.deleteLogin('nope')).rejects.toThrow()
    expect(await core.trash()).toEqual([])
  })
})

describe('FakeTrash', () => {
  const item = (id: string, over: Partial<TrashedItem> = {}): TrashedItem => ({
    kind: 'note',
    id,
    name: id,
    put: () => undefined,
    drop: () => undefined,
    ...over,
  })

  it('leaves an item of a space that may not be changed alone, whatever is asked', () => {
    let at = start
    const trash = new FakeTrash(() => at)
    trash.add(item('a', { readOnly: true }))
    trash.add(item('b'))
    expect(trash.list().map((entry) => [entry.id, entry.canChange])).toEqual([
      ['a', false],
      ['b', true],
    ])
    expect(trash.restore(['a'])).toEqual({ count: 0 })
    expect(trash.deleteForever(['a'])).toEqual({ count: 0 })
    expect(trash.empty()).toEqual({ count: 1 })
    at += 40 * day
    expect(trash.purge()).toEqual({ count: 0 })
    expect(trash.has('a')).toBe(true)
  })

  it('runs what an item says when it is put back or goes for good', () => {
    const trash = new FakeTrash(() => start)
    const log: string[] = []
    trash.add(item('a', { put: () => log.push('put a'), drop: () => log.push('drop a') }))
    trash.add(item('b', { put: () => log.push('put b'), drop: () => log.push('drop b') }))
    trash.restore(['a'])
    trash.deleteForever(['b'])
    expect(log).toEqual(['put a', 'drop b'])
    expect(trash.list()).toEqual([])
  })

  it('lists the most recent first, and a day left is never over 30 or under 0', () => {
    let at = start
    const trash = new FakeTrash(() => at)
    trash.add(item('old'))
    at += day
    trash.add(item('new'))
    expect(trash.list().map((entry) => [entry.id, entry.daysLeft])).toEqual([
      ['new', 30],
      ['old', 29],
    ])
    at = start + 90 * day
    expect(trash.list().every((entry) => entry.daysLeft === 0)).toBe(true)
  })
})
