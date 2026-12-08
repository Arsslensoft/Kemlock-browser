// The vault's life in the browser (design decision 5): unlocked, its keys sealed by the core are kept
// in storage.session (memory only, trusted contexts only) so a stopped and restarted worker opens it
// again; locking clears them. Idle, screen lock and sleep end in `lock` too.
import type { CoreApi } from '../shared/api'
import type { ToContent } from '../shared/messages'
import { broadcastLocked } from '../shared/vault-lock'
import { lockNever, type AutoLock } from './autolock'
import { limitSessionToTrusted } from '../shared/capabilities'
import { newSessionSealKey, sessionSealKeyName } from './core/session-key'
import { dropPasskeyScripts } from './passkey-scripts'
import { dropContentScripts } from './site-access'
import type { SyncScheduler } from './sync'
import type { TabStore } from './tabs'
import type { Toolbar } from './toolbar'

export const sessionKey = 'kemlock_session'

/**
 * What "never lock" keeps in `storage.local`, `{ blob, key }`: the open vault's sealed keys and the key that seals them, so that a
 * browser restart opens the vault again without the password. The two together are the vault's key in all but name, kept on this
 * device unprotected: that is what the setting's warning says. Locking, choosing another time and removing Kemlock delete it.
 */
export const neverKey = 'kemlock_never_open'

const isNeverCopy = (value: unknown): value is { blob: string; key: string } =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as { blob?: unknown }).blob === 'string' &&
  typeof (value as { key?: unknown }).key === 'string'

/** The IndexedDB database the core keeps the sign-in's device keys in (core/lib/src/js/device_keys.dart). */
export const deviceKeysDatabase = 'kemlock-device-keys'

/** Deletes the device keys' database; it never fails, and never waits on a connection that stays open. */
function deleteDeviceKeys(): Promise<void> {
  if (typeof indexedDB === 'undefined') return Promise.resolve()
  return new Promise((resolve) => {
    try {
      const request = indexedDB.deleteDatabase(deviceKeysDatabase)
      request.onsuccess = () => resolve()
      request.onerror = () => resolve()
      request.onblocked = () => resolve()
    } catch {
      resolve()
    }
  })
}

export class VaultSession {
  /** Set once, since the auto-lock needs `lock` and this needs the auto-lock. */
  autoLock: AutoLock | undefined
  /**
   * Whether the session storage is known to be closed to content scripts. Where it isn't (Safari), the open vault's keys are
   * not kept in it, and the vault locks when the background unloads.
   */
  private sessionKept = false

  /** Whether `chrome.storage.session` is known to be restricted to trusted extension contexts. */
  get sessionTrusted(): boolean {
    return this.sessionKept
  }
  /** Said when the vault has locked, after the menus closed: the passkey requests that waited for the person end here. */
  afterLock: (() => Promise<void>) | undefined
  /** What the background holds in memory that came out of the vault (the text of a note on its way to the Sends tab): let go on a lock. */
  readonly forgetters = new Set<() => void>()

  constructor(
    private readonly core: CoreApi,
    private readonly toolbar: Toolbar,
    private readonly sync: SyncScheduler,
    private readonly tabs: TabStore,
  ) {}

  /** The worker started: takes the open vault back from the session, if there was one and it has not expired. */
  async restore(): Promise<void> {
    // No content script may read the session. Where the browser can't promise it (Safari), nothing is kept in it
    this.sessionKept = await limitSessionToTrusted()
    await this.tabs.setSessionTrusted(this.sessionKept)
    if ((await this.autoLock?.isExpired()) === true) {
      if ((await this.core.state()).unlocked) {
        await this.lock()
        return
      }
      await this.autoLock?.locked()
      await chrome.storage.session.remove([sessionKey, sessionSealKeyName])
      await chrome.storage.local.remove(neverKey)
      await this.tabs.clearSecrets()
      await this.toolbar.setIcon('locked')
      return
    }
    if ((await this.core.state()).unlocked) return this.sync.restored()
    const blob = this.sessionKept
      ? (await chrome.storage.session.get(sessionKey))[sessionKey]
      : undefined
    if (typeof blob === 'string' && (await this.core.restoreSession(blob).catch(() => false))) {
      await this.sync.restored()
      return
    }
    // "Never lock": the browser restarted, and the copy kept on this device opens the vault again
    const kept = (await chrome.storage.local.get(neverKey).catch(() => ({})) as Record<string, unknown>)[
      neverKey
    ]
    if (isNeverCopy(kept)) {
      try {
        await this.core.setSessionKey?.(kept.key)
        if (await this.core.restoreSession(kept.blob)) {
          await this.opened()
          return
        }
      } catch {
        // A copy that doesn't open the vault (another vault's, or removed) is dropped below
      }
      await chrome.storage.local.remove(neverKey)
    }
    await chrome.storage.session.remove(sessionKey)
    await this.toolbar.setIcon('locked')
  }

  /** The vault is open (created, unlocked): the session, the idle time, the icon and the first sync. */
  async opened(): Promise<void> {
    if (this.sessionKept) {
      if (this.core.setSessionKey !== undefined) {
        const fresh = newSessionSealKey()
        await this.core.setSessionKey(fresh)
        await chrome.storage.session.set({ [sessionSealKeyName]: fresh })
      }
      await chrome.storage.session.set({ [sessionKey]: await this.core.exportSession() })
    }
    await this.keepOnDisk()
    await this.autoLock?.unlocked()
    await this.toolbar.setIcon('unlocked')
    await this.sync.opened()
  }

  /**
   * Keeps the open vault's sealed keys on this device when the auto-lock is "never" (see [neverKey]), and takes the copy away when it is
   * anything else or the vault is locked. Called when the vault opens and when the setting changes.
   */
  async keepOnDisk(): Promise<void> {
    let never = false
    try {
      never =
        (await this.core.state()).unlocked &&
        (await this.core.settings()).autoLockMinutes === lockNever
    } catch {
      never = false
    }
    if (!never || this.core.setSessionKey === undefined) {
      await chrome.storage.local.remove(neverKey)
      return
    }
    // One key and one blob for both places, so each opens the vault the other does
    const fresh = newSessionSealKey()
    await this.core.setSessionKey(fresh)
    const blob = await this.core.exportSession()
    await chrome.storage.local.set({ [neverKey]: { blob, key: fresh } })
    if (this.sessionKept) await chrome.storage.session.set({ [sessionSealKeyName]: fresh, [sessionKey]: blob })
  }

  /** Locks at once: the keys, the alarms, every count and every open menu go. */
  async lock(): Promise<void> {
    const tabIds = await this.tabs.tabIds()
    for (const forget of this.forgetters) forget()
    try {
      await this.core.lock()
      if (this.core.setSessionKey !== undefined) {
        await this.core.setSessionKey(newSessionSealKey()).catch(() => undefined)
      }
    } finally {
      await chrome.storage.session.remove([sessionKey, sessionSealKeyName])
      await chrome.storage.local.remove(neverKey)
      await this.autoLock?.locked()
      await this.sync.closed()
      await this.toolbar.setIcon('locked')
      await this.tabs.clearSecrets()
      await this.toolbar.clearBadges(await this.badgedTabs(tabIds))
      await this.closeMenus(tabIds)
      await this.afterLock?.().catch(() => undefined)
      // Pages that hold decrypted text wipe it
      await broadcastLocked()
    }
  }

  /** "Remove Kemlock from this browser": signs out of sync, then the vault, the device keys and everything the extension stored. */
  async removed(): Promise<void> {
    const tabIds = await this.tabs.tabIds()
    for (const forget of this.forgetters) forget()
    // The server learns this device is gone while the keys to say so are still here; if it can't be reached, it goes on
    await this.core.signOut().catch(() => undefined)
    await this.core.removeVault()
    await deleteDeviceKeys()
    await this.autoLock?.locked()
    await this.sync.closed()
    await chrome.alarms.clearAll()
    await dropContentScripts().catch(() => undefined)
    await dropPasskeyScripts().catch(() => undefined)
    await chrome.storage.local.clear()
    await chrome.storage.session.clear()
    await this.toolbar.setIcon('locked')
    await this.toolbar.clearBadges(await this.badgedTabs(tabIds))
    await this.closeMenus(tabIds)
    await broadcastLocked()
  }

  /** Every tab that may show a count: those with frames, and the others the browser has. */
  private async badgedTabs(withFrames: number[]): Promise<number[]> {
    const open = await chrome.tabs.query({}).catch(() => [])
    return [
      ...new Set([...withFrames, ...open.flatMap((tab) => (tab.id === undefined ? [] : [tab.id]))]),
    ]
  }

  private async closeMenus(tabIds: number[]): Promise<void> {
    const message: ToContent = { kind: 'closeMenus' }
    await Promise.all(
      tabIds.map((tabId) => chrome.tabs.sendMessage(tabId, message).catch(() => undefined)),
    )
  }
}
