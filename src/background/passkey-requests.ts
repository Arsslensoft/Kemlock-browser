// The passkey requests waiting for the person (docs/plans/add-passkeys.md), in storage.session so a worker the browser stopped
// still knows them: a modal card in a tab's top frame, or a conditional request that a field's menu can answer. A request holds
// what the page asked and where the browser says it asked from, and nothing secret.
import type { PasskeyCreationOptions, PasskeyRequestOptions } from '../shared/passkeys'

export interface StoredRequest {
  /** The page script's own id, which the end is told under. */
  id: string
  tabId: number
  frameId: number
  /** Chrome's id for the frame's document: the end goes to that document only. */
  documentId?: string
  /** The frame's origin as the browser reported it, never the request's. */
  origin: string
  /** The tab's origin when it is not the frame's (a frame of another site asks). */
  topOrigin?: string
  /** The frame's host, for the card and the sites Klavidor stays out of. */
  host: string
  type: 'create' | 'get'
  /** A conditional request is answered from a field's menu; any other from the card. */
  conditional: boolean
  /** The relying party the core checked against the origin. */
  rpId: string
  options: PasskeyCreationOptions | PasskeyRequestOptions
  at: number
  /** When it is given up. */
  expires: number
  /** A modal request: the secret of its card, which the background gave to the top frame's content script alone. */
  token?: string
}

const storeKey = 'kemlock_passkey_requests'

/** Strict global cap on stored passkey requests across all tabs and frames to prevent session storage exhaustion. */
export const maxPasskeyRequests = 32

/** Scopes a request key to its owning tab and frame so no other tab or frame can overwrite or cancel it. */
export const requestKey = (tabId: number, frameId: number, id: string): string =>
  `${tabId}:${frameId}:${id}`

export class PasskeyRequests {
  private chain: Promise<unknown> = Promise.resolve()
  private trusted = true
  private memory: Record<string, StoredRequest> = {}

  /** When false (Safari), keeps requests and their card tokens in memory only. */
  setSessionTrusted(trusted: boolean): Promise<void> {
    return this.serial(async () => {
      this.trusted = trusted
      if (!trusted) await chrome.storage.session.remove(storeKey)
    })
  }

  /** One change at a time, so two messages in a row don't write over each other. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work)
    this.chain = next.catch(() => undefined)
    return next
  }

  private async all(): Promise<Record<string, StoredRequest>> {
    if (!this.trusted) return structuredClone(this.memory)
    const stored = (await chrome.storage.session.get(storeKey))[storeKey]
    return typeof stored === 'object' && stored !== null
      ? (stored as Record<string, StoredRequest>)
      : {}
  }

  private async write(all: Record<string, StoredRequest>): Promise<void> {
    if (!this.trusted) {
      this.memory = structuredClone(all)
      return
    }
    if (Object.keys(all).length === 0) await chrome.storage.session.remove(storeKey)
    else await chrome.storage.session.set({ [storeKey]: all })
  }

  /**
   * Keeps a request scoped by `(tabId, frameId, id)`, dropping expired entries first.
   * Enforces at most 1 active conditional request per `(tabId, frameId)` (returning any replaced one)
   * and a strict global cap (`maxPasskeyRequests`). Returns `{ stored: false }` when the global cap is full.
   */
  put(
    request: StoredRequest,
    now: number,
  ): Promise<{ stored: boolean; replaced: StoredRequest[] }> {
    return this.serial(async () => {
      const all = await this.all()
      for (const [key, held] of Object.entries(all)) if (held.expires <= now) delete all[key]
      const key = requestKey(request.tabId, request.frameId, request.id)
      const replaced: StoredRequest[] = []
      if (request.conditional) {
        for (const [existingKey, held] of Object.entries(all)) {
          if (
            existingKey !== key &&
            held.conditional &&
            held.tabId === request.tabId &&
            held.frameId === request.frameId
          ) {
            replaced.push(held)
            delete all[existingKey]
          }
        }
      }
      if (!(key in all) && Object.keys(all).length >= maxPasskeyRequests) {
        await this.write(all)
        return { stored: false, replaced }
      }
      all[key] = request
      await this.write(all)
      return { stored: true, replaced }
    })
  }

  get(tabId: number, frameId: number, id: string): Promise<StoredRequest | undefined> {
    return this.serial(async () => (await this.all())[requestKey(tabId, frameId, id)])
  }

  /** The requests of a tab, the newest first. */
  forTab(tabId: number): Promise<StoredRequest[]> {
    return this.serial(async () =>
      Object.values(await this.all())
        .filter((request) => request.tabId === tabId)
        .sort((a, b) => b.at - a.at),
    )
  }

  /** Forgets a request; answers whether it was there. */
  remove(tabId: number, frameId: number, id: string): Promise<boolean> {
    return this.serial(async () => {
      const all = await this.all()
      const key = requestKey(tabId, frameId, id)
      if (!(key in all)) return false
      delete all[key]
      await this.write(all)
      return true
    })
  }

  /** Forgets a tab's requests and answers them, so the caller can end each. */
  removeTab(tabId: number): Promise<StoredRequest[]> {
    return this.serial(async () => {
      const all = await this.all()
      const gone: StoredRequest[] = []
      for (const [key, request] of Object.entries(all)) {
        if (request.tabId !== tabId) continue
        gone.push(request)
        delete all[key]
      }
      if (gone.length > 0) await this.write(all)
      return gone
    })
  }

  /** Locking drops every request that waits for the person, and answers them so each can be ended. */
  takeAll(): Promise<StoredRequest[]> {
    return this.serial(async () => {
      const all = Object.values(await this.all())
      this.memory = {}
      await chrome.storage.session.remove(storeKey)
      return all
    })
  }
}
