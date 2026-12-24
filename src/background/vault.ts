// The vault's life in the browser (design decision 5): unlocked, its keys sealed by the core are kept
// in storage.session (memory only, trusted contexts only) so a stopped and restarted worker opens it
// again; locking clears them. Idle, screen lock and sleep end in `lock` too.
import { draftStorageKeys } from '../shared/drafts'
import type { CoreApi } from '../shared/api'
import type { ToContent } from '../shared/messages'
import { broadcastLocked, broadcastUnlocked, lockWatchPort } from '../shared/vault-lock'
import { lockNever, type AutoLock } from './autolock'
import { limitLocalToTrusted, limitSessionToTrusted } from '../shared/capabilities'
import { indexedDbNeverWrapper, type NeverWrapper } from './core/never-key'
import { newSessionSealKey, sessionSealKeyName } from './core/session-key'
import { dropPasskeyScripts } from './passkey-scripts'
import { identifySender, type Identity } from './senders'
import { dropContentScripts } from './site-access'
import type { SyncScheduler } from './sync'
import type { TabStore } from './tabs'
import type { Toolbar } from './toolbar'

export const sessionKey = 'kemlock_session'

/**
 * What "never lock" keeps in `storage.local`, `{ blob, wrapped }`: the open vault's sealed keys and the key that seals them, wrapped by
 * a non-extractable key in IndexedDB (core/never-key.ts), so that a browser restart opens the vault again without the password. Copies
 * of the browser's files may still hold both, kept on this device without a password: that is what the setting's warning says.
 * Locking, choosing another time and removing Klavidor delete it. `key` is the older form, the sealing key in the clear: read once,
 * and written as `wrapped` from then on.
 */
export const neverKey = 'kemlock_never_open'

interface NeverCopy {
  blob: string
  wrapped?: string
  key?: string
}

const isNeverCopy = (value: unknown): value is NeverCopy =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as NeverCopy).blob === 'string' &&
  (typeof (value as NeverCopy).wrapped === 'string' || typeof (value as NeverCopy).key === 'string')

/** The IndexedDB database the core keeps the sign-in's device keys in (core/lib/src/js/device_keys.dart). */
export const deviceKeysDatabase = 'kemlock-device-keys'

/** The IndexedDB database the core keeps the sealed files of notes and File items in (core/lib/src/js/file_blobs.dart). */
export const itemFilesDatabase = 'kemlock-item-files'

/** The longest the worker waits for tabs and pages to answer what they were told (see [briefly]). */
const answerWaitMs = 1000

/** Deletes the database [name]; it never fails, and never waits on a connection that stays open. */
function deleteDatabase(name: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return Promise.resolve()
  return new Promise((resolve) => {
    try {
      const request = indexedDB.deleteDatabase(name)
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
  /** Said when `restore()` determines whether `storage.session` is restricted to trusted contexts. */
  onSessionTrusted: ((trusted: boolean) => Promise<void>) | undefined
  /** Said when the vault has locked, as the menus close: the passkey requests that waited for the person end here. */
  afterLock: (() => Promise<void>) | undefined
  /** What the background holds in memory that came out of the vault (the text of a note on its way to the Sends tab): let go on a lock. */
  readonly forgetters = new Set<() => void>()

  constructor(
    private readonly core: CoreApi,
    private readonly toolbar: Toolbar,
    private readonly sync: SyncScheduler,
    private readonly tabs: TabStore,
    private readonly never: NeverWrapper = indexedDbNeverWrapper,
  ) {}

  /** Takes the "never lock" copy away, and the key that wrapped it. */
  private async dropNeverCopy(): Promise<void> {
    await chrome.storage.local.remove(neverKey)
    await this.never.drop()
  }

  /** The worker started: takes the open vault back from the session, if there was one and it has not expired. */
  async restore(): Promise<void> {
    await limitLocalToTrusted()
    // No content script may read the session. Where the browser can't promise it (Safari), nothing is kept in it
    this.sessionKept = await limitSessionToTrusted()
    await this.tabs.setSessionTrusted(this.sessionKept)
    await this.onSessionTrusted?.(this.sessionKept)
    if ((await this.autoLock?.isExpired()) === true) {
      if ((await this.core.state()).unlocked) {
        await this.lock()
        return
      }
      await this.finishLock()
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
    const kept = (
      (await chrome.storage.local.get(neverKey).catch(() => ({}))) as Record<string, unknown>
    )[neverKey]
    if (isNeverCopy(kept)) {
      try {
        // Where the session can't be kept (Safari), "never" is not offered, and a copy left from before opens nothing
        if (!this.sessionKept) throw new Error('not kept')
        const key = kept.wrapped !== undefined ? await this.never.unwrap(kept.wrapped) : kept.key
        if (key === undefined) throw new Error('no key')
        await this.core.setSessionKey?.(key)
        if (await this.core.restoreSession(kept.blob)) {
          // The same key goes on: it isn't turned over at every open
          await this.opened(key)
          return
        }
      } catch {
        // A copy that doesn't open the vault (another vault's, or removed) is dropped below
      }
      await this.dropNeverCopy()
    }
    // The vault is locked from here, as after any lock: what a form kept of an entry goes too (shared/drafts.ts)
    await chrome.storage.session.remove([sessionKey, ...draftStorageKeys])
    await this.toolbar.setIcon('locked')
  }

  /** The vault is open (created, unlocked): the session, the idle time, the icon and the first sync. */
  async opened(keepKey?: string): Promise<void> {
    try {
      // The idle time first: a vault must not stay open with nothing that would lock it
      await this.autoLock?.unlocked()
      if (this.sessionKept) {
        if (this.core.setSessionKey !== undefined) {
          const key = keepKey ?? newSessionSealKey()
          await this.core.setSessionKey(key)
          await chrome.storage.session.set({ [sessionSealKeyName]: key })
        }
        await chrome.storage.session.set({ [sessionKey]: await this.core.exportSession() })
      }
    } catch (error) {
      // The session could not be kept (its storage is full): locked again, rather than open without its times
      await this.lock().catch(() => undefined)
      throw error
    }
    await this.keepOnDisk()
    await this.toolbar.setIcon('unlocked')
    await this.sync.opened()
    await briefly(broadcastUnlocked())
  }

  /**
   * Keeps the open vault's sealed keys on this device when the auto-lock is "never" (see [neverKey]), and takes the copy away when it is
   * anything else or the vault is locked. Called when the vault opens and when the setting changes. It needs the session kept (not
   * Safari's), whose sealing key it wraps as it stands: the key is not turned over here.
   */
  async keepOnDisk(): Promise<void> {
    let never: boolean
    try {
      never =
        (await this.core.state()).unlocked &&
        (await this.core.settings()).autoLockMinutes === lockNever
    } catch {
      never = false
    }
    if (!never || !this.sessionKept || this.core.setSessionKey === undefined) {
      await this.dropNeverCopy()
      return
    }
    const held = (await chrome.storage.session.get(sessionSealKeyName))[sessionSealKeyName]
    let key: string
    if (typeof held === 'string' && held.length > 0) {
      key = held
    } else {
      key = newSessionSealKey()
      await this.core.setSessionKey(key)
    }
    // One key and one blob for both places, so each opens the vault the other does
    const blob = await this.core.exportSession()
    let wrapped: string
    try {
      wrapped = await this.never.wrap(key)
    } catch {
      // No place for the wrapping key (no IndexedDB): nothing is kept rather than the key in the clear
      await chrome.storage.local.remove(neverKey)
      return
    }
    try {
      await chrome.storage.local.set({ [neverKey]: { blob, wrapped } satisfies NeverCopy })
    } catch {
      // A full disk: the vault stays open, without a copy that outlives the browser
      await chrome.storage.local.remove(neverKey)
    }
    await chrome.storage.session.set({ [sessionSealKeyName]: key, [sessionKey]: blob })
  }

  /** Locks at once: the keys, the alarms, every count and every open menu go. */
  async lock(): Promise<void> {
    const tabIds = await this.tabs.tabIds()
    for (const forget of this.forgetters) forget()
    try {
      // The kept session goes before the core is waited for: a worker stopped meanwhile must not wake up open
      await chrome.storage.session.remove([sessionKey, sessionSealKeyName, ...draftStorageKeys])
      await this.dropNeverCopy()
      await this.core.lock()
      if (this.core.setSessionKey !== undefined) {
        await this.core.setSessionKey(newSessionSealKey()).catch(() => undefined)
      }
    } finally {
      await this.finishLock(tabIds)
    }
  }

  /**
   * Finishes locking once the core is locked (or the worker woke with an expired session):
   * clears session storage, alarms, sync, badges, open menus and pending work, and tells open pages.
   */
  private async finishLock(tabIds?: number[]): Promise<void> {
    const ids = tabIds ?? (await this.tabs.tabIds())
    if (tabIds === undefined) {
      for (const forget of this.forgetters) forget()
    }
    // With the keys goes what a form was keeping of an entry (shared/drafts.ts)
    await chrome.storage.session.remove([sessionKey, sessionSealKeyName, ...draftStorageKeys])
    await this.dropNeverCopy()
    await this.autoLock?.locked()
    await this.sync.closed()
    await this.toolbar.setIcon('locked')
    await this.tabs.clearSecrets()
    await this.toolbar.clearBadges(await this.badgedTabs(ids))
    // The vault's own state is gone by here. What follows tells tabs and pages (pages that hold decrypted text wipe it),
    // all at once, so that one that never answers holds back neither the others nor the worker
    await briefly(Promise.all([this.closeMenus(ids), this.afterLock?.(), broadcastLocked()]))
  }

  /** "Remove Klavidor from this browser": signs out of sync, then the vault, the device keys and everything the extension stored. */
  async removed(): Promise<void> {
    const tabIds = await this.tabs.tabIds()
    for (const forget of this.forgetters) forget()
    // The server learns this device is gone while the keys to say so are still here; if it can't be reached, it goes on
    // Everything goes, shared items never sent among it: the page said this browser's data is removed
    await this.core.signOut('leave').catch(() => undefined)
    await this.core.removeVault()
    await deleteDatabase(deviceKeysDatabase)
    // The sealed files of every vault the browser held, not only the one removed above
    await deleteDatabase(itemFilesDatabase)
    await this.never.drop()
    await this.autoLock?.locked()
    await this.sync.closed()
    await chrome.alarms.clearAll()
    await dropContentScripts().catch(() => undefined)
    await dropPasskeyScripts().catch(() => undefined)
    await chrome.storage.local.clear()
    await chrome.storage.session.clear()
    await this.toolbar.setIcon('locked')
    await this.toolbar.clearBadges(await this.badgedTabs(tabIds))
    await briefly(Promise.all([this.closeMenus(tabIds), broadcastLocked()]))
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

/**
 * Waits for what tabs and pages were told, but not for long: a frozen tab answers no message until it is thawed, and the
 * worker's `ready`, so every handler, waits on a wake that locks or opens the vault.
 */
async function briefly(told: Promise<unknown>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const waited = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, answerWaitMs)
  })
  await Promise.race([told.catch(() => undefined), waited])
  clearTimeout(timer)
}

/**
 * A quiet port from an extension page watching for a worker restart (`useVaultLock`): nothing is sent on it, so it does not keep
 * an idle worker awake; when the browser stops the worker, the port disconnects and the page re-checks whether the vault is open.
 * Only the extension's own pages, by what the browser reports of them, are kept: any other connection is closed.
 */
export function acceptLockWatchPort(port: chrome.runtime.Port, self: Identity): void {
  const sender =
    port.name === lockWatchPort && port.sender !== undefined
      ? identifySender(port.sender, self)
      : null
  if (
    sender === null ||
    sender.from !== 'page' ||
    sender.page === 'menu' ||
    sender.page === 'offscreen'
  ) {
    port.disconnect()
    return
  }
  port.onMessage.addListener(() => undefined)
}
