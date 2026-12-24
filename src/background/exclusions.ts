// The sites the person keeps Klavidor out of (Settings › Excluded sites): never offer to save, never draw Klavidor's button, never answer
// passkey requests. Two copies are kept, for two reasons.
//
// - The vault holds each host by name, sealed (`CoreApi.siteExclusions`), so the list can be shown and edited.
// - The background keeps a digest of each host in storage.local, in the clear, because the vault is locked when a page asks (a
//   passkey request, a form sent, a field to give a button) and the sealed list can't be read. The digests name no site.
//
// An entry made before the names were kept has only its digest: it still works, shows as "older", and can be cleared as a group.
import type { CoreApi } from '../shared/api'
import type { ExcludedSites, ExclusionKind } from '../shared/fill-api'
import { exclusionKinds } from '../shared/fill-api'
import { BackgroundError } from './errors'
import { offDigests, keepOff, setOffHere, siteKey, isOffHere } from './passkey-prefs'
import { forgetNever, isNeverSave, keepNever, neverDigests, neverSave } from './prefs'

const buttonKey = 'kemlock_no_button_hosts'
const maxHosts = 500

async function digestOf(host: string): Promise<string> {
  const hash = new Uint8Array(
    await crypto.subtle.digest('SHA-256', new TextEncoder().encode(siteKey(host))),
  )
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function buttonList(): Promise<string[]> {
  const stored = (await chrome.storage.local.get(buttonKey))[buttonKey]
  return Array.isArray(stored) ? (stored as string[]) : []
}

let buttonChain: Promise<unknown> = Promise.resolve()

function serialButton<T>(work: () => Promise<T>): Promise<T> {
  const next = buttonChain.then(work, work)
  buttonChain = next.catch(() => undefined)
  return next
}

/** Whether the person hid Klavidor's button on [host]. */
export function isButtonHidden(host: string): Promise<boolean> {
  return serialButton(async () => (await buttonList()).includes(await digestOf(host)))
}

async function setButtonHidden(host: string, hidden: boolean): Promise<void> {
  await serialButton(async () => {
    const list = await buttonList()
    const hash = await digestOf(host)
    if (list.includes(hash) === hidden) return
    const next = hidden ? [...list, hash].slice(-maxHosts) : list.filter((item) => item !== hash)
    await chrome.storage.local.set({ [buttonKey]: next })
  })
}

/** Whether [host] is excluded for any reason: what fill on page load stays away from. */
export async function isExcludedAnywhere(host: string): Promise<boolean> {
  return (await isNeverSave(host)) || (await isButtonHidden(host)) || (await isOffHere(host))
}

/**
 * The host an address or a host names, as it is kept (lower case, no `www.`, no trailing dot); null for what is not a host. Takes
 * `https://www.Example.com/path?x`, `example.com:8443` and `Example.COM`; an IP address is a host too.
 */
export function normalizeHost(input: string): string | null {
  const typed = input.trim()
  if (typed === '' || typed.length > 2048 || /\s/.test(typed)) return null
  // An IPv6 address without its brackets, as the list once kept one
  const bare = /^[0-9a-f.]*:[0-9a-f.]*:[0-9a-f:.]*$/i.test(typed)
  const address = bare ? `[${typed}]` : typed
  let host: string
  try {
    const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `https://${address}`
    host = new URL(url).hostname
  } catch {
    return null
  }
  // An IPv6 address keeps its brackets: it is what a page's address gives, which the list is asked with
  const name = siteKey(host)
  if (name === '' || name.length > 253) return null
  return /^(?:\[[0-9a-f:.]+\]|[\p{L}\p{N}.-]+)$/u.test(name) ? name : null
}

/** Turns one kind of exclusion on or off for a host, in the clear digests first (they work while locked) and then in the vault. */
export async function setExclusion(
  core: CoreApi,
  host: string,
  kind: ExclusionKind,
  on: boolean,
): Promise<void> {
  const name = normalizeHost(host)
  if (name === null) throw new BackgroundError('badRequest')
  if (kind === 'save') {
    if (on) await neverSave(name)
    else await forgetNever(name)
  } else if (kind === 'passkeys') await setOffHere(name, on)
  else await setButtonHidden(name, on)
  // An entry kept before without its brackets goes with it
  const old = !on && name.startsWith('[') ? name.slice(1, -1) : undefined
  if (old !== undefined && kind === 'save') await forgetNever(old)
  try {
    await core.setSiteExclusion(name, kind, on)
    if (old !== undefined) await core.setSiteExclusion(old, kind, false)
  } catch (error) {
    // The digest does the work while the vault is locked; the name is kept only when it is open
    if ((error as Error | undefined)?.message !== 'locked') throw error
  }
}

/**
 * "Never offer to save" for the host of a page that sent a form, as the prompt's "Never" asks. A host that can't be named for the
 * list (it is not a plain host) is still kept by its digest, so the answer is not lost with the save.
 */
export async function neverOffer(core: CoreApi, host: string): Promise<void> {
  try {
    await setExclusion(core, host, 'save', true)
  } catch (error) {
    if (!(error instanceof BackgroundError) || error.code !== 'badRequest') throw error
    await neverSave(host)
  }
}

/** The digests the named sites hold, by kind. */
async function covered(core: CoreApi): Promise<Record<ExclusionKind, Set<string>>> {
  const out: Record<ExclusionKind, Set<string>> = {
    save: new Set(),
    button: new Set(),
    passkeys: new Set(),
  }
  for (const site of await core.siteExclusions()) {
    const hash = await digestOf(site.host)
    for (const kind of site.kinds) out[kind].add(hash)
  }
  return out
}

/** The list Settings shows: the named sites, and how many entries only a digest remembers. */
export async function excludedSites(core: CoreApi): Promise<ExcludedSites> {
  const sites = await core.siteExclusions()
  const held = await covered(core)
  const lists: Record<ExclusionKind, string[]> = {
    save: await neverDigests(),
    button: await serialButton(buttonList),
    passkeys: await offDigests(),
  }
  const older = new Set<string>()
  for (const kind of exclusionKinds)
    for (const hash of lists[kind]) if (!held[kind].has(hash)) older.add(hash)
  return { sites, older: older.size }
}

/** Forgets the entries that hold no name, leaving the named ones as they are. */
export async function clearOlder(core: CoreApi): Promise<void> {
  const held = await covered(core)
  await keepNever((hash) => held.save.has(hash))
  await keepOff((hash) => held.passkeys.has(hash))
  await serialButton(async () => {
    const list = await buttonList()
    const next = list.filter((hash) => held.button.has(hash))
    if (next.length !== list.length) await chrome.storage.local.set({ [buttonKey]: next })
  })
}
