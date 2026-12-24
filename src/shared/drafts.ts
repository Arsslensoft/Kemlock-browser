// A form left half filled when the popup closes: what was typed is kept, sealed, in `storage.session` until it is saved,
// cancelled or the vault locks (the background removes it with the session then). The key lies beside it, so it is kept only
// where the browser holds that storage to the extension's own pages: a draft may hold a password.

import { limitSessionToTrusted } from './capabilities'

const draftName = 'kemlock_draft'
const keyName = 'kemlock_draft_key'
/** The forms kept at once: windows can each be in one. */
const limit = 5

/** What a lock removes. */
export const draftStorageKeys = [draftName, keyName]

export type DraftForm = 'login' | 'note' | 'card' | 'identity' | 'backup'

export interface FormDraft {
  form: DraftForm
  /** The entry the form changes, or null for a new one. */
  id: string | null
  /**
   * What was changed in the form, by field, each list with what it held as the form opened (`fieldsBase` and the like): the
   * rest comes from the entry as it is when the form opens again.
   */
  values: Record<string, unknown>
}

/** One write or read at a time, in the order asked: a removal asked after a write is not undone by it. */
let chain: Promise<unknown> = Promise.resolve()

function serial<T>(work: () => Promise<T>, otherwise: T): Promise<T> {
  // A draft is a convenience: a browser that can't keep it loses nothing that was saved
  const next = chain.then(work).catch(() => otherwise)
  chain = next
  return next
}

const toBase64 = (bytes: Uint8Array): string => {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text)
}
const fromBase64 = (text: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(text), (char) => char.charCodeAt(0))

const importKey = (raw: Uint8Array<ArrayBuffer>) =>
  crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt'])

/** The forms kept, the one typed in last at the end; none when there is nothing this can read. */
async function readAll(): Promise<FormDraft[]> {
  const stored = await chrome.storage.session.get([draftName, keyName])
  const held = stored[keyName] as unknown
  const sealed = stored[draftName] as { iv?: unknown; data?: unknown } | undefined
  if (typeof held !== 'string' || typeof sealed?.iv !== 'string') return []
  if (typeof sealed.data !== 'string') return []
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64(sealed.iv) },
    await importKey(fromBase64(held)),
    fromBase64(sealed.data),
  )
  const list = JSON.parse(new TextDecoder().decode(plain)) as unknown
  return Array.isArray(list) ? (list as FormDraft[]) : []
}

async function writeAll(list: FormDraft[]): Promise<void> {
  if (list.length === 0) {
    await chrome.storage.session.remove(draftStorageKeys)
    return
  }
  const held = (await chrome.storage.session.get(keyName))[keyName] as unknown
  const raw =
    typeof held === 'string' ? fromBase64(held) : crypto.getRandomValues(new Uint8Array(32))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const sealed = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await importKey(raw),
    new TextEncoder().encode(JSON.stringify(list)),
  )
  await chrome.storage.session.set({
    [keyName]: toBase64(raw),
    [draftName]: { iv: toBase64(iv), data: toBase64(new Uint8Array(sealed)) },
  })
}

const others = (list: FormDraft[], form: DraftForm, id: string | null): FormDraft[] =>
  list.filter((draft) => draft.form !== form || draft.id !== id)

export function keepDraft(draft: FormDraft): Promise<void> {
  return serial(async () => {
    // Where a content script could read the session (Safari), nothing of a form is put there
    if (!(await limitSessionToTrusted())) return
    const list = await readAll().catch(() => [])
    await writeAll([...others(list, draft.form, draft.id), draft].slice(-limit))
  }, undefined)
}

/** The form typed in last. */
export function readDraft(): Promise<FormDraft | null> {
  return serial<FormDraft | null>(async () => (await readAll()).at(-1) ?? null, null)
}

/** The entry [from] has the id [to] from here on (a move to another owner): what a form keeps of it, or names it by, follows. */
export function renameDraft(from: string, to: string): Promise<void> {
  return serial(async () => {
    const list = await readAll()
    if (list.length === 0) return
    // Two entries joined under one id keep the form of the one that had it
    const kept = list.filter(
      (draft) =>
        draft.id !== from || !list.some((other) => other.form === draft.form && other.id === to),
    )
    const renamed = JSON.parse(JSON.stringify(kept), (_key, value: unknown) =>
      value === from ? to : value,
    ) as FormDraft[]
    await writeAll(renamed)
  }, undefined)
}

export function dropDraft(form: DraftForm, id: string | null): Promise<void> {
  return serial(async () => {
    await writeAll(others(await readAll(), form, id))
  }, undefined)
}
