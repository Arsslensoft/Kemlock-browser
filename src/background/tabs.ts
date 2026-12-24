// What the background knows of each tab, in storage.session so a stopped worker still knows it
// (design decisions 4, 5 and 10): the frames that reported fields and where they are, the menu a
// frame opened, a form sent and waiting to be saved, and a login just filled whose code follows.
import type { FieldReport } from '../shared/messages'

/** A frame as its own content script reported it, with the address the browser gave. */
export interface FrameRecord {
  documentId?: string
  origin: string | null
  /** What it is matched by: see `frameAddress`. Null for a frame with no web address. */
  address: string | null
  fields: FieldReport[]
}

/** The one menu the content script of a tab asked to open. Only it, with its secret token, may list items and fill. */
export interface MenuGrant {
  frameId: number
  fieldId: string
  /** Unpredictable 128-bit secret minted by the background and delivered only to the content script's isolated world. */
  token: string
  at: number
  /** How it was opened: only a press or a key counts as the person using Klavidor; a menu that opened by itself does not. */
  via?: 'click' | 'key' | 'auto'
}

/** The one save prompt the background asked the tab's top frame to show, and which of the tab's offers it shows. */
export interface SavePromptGrant {
  token: string
  at: number
  kind?: 'login' | 'card' | 'identity'
  /**
   * What the prompt showed when it asked (`pendingSave`): the kind of the offer and when it was sent. An answer acts only on the
   * offer the tab still holds as it was then, so a form the page sends while the prompt is up can't change what Save saves.
   */
  shown?: { kind: 'login' | 'card' | 'identity'; at: number }
}

/** A form that was sent, kept until the next page has loaded and the person has answered. */
export interface PendingLogin {
  username: string
  password: string
  frameId: number
  address: string
  host: string
  /** The registrable site of the page that sent it (a two-step sign-in's steps may be on different hosts of one site). */
  site?: string
  at: number
  /**
   * The current password of a form that changes one: it says which of the site's logins the new password is for when the form has
   * no username. Kept with the rest of the send and dropped with it.
   */
  previous?: string
  /** The prompt was asked for already, so a later load doesn't ask again (but see `closed`). */
  prompted?: boolean
  /** The person closed the prompt without answering: it is not shown again. */
  closed?: boolean
}

/**
 * A form with a card was sent, kept until the next page has loaded and the person has answered (docs/plans/add-items.md). Like a
 * sent login it waits in memory-only session storage, is dropped after five minutes and when the vault locks.
 */
export interface PendingCard {
  /** Digits only; it passed the Luhn check in the page and again here. */
  number: string
  holder: string
  month?: number
  year?: number
  code: string
  brand?: string
  frameId: number
  address: string
  host: string
  site?: string
  at: number
  prompted?: boolean
  closed?: boolean
}

/** A form with an identity was sent, kept as a sent card is (docs/plans/add-items.md). */
export interface PendingIdentity {
  given: string
  family: string
  full: string
  email: string
  phone: string
  company: string
  line1: string
  city: string
  postalCode: string
  country: string
  frameId: number
  address: string
  host: string
  site?: string
  at: number
  prompted?: boolean
  closed?: boolean
}

/** A login with a linked code was filled: the next code field on its site offers the code. */
export interface AfterPassword {
  loginId: string
  host: string
  at: number
}

export interface TabState {
  frames: Record<string, FrameRecord>
  menu?: MenuGrant
  savePrompt?: SavePromptGrant
  pending?: PendingLogin
  pendingCard?: PendingCard
  pendingIdentity?: PendingIdentity
  after?: AfterPassword
}

/** Five minutes: how long a sent form, or a code that follows a password, is kept. */
export const keepMs = 5 * 60_000

/** Maximum number of frames tracked per tab to bound session storage usage. */
export const maxFramesPerTab = 64

/**
 * The most a tab, and all tabs together, may take of the session storage, in bytes as `sizeOf` reckons them. A page decides how much
 * its frames report, and the area (10 MB) holds the open vault's session too: full, the vault can neither open nor keep its idle
 * time.
 */
export const maxTabBytes = 256 * 1024
export const maxAllBytes = 3 * 1024 * 1024

/**
 * What [value] takes of the session storage, which the browser counts by what it weighs in memory, not by its length as JSON: each
 * value, however short, is an object of its own, and each member of an object holds its name besides.
 */
function sizeOf(value: unknown): number {
  if (typeof value === 'string') return 48 + value.length
  if (typeof value !== 'object' || value === null) return 48
  if (Array.isArray(value)) return value.reduce<number>((sum, item) => sum + sizeOf(item), 48)
  return Object.entries(value).reduce(
    (sum, [name, member]) => sum + 32 + name.length + sizeOf(member),
    48,
  )
}

/** Lets go of frames, the top one last, until this tab's state fits, beside what the other tabs take. */
function fit(state: TabState, others: number): void {
  let size = sizeOf(state)
  if (size <= maxTabBytes && others + size <= maxAllBytes) return
  const ids = Object.keys(state.frames).sort((a, b) => Number(a === '0') - Number(b === '0'))
  for (const id of ids) {
    delete state.frames[id]
    if (state.menu !== undefined && String(state.menu.frameId) === id) delete state.menu
    size = sizeOf(state)
    if (size <= maxTabBytes && others + size <= maxAllBytes) return
  }
}

const storeKey = 'kemlock_tabs'

const isEmpty = (state: TabState) =>
  Object.keys(state.frames).length === 0 &&
  state.menu === undefined &&
  state.savePrompt === undefined &&
  state.pending === undefined &&
  state.pendingCard === undefined &&
  state.pendingIdentity === undefined &&
  state.after === undefined

export class TabStore {
  private chain: Promise<unknown> = Promise.resolve()
  private trusted = true
  private memory: Record<string, TabState> = {}

  /**
   * Whether `chrome.storage.session` is known to be restricted to trusted extension contexts.
   * When false (Safari), tab state and pending secrets stay in memory only and are never written to `storage.session`.
   */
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

  private async all(): Promise<Record<string, TabState>> {
    if (!this.trusted) return structuredClone(this.memory)
    const stored = (await chrome.storage.session.get(storeKey))[storeKey]
    return typeof stored === 'object' && stored !== null ? (stored as Record<string, TabState>) : {}
  }

  private async write(all: Record<string, TabState>): Promise<void> {
    if (!this.trusted) {
      this.memory = structuredClone(all)
      return
    }
    if (Object.keys(all).length === 0) await chrome.storage.session.remove(storeKey)
    else await chrome.storage.session.set({ [storeKey]: all })
  }

  async get(tabId: number): Promise<TabState> {
    return this.serial(async () => (await this.all())[tabId] ?? { frames: {} })
  }

  /** Changes a tab's state; what `change` returns is returned. */
  update<T>(tabId: number, change: (state: TabState) => T): Promise<T> {
    return this.serial(async () => {
      const all = await this.all()
      const state = all[tabId] ?? { frames: {} }
      const result = change(state)
      const frameIds = Object.keys(state.frames)
      if (frameIds.length > maxFramesPerTab) {
        const drop = frameIds.filter((id) => id !== '0').slice(0, frameIds.length - maxFramesPerTab)
        for (const id of drop) {
          delete state.frames[id]
          if (state.menu !== undefined && String(state.menu.frameId) === id) delete state.menu
        }
      }
      delete all[tabId]
      fit(state, sizeOf(all))
      if (!isEmpty(state)) all[tabId] = state
      await this.write(all)
      return result
    })
  }

  async tabIds(): Promise<number[]> {
    return this.serial(async () => Object.keys(await this.all()).map(Number))
  }

  remove(tabId: number): Promise<void> {
    return this.update(tabId, (state) => {
      state.frames = {}
      delete state.menu
      delete state.savePrompt
      delete state.pending
      delete state.pendingCard
      delete state.pendingIdentity
      delete state.after
    })
  }

  /** A tab went to another page: the frames it had reported are gone. */
  forgetFrames(tabId: number): Promise<void> {
    return this.update(tabId, (state) => {
      state.frames = {}
      delete state.menu
    })
  }

  /**
   * One frame of a tab went away (its document was replaced): what it reported is no longer anything's, nor is a menu it opened.
   * `documentId` is the document that was found gone: a record of another document (the frame reported again while the answer was
   * awaited) is a new one's and stays.
   */
  forgetFrame(tabId: number, frameId: number, documentId?: string): Promise<void> {
    return this.update(tabId, (state) => {
      const known = state.frames[frameId]
      if (
        known?.documentId !== undefined &&
        documentId !== undefined &&
        known.documentId !== documentId
      )
        return
      delete state.frames[frameId]
      if (state.menu?.frameId === frameId) delete state.menu
    })
  }

  /**
   * Drops what has waited longer than [keepMs]: a sent login, card or identity nobody answered, and a code that was to follow a
   * password. A card is a full number and a code, so it does not sit in memory longer than the offer to save it lives.
   */
  sweep(now: number): Promise<void> {
    return this.serial(async () => {
      const all = await this.all()
      let changed = false
      for (const [id, state] of Object.entries(all)) {
        for (const key of [
          'pending',
          'pendingCard',
          'pendingIdentity',
          'after',
          'menu',
          'savePrompt',
        ] as const) {
          const held = state[key]
          if (held !== undefined && now - held.at > keepMs) {
            delete state[key]
            changed = true
          }
        }
        if (isEmpty(state)) delete all[id]
      }
      if (changed) await this.write(all)
    })
  }

  /** Locking drops what a tab held: its menus' grants and the sent forms' passwords. */
  clearSecrets(): Promise<void> {
    return this.serial(async () => {
      const all = await this.all()
      for (const [id, state] of Object.entries(all)) {
        delete state.menu
        delete state.savePrompt
        delete state.pending
        delete state.pendingCard
        delete state.pendingIdentity
        delete state.after
        if (isEmpty(state)) delete all[id]
      }
      await this.write(all)
    })
  }

  async clear(): Promise<void> {
    await this.serial(async () => {
      this.memory = {}
      await chrome.storage.session.remove(storeKey)
    })
  }
}
