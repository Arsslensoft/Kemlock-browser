import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isOffHere, setOffHere } from './passkey-prefs'
import { isNeverSave, neverSave } from './prefs'
import { installChromeMock, type ChromeMock } from './test/chrome-mock'

let mock: ChromeMock
beforeEach(() => {
  mock = installChromeMock()
})
afterEach(() => mock.uninstall())

describe('serialized storage read-modify-write mutations (KB-15)', () => {
  it('never loses concurrent neverSave writes', async () => {
    const hosts = ['a.example', 'b.example', 'c.example', 'd.example', 'e.example']
    await Promise.all(hosts.map((host) => neverSave(host)))
    for (const host of hosts) expect(await isNeverSave(host)).toBe(true)
  })

  it('never loses concurrent setOffHere writes', async () => {
    const hosts = ['one.example', 'two.example', 'three.example', 'four.example']
    await Promise.all(hosts.map((host) => setOffHere(host, true)))
    for (const host of hosts) expect(await isOffHere(host)).toBe(true)
    await Promise.all([setOffHere('two.example', false), setOffHere('five.example', true)])
    expect(await isOffHere('one.example')).toBe(true)
    expect(await isOffHere('two.example')).toBe(false)
    expect(await isOffHere('five.example')).toBe(true)
  })
})
