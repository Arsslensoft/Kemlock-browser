// "Never lock" keeps the open vault's sealed keys on this device, so a browser restart opens it again; every other time, and every
// lock, takes the copy away (docs/plans/add-browser-shell.md).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CoreApi } from '../shared/api'
import type { AutoLock } from './autolock'
import { installChromeMock, type ChromeMock } from './test/chrome-mock'
import { neverKey, sessionKey, VaultSession } from './vault'
import { sessionSealKeyName } from './core/session-key'

let mock: ChromeMock
beforeEach(() => {
  mock = installChromeMock()
})
afterEach(() => mock.uninstall())

/** A core that holds an open vault until it is locked, and opens it again only from the blob it last gave, under the key last set. */
function stubCore(autoLockMinutes: number) {
  const core = {
    unlocked: true,
    key: 'key-0',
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

function sessionOver(core: ReturnType<typeof stubCore>) {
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
  )
  const autoLock = { isExpired: async () => false, unlocked: async () => undefined, locked: async () => undefined }
  session.autoLock = autoLock as unknown as AutoLock
  return session
}

describe('never lock', () => {
  it('keeps one blob and its key on this device when the vault opens, and in the session too', async () => {
    const core = stubCore(-1)
    const session = sessionOver(core)
    await session.restore()
    await session.opened()
    const kept = mock.local.get(neverKey) as { blob: string; key: string }
    expect(kept.blob).toBe(core.blob)
    expect(kept.key).toBe(core.key)
    expect(mock.session.get(sessionKey)).toBe(kept.blob)
    expect(mock.session.get(sessionSealKeyName)).toBe(kept.key)
  })

  it('opens the vault again after a browser restart, which empties the session, and starts it over', async () => {
    const core = stubCore(-1)
    const session = sessionOver(core)
    await session.restore()
    await session.opened()
    const before = mock.local.get(neverKey) as { blob: string; key: string }
    // The browser restarts: the session is gone, the core starts locked
    mock.session.clear()
    core.unlocked = false
    const next = sessionOver(core)
    await next.restore()
    expect(core.unlocked).toBe(true)
    // Opened as an unlock is: a new key and blob, in the session and on the device
    const after = mock.local.get(neverKey) as { blob: string; key: string }
    expect(after.key).not.toBe(before.key)
    expect(mock.session.get(sessionKey)).toBe(after.blob)
  })

  it('is not kept for any other time, and a change to one takes the copy away', async () => {
    const core = stubCore(15)
    const session = sessionOver(core)
    await session.restore()
    await session.opened()
    expect(mock.local.has(neverKey)).toBe(false)
    core.minutes = -1
    await session.keepOnDisk()
    expect(mock.local.has(neverKey)).toBe(true)
    core.minutes = 0
    await session.keepOnDisk()
    expect(mock.local.has(neverKey)).toBe(false)
  })

  it('is taken away by a lock, so the password is needed after one', async () => {
    const core = stubCore(-1)
    const session = sessionOver(core)
    await session.restore()
    await session.opened()
    await session.lock()
    expect(mock.local.has(neverKey)).toBe(false)
    mock.session.clear()
    const next = sessionOver(core)
    await next.restore()
    expect(core.unlocked).toBe(false)
  })

  it('drops a copy that opens nothing (another vault’s, or an old one) and stays locked', async () => {
    const core = stubCore(-1)
    core.unlocked = false
    mock.local.set(neverKey, { blob: 'not-the-vault', key: 'key-9' })
    const session = sessionOver(core)
    await session.restore()
    expect(core.unlocked).toBe(false)
    expect(mock.local.has(neverKey)).toBe(false)
  })
})
