import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installChromeMock, type ChromeMock } from './test/chrome-mock'
import {
  maxAllBytes,
  maxFramesPerTab,
  maxTabBytes,
  TabStore,
  type FrameRecord,
  type PendingLogin,
} from './tabs'

let mock: ChromeMock
beforeEach(() => {
  mock = installChromeMock()
})
afterEach(() => mock.uninstall())

const frame: FrameRecord = {
  origin: 'https://a.example',
  address: 'https://a.example/',
  fields: [],
}
const pending: PendingLogin = {
  username: 'u',
  password: 'p',
  frameId: 0,
  address: 'https://a.example/',
  host: 'a.example',
  at: 1,
}

describe('TabStore', () => {
  it('keeps each tab apart, in session storage', async () => {
    const tabs = new TabStore()
    await tabs.update(1, (s) => void (s.frames[0] = frame))
    await tabs.update(2, (s) => void (s.pending = pending))
    expect(Object.keys((await tabs.get(1)).frames)).toEqual(['0'])
    expect((await tabs.get(2)).pending?.username).toBe('u')
    expect((await tabs.get(3)).frames).toEqual({})
    expect((await tabs.tabIds()).sort()).toEqual([1, 2])
    expect(mock.session.has('kemlock_tabs')).toBe(true)
  })

  it('does not lose a change when several come together', async () => {
    const tabs = new TabStore()
    await Promise.all(
      [0, 1, 2, 3, 4].map((id) =>
        tabs.update(
          1,
          (s) => void (s.frames[id] = { ...frame, address: `https://a.example/${id}` }),
        ),
      ),
    )
    expect(Object.keys((await tabs.get(1)).frames)).toHaveLength(5)
  })

  it('forgets frames, secrets and tabs', async () => {
    const tabs = new TabStore()
    await tabs.update(1, (s) => {
      s.frames[0] = frame
      s.menu = { frameId: 0, fieldId: 'f', token: 'tok', at: 1 }
      s.pending = pending
    })
    await tabs.forgetFrames(1)
    expect(await tabs.get(1)).toMatchObject({ frames: {}, pending: { username: 'u' } })
    await tabs.update(1, (s) => void (s.frames[0] = frame))
    await tabs.clearSecrets()
    expect(await tabs.get(1)).toEqual({ frames: { 0: frame } })
    await tabs.remove(1)
    expect(await tabs.tabIds()).toEqual([])
    await tabs.update(5, (s) => void (s.frames[0] = frame))
    await tabs.clear()
    expect(await tabs.tabIds()).toEqual([])
  })

  it('forgets one frame, and the menu it opened, and no other', async () => {
    const tabs = new TabStore()
    await tabs.update(1, (s) => {
      s.frames[0] = frame
      s.frames[3] = frame
      s.menu = { frameId: 3, fieldId: 'f', token: 'tok', at: 1 }
    })
    await tabs.forgetFrame(1, 0)
    expect(await tabs.get(1)).toMatchObject({ frames: { 3: frame }, menu: { frameId: 3 } })
    await tabs.forgetFrame(1, 3)
    expect(await tabs.get(1)).toEqual({ frames: {} })
  })

  it('keeps a frame that reported again from another document than the one found gone', async () => {
    const tabs = new TabStore()
    await tabs.update(1, (s) => void (s.frames[0] = { ...frame, documentId: 'new' }))
    await tabs.forgetFrame(1, 0, 'old')
    expect((await tabs.get(1)).frames[0]).toMatchObject({ documentId: 'new' })
    await tabs.forgetFrame(1, 0, 'new')
    expect((await tabs.get(1)).frames).toEqual({})
  })

  it('keeps what a page’s frames say within what the session storage can spare', async () => {
    const tabs = new TabStore()
    const rules = 'x'.repeat(100_000)
    const big: FrameRecord = { ...frame, fields: [{ id: 'f', kind: 'newPassword', rules }] }
    for (let tab = 1; tab <= 20; tab += 1)
      await tabs.update(tab, (s) => {
        s.frames[0] = frame
        for (let id = 1; id <= 10; id += 1) s.frames[id] = big
      })
    const kept = JSON.stringify(mock.session.get('kemlock_tabs'))
    expect(kept.length).toBeLessThanOrEqual(maxAllBytes + 1024)
    expect(JSON.stringify(await tabs.get(1)).length).toBeLessThanOrEqual(maxTabBytes)
    expect((await tabs.get(20)).frames[0]).toBeDefined()
  })

  it('weighs many short values as the browser does, not by their length as JSON', async () => {
    const tabs = new TabStore()
    const many: FrameRecord = {
      ...frame,
      fields: Array.from({ length: 1500 }, (_, i) => ({ id: `f${i}`, kind: 'newPassword' })),
    }
    // Far under the cap as characters, and over it as values held in memory
    expect(JSON.stringify(many).length).toBeLessThan(maxTabBytes / 4)
    await tabs.update(1, (s) => {
      s.frames[0] = frame
      s.frames[1] = many
    })
    expect((await tabs.get(1)).frames[1]).toBeUndefined()
    expect((await tabs.get(1)).frames[0]).toEqual(frame)
  })

  it('caps tracked frames per tab while preserving frame 0 (KB-6)', async () => {
    const tabs = new TabStore()
    await tabs.update(1, (s) => {
      for (let i = 0; i < maxFramesPerTab + 20; i += 1) {
        s.frames[i] = { ...frame, address: `https://a.example/${i}` }
      }
    })
    const state = await tabs.get(1)
    expect(Object.keys(state.frames)).toHaveLength(maxFramesPerTab)
    expect(state.frames[0]).toBeDefined()
  })

  it('keeps tab state and secrets in memory only when session storage is not trusted (KB-8)', async () => {
    const tabs = new TabStore()
    await tabs.setSessionTrusted(false)
    await tabs.update(1, (s) => {
      s.frames[0] = frame
      s.menu = { frameId: 0, fieldId: 'f', token: 'secret-token', at: 1 }
      s.pending = pending
    })
    expect(mock.session.has('kemlock_tabs')).toBe(false)
    expect((await tabs.get(1)).pending?.password).toBe('p')
    expect((await tabs.get(1)).menu?.token).toBe('secret-token')
  })
})
