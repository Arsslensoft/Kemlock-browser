// The browser shell's requests (docs/plans/add-browser-shell.md): the vault's password changed from the popup, the PIN that opens the
// locked vault for as long as the browser session lasts, and a passkey's label and note.
//
// The PIN's wrap is made and opened by the core (ui_service.dart); this keeps it where only the extension's pages read it,
// `storage.session` (memory only: a restart forgets it, and so needs the password), and counts the tries: each is written down before
// the core is asked, and the fifth wrong one wipes the wrap. Only the popup (the toolbar popup, a tab or the side panel) may ask.
import type { PageApi, PageRequest } from '../shared/api'
import { pinMaxTries, type PinResult, type PinStatus } from '../shared/ui-api'
import type { Deps } from './deps'
import { BackgroundError } from './errors'
import type { ExtensionPage, PageSender } from './senders'

const popupOnly: readonly ExtensionPage[] = ['popup']

/** What the session holds of the PIN. */
export const pinSessionKey = 'kemlock_pin'

interface PinRecord {
  /** The core's wrap of the vault's keys under the PIN. */
  blob: string
  /** Tries since the vault last opened by the PIN, counting the one under way. */
  tries: number
}

const isRecord = (value: unknown): value is PinRecord =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as PinRecord).blob === 'string' &&
  typeof (value as PinRecord).tries === 'number'

type Kind = 'changePassword' | 'pinStatus' | 'pinSet' | 'pinRemove' | 'pinUnlock' | 'updatePasskey'

export type ShellHandlers = {
  [K in Kind]: (
    message: Extract<PageRequest, { kind: K }>,
    sender: PageSender,
  ) => ReturnType<PageApi[K]>
}

/** What the background lends these handlers of its own. */
export interface ShellContext {
  check(sender: PageSender, allowed: readonly ExtensionPage[]): void
  needOpen(): Promise<void>
  touch(): Promise<void>
  changed(): Promise<void>
  /** What opening the vault does besides the core's (the session, the idle time, the icon, the first sync). */
  opened(): Promise<void>
}

export function shellHandlers(d: Deps, context: ShellContext): ShellHandlers {
  const { core } = d
  // One try at a time, so two pages can't each have a go before either is counted
  let chain: Promise<unknown> = Promise.resolve()
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const next = chain.then(work, work)
    chain = next.catch(() => undefined)
    return next
  }

  const read = async (): Promise<PinRecord | undefined> => {
    if (!d.vault.sessionTrusted) return undefined
    const stored = (await chrome.storage.session.get(pinSessionKey))[pinSessionKey] as unknown
    return isRecord(stored) ? stored : undefined
  }
  const status = async (): Promise<PinStatus> => ({
    available: d.vault.sessionTrusted,
    set: (await read()) !== undefined,
  })

  return {
    changePassword: async ({ current, next }, sender) => {
      context.check(sender, popupOnly)
      await context.needOpen()
      await context.touch()
      await core.changePassword(current, next)
    },
    // Answers while the vault is locked: the lock screen asks it to know whether to offer the PIN
    pinStatus: async (_message, sender) => {
      context.check(sender, popupOnly)
      return status()
    },
    pinSet: async ({ password, pin }, sender) => {
      context.check(sender, popupOnly)
      await context.needOpen()
      await context.touch()
      // Where the session may be read by a content script (Safari), nothing that opens the vault is kept in it
      if (!d.vault.sessionTrusted) throw new BackgroundError('unsupported')
      return serial(async () => {
        const blob = await core.makePin(password, pin)
        await chrome.storage.session.set({
          [pinSessionKey]: { blob, tries: 0 } satisfies PinRecord,
        })
        return status()
      })
    },
    pinRemove: async (_message, sender) => {
      context.check(sender, popupOnly)
      await context.needOpen()
      await context.touch()
      return serial(async () => {
        await chrome.storage.session.remove(pinSessionKey)
        return status()
      })
    },
    pinUnlock: ({ pin }, sender): Promise<PinResult> => {
      context.check(sender, popupOnly)
      return serial(async (): Promise<PinResult> => {
        const state = await core.state()
        if (!state.exists) throw new BackgroundError('noVault')
        if (state.unlocked) return { ok: true }
        const record = await read()
        // No PIN, or it was wiped: the password is what is asked
        if (record === undefined) return { ok: false, wiped: true }
        // A worker stopped in the middle of the last try leaves the count at the limit: there is no sixth
        if (record.tries >= pinMaxTries) {
          await chrome.storage.session.remove(pinSessionKey)
          return { ok: false, wiped: true }
        }
        const tries = record.tries + 1
        // Written before the answer is checked, so a try can't be taken back by stopping the worker
        await chrome.storage.session.set({
          [pinSessionKey]: { blob: record.blob, tries } satisfies PinRecord,
        })
        const result = await core.unlockWithPin(pin, record.blob)
        if (result.ok) {
          await chrome.storage.session.set({
            [pinSessionKey]: { blob: record.blob, tries: 0 } satisfies PinRecord,
          })
          await context.opened()
          return { ok: true }
        }
        if (tries >= pinMaxTries || result.reason === 'stale') {
          await chrome.storage.session.remove(pinSessionKey)
          return { ok: false, wiped: true }
        }
        return { ok: false, left: pinMaxTries - tries }
      })
    },
    updatePasskey: async ({ id, label, note }, sender) => {
      context.check(sender, popupOnly)
      await context.needOpen()
      await context.touch()
      const view = await core.updatePasskey(id, {
        ...(label === undefined ? {} : { label }),
        ...(note === undefined ? {} : { note }),
      })
      await context.changed()
      return view
    },
  }
}
