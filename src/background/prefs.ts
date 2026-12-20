// The few things the background must know while the vault is locked, when the sealed settings can't
// be read: whether to show buttons in fields, whether the list opens when a field is selected, and whether to offer to save. They are mirrored from the
// settings in storage.local, in clear, as nothing about an item. Also the sites the person said
// never to offer to save for, kept as digests of their hosts.
import type { Settings } from '../shared/api'
import { siteKey } from './passkey-prefs'

const prefsKey = 'kemlock_prefs'
export const neverKey = 'kemlock_never_save'
const maxNever = 500

export interface Prefs {
  buttonsOnPages: boolean
  listOnFocus: boolean
  offerToSave: boolean
}

export async function readPrefs(): Promise<Prefs> {
  const stored = (await chrome.storage.local.get(prefsKey))[prefsKey] as Partial<Prefs> | undefined
  // A mirror written before the list on focus existed says nothing of it: it follows the buttons, as the vault's settings do
  const listUnsaid =
    stored !== undefined && stored.buttonsOnPages === false && !('listOnFocus' in stored)
  return {
    buttonsOnPages: stored?.buttonsOnPages !== false,
    listOnFocus: listUnsaid ? false : stored?.listOnFocus !== false,
    offerToSave: stored?.offerToSave !== false,
  }
}

export async function mirrorPrefs(
  settings: Pick<Settings, 'buttonsOnPages' | 'listOnFocus' | 'offerToSave'>,
): Promise<void> {
  await chrome.storage.local.set({
    [prefsKey]: {
      buttonsOnPages: settings.buttonsOnPages,
      listOnFocus: settings.listOnFocus,
      offerToSave: settings.offerToSave,
    },
  })
}

async function sha(text: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** How a host is kept now: as the passkeys' list does, without a leading `www.`, so the site's two names are one. */
export const neverDigest = (host: string): Promise<string> => sha(siteKey(host))

/** How a host was kept before: as typed, in lower case. Still read, so an older entry keeps working. */
const legacyDigest = (host: string): Promise<string> => sha(host.toLowerCase())

async function neverList(): Promise<string[]> {
  const stored = (await chrome.storage.local.get(neverKey))[neverKey]
  return Array.isArray(stored) ? (stored as string[]) : []
}

let neverChain: Promise<unknown> = Promise.resolve()

function serialNever<T>(work: () => Promise<T>): Promise<T> {
  const next = neverChain.then(work, work)
  neverChain = next.catch(() => undefined)
  return next
}

export async function isNeverSave(host: string): Promise<boolean> {
  return serialNever(async () => {
    const list = await neverList()
    return list.includes(await neverDigest(host)) || list.includes(await legacyDigest(host))
  })
}

export async function neverSave(host: string): Promise<void> {
  await serialNever(async () => {
    const list = await neverList()
    const hash = await neverDigest(host)
    if (list.includes(hash)) return
    await chrome.storage.local.set({ [neverKey]: [...list, hash].slice(-maxNever) })
  })
}

/** Takes a host out of the list, in either of the forms it may be kept in. */
export async function forgetNever(host: string): Promise<void> {
  await serialNever(async () => {
    const list = await neverList()
    const gone = new Set([await neverDigest(host), await legacyDigest(host)])
    const next = list.filter((hash) => !gone.has(hash))
    if (next.length !== list.length) await chrome.storage.local.set({ [neverKey]: next })
  })
}

/** The digests the list holds, for the count of entries that name no site. */
export async function neverDigests(): Promise<string[]> {
  return serialNever(neverList)
}

/** Keeps only the digests [keep] says yes to (Settings › Excluded sites › clear the older entries). */
export async function keepNever(keep: (digest: string) => boolean): Promise<void> {
  await serialNever(async () => {
    const list = await neverList()
    const next = list.filter(keep)
    if (next.length !== list.length) await chrome.storage.local.set({ [neverKey]: next })
  })
}
