// "Never lock" keeps the open vault's sealed keys on this device, so a browser restart opens it again; every other time, and every
// lock, takes the copy away (docs/plans/add-browser-shell.md).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CoreApi } from '../shared/api'
import type { AutoLock } from './autolock'
import { installChromeMock, type ChromeMock } from './test/chrome-mock'
import { draftStorageKeys } from '../shared/drafts'
import { neverKey, sessionKey, VaultSession } from './vault'
import { newSessionSealKey, sessionSealKeyName } from './core/session-key'
import { wrapperOver, type WrapKeyStore } from './core/never-key'

/** The wrapping key in memory, as IndexedDB keeps it, and how often it was dropped. */
function memoryStore() {
  const held: { key: CryptoKey | undefined; drops: number } = { key: undefined, drops: 0 }
  const store: WrapKeyStore = {
    load: async () => held.key,
    save: async (key) => {
      held.key = key
    },
    drop: async () => {
      held.key = undefined
      held.drops += 1
    },
  }
  return { held, store }
}

let mock: ChromeMock
beforeEach(() => {
  mock = installChromeMock()
})
afterEach(() => mock.uninstall())

/** A core that holds an open vault until it is locked, and opens it again only from the blob it last gave, under the key last set. */
function stubCore(autoLockMinutes: number) {
  const core = {
    unlocked: true,
    key: newSessionSealKey(),
    blob: '',
    minutes: autoLockMinutes,
    sealed: 0,
    state: async () => ({ exists: true, unlocked: core.unlocked, wrongPasswords: 0 }),
    settings: async () => ({ autoLockMinutes: core.minutes }),
    setSessionKey: async (key: string) => {
      core.key = key
    },
    exportSession: async () => {
      core.sealed += 1
      core.blob = `blob-${core.key}-${core.sealed}`
      return core.blob
    },
    restoreSession: async (blob: string) => {
      const ok = blob === core.blob && !core.unlocked
      if (ok) core.unlocked = true
      return ok
    },
    lock: async () => {
      core.unlocked = false
    },
  }
  return core
}

function sessionOver(core: ReturnType<typeof stubCore>, store: WrapKeyStore = memoryStore().store) {
  const toolbar = {
    setIcon: async () => undefined,
    clearBadges: async () => undefined,
  }
  const sync = {
    opened: async () => undefined,
    restored: async () => undefined,
    closed: async () => undefined,
  }
  const tabs = {
    tabIds: async () => [],
    clearSecrets: async () => undefined,
    setSessionTrusted: async () => undefined,
  }
  const session = new VaultSession(
    core as unknown as CoreApi,
    toolbar as never,
    sync as never,
    tabs as never,
    wrapperOver(store),
  )
  const autoLock = {
    isExpired: async () => false,
    unlocked: async () => undefined,
    locked: async () => undefined,
  }
  session.autoLock = autoLock as unknown as AutoLock
  return session
}

describe('never lock', () => {
  it('drops what a form kept when the worker starts and the vault stays locked', async () => {
    const core = stubCore(10)
    core.unlocked = false
    for (const key of draftStorageKeys) mock.session.set(key, 'kept')
    await sessionOver(core).restore()
    for (const key of draftStorageKeys) expect(mock.session.has(key)).toBe(false)
  })

  it('keeps one blob on this device when the vault opens, with its key wrapped, and in the session too', async () => {
    const core = stubCore(-1)
    const { store, held } = memoryStore()
    const session = sessionOver(core, store)
    await session.restore()
    await session.opened()
    const kept = mock.local.get(neverKey) as { blob: string; wrapped: string; key?: string }
    expect(kept.blob).toBe(core.blob)
    // The key is not in storage.local in the clear, and the key that wraps it can't be read out
    expect(kept.key).toBeUndefined()
    expect(kept.wrapped).not.toContain(core.key)
    expect(held.key?.extractable).toBe(false)
    expect(mock.session.get(sessionKey)).toBe(kept.blob)
    expect(mock.session.get(sessionSealKeyName)).toBe(core.key)
  })

  it('opens the vault again after a browser restart, which empties the session, with the same key', async () => {
    const core = stubCore(-1)
    const { store } = memoryStore()
    const session = sessionOver(core, store)
    await session.restore()
    await session.opened()
    const keyBefore = core.key
    // The browser restarts: the session is gone, the core starts locked
    mock.session.clear()
    core.unlocked = false
    core.key = newSessionSealKey()
    const next = sessionOver(core, store)
    await next.restore()
    expect(core.unlocked).toBe(true)
    // The key is not turned over at an open, and the session holds the blob again
    expect(core.key).toBe(keyBefore)
    const after = mock.local.get(neverKey) as { blob: string }
    expect(mock.session.get(sessionKey)).toBe(after.blob)
  })

  it('does not open from a copy whose wrapping key is gone, and drops it', async () => {
    const core = stubCore(-1)
    const { store } = memoryStore()
    const session = sessionOver(core, store)
    await session.restore()
    await session.opened()
    mock.session.clear()
    core.unlocked = false
    await store.drop()
    await sessionOver(core, store).restore()
    expect(core.unlocked).toBe(false)
    expect(mock.local.has(neverKey)).toBe(false)
  })

  it('is not kept for any other time, and a change to one takes the copy and its key away', async () => {
    const core = stubCore(15)
    const { store, held } = memoryStore()
    const session = sessionOver(core, store)
    await session.restore()
    await session.opened()
    expect(mock.local.has(neverKey)).toBe(false)
    core.minutes = -1
    await session.keepOnDisk()
    expect(mock.local.has(neverKey)).toBe(true)
    expect(held.key).toBeDefined()
    core.minutes = 0
    await session.keepOnDisk()
    expect(mock.local.has(neverKey)).toBe(false)
    expect(held.key).toBeUndefined()
  })

  it('is taken away by a lock, so the password is needed after one', async () => {
    const core = stubCore(-1)
    const { store, held } = memoryStore()
    const session = sessionOver(core, store)
    await session.restore()
    await session.opened()
    await session.lock()
    expect(mock.local.has(neverKey)).toBe(false)
    expect(held.key).toBeUndefined()
    mock.session.clear()
    const next = sessionOver(core, store)
    await next.restore()
    expect(core.unlocked).toBe(false)
  })

  it('takes the kept session away before it waits for the core to lock', async () => {
    const core = stubCore(-1)
    const { store } = memoryStore()
    const session = sessionOver(core, store)
    await session.restore()
    await session.opened()
    let kept: boolean | undefined
    const lock = core.lock.bind(core)
    core.lock = async () => {
      kept = mock.local.has(neverKey) || mock.session.has(sessionKey)
      await lock()
    }
    await session.lock()
    expect(kept).toBe(false)
  })

  it('drops a copy that opens nothing (another vault’s, or an old one) and stays locked', async () => {
    const core = stubCore(-1)
    core.unlocked = false
    mock.local.set(neverKey, { blob: 'not-the-vault', wrapped: 'AAAA' })
    const session = sessionOver(core)
    await session.restore()
    expect(core.unlocked).toBe(false)
    expect(mock.local.has(neverKey)).toBe(false)
  })

  it('still opens from the older copy, whose key is in the clear, and writes it wrapped', async () => {
    const core = stubCore(-1)
    core.unlocked = false
    core.blob = 'old-blob'
    const key = newSessionSealKey()
    mock.local.set(neverKey, { blob: 'old-blob', key })
    const session = sessionOver(core)
    await session.restore()
    expect(core.unlocked).toBe(true)
    const after = mock.local.get(neverKey) as { wrapped?: string; key?: string }
    expect(after.key).toBeUndefined()
    expect(after.wrapped).toBeDefined()
  })
})
