// What "never lock" keeps on the device (docs/plans/add-browser-shell.md): the sealing key of the open vault's session, wrapped by a
// WebCrypto AES-GCM key that is made non-extractable and lives in the extension's IndexedDB, as the sign-in's device keys do
// (core/lib/src/js/device_keys.dart). `storage.local` holds only the wrapped text, which opens nothing by itself: the page and the
// content scripts can't read the wrapping key, and it can't be copied out of the browser's profile as a key. Copies of the browser's
// files may still hold the vault's sealed blob and the IndexedDB records, which the setting's warning says.

/** The IndexedDB database the wrapping key is kept in. */
export const neverKeyDatabase = 'kemlock-never-lock'
const storeName = 'keys'
const recordName = 'wrap'

/** Where the wrapping key is kept, and nothing about how it is used. */
export interface WrapKeyStore {
  load(): Promise<CryptoKey | undefined>
  save(key: CryptoKey): Promise<void>
  /** Takes the key away; never fails. */
  drop(): Promise<void>
}

/** Seals and opens the session key with the wrapping key, which is made on the first seal. */
export interface NeverWrapper {
  /** The text `storage.local` keeps for [key] (a base64 session key). */
  wrap(key: string): Promise<string>
  /** The session key a [wrap] hid; rejects for text that is not one, or whose wrapping key is gone. */
  unwrap(wrapped: string): Promise<string>
  /** Deletes the wrapping key, which makes every [wrap] text useless. */
  drop(): Promise<void>
}

const bytesOf = (text: string): Uint8Array => Uint8Array.from(atob(text), (char) => char.charCodeAt(0))

function base64(bytes: Uint8Array): string {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text)
}

/** A wrapper over [store]; the key is generated on the first [NeverWrapper.wrap]. */
export function wrapperOver(store: WrapKeyStore): NeverWrapper {
  return {
    async wrap(key) {
      let wrapping = await store.load()
      if (wrapping === undefined) {
        wrapping = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
        await store.save(wrapping)
      }
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const sealed = new Uint8Array(
        await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, wrapping, bytesOf(key) as BufferSource),
      )
      const out = new Uint8Array(iv.length + sealed.length)
      out.set(iv)
      out.set(sealed, iv.length)
      return base64(out)
    },
    async unwrap(wrapped) {
      const wrapping = await store.load()
      if (wrapping === undefined) throw new Error('no wrapping key')
      const all = bytesOf(wrapped)
      if (all.length <= 12) throw new Error('too short')
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: all.slice(0, 12) },
        wrapping,
        all.slice(12) as BufferSource,
      )
      return base64(new Uint8Array(plain))
    },
    drop: () => store.drop(),
  }
}

/** The wrapping key in IndexedDB; where there is none (a test, a browser without it) nothing can be kept, and every call fails or does nothing. */
export const indexedDbWrapKey: WrapKeyStore = {
  async load() {
    const db = await open()
    try {
      return (await request(db.transaction(storeName, 'readonly').objectStore(storeName).get(recordName))) as
        | CryptoKey
        | undefined
    } finally {
      db.close()
    }
  },
  async save(key) {
    const db = await open()
    try {
      await request(db.transaction(storeName, 'readwrite').objectStore(storeName).put(key, recordName))
    } finally {
      db.close()
    }
  },
  drop() {
    if (typeof indexedDB === 'undefined') return Promise.resolve()
    return new Promise((resolve) => {
      try {
        const deleting = indexedDB.deleteDatabase(neverKeyDatabase)
        deleting.onsuccess = () => resolve()
        deleting.onerror = () => resolve()
        deleting.onblocked = () => resolve()
      } catch {
        resolve()
      }
    })
  },
}

function open(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('no IndexedDB'))
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(neverKeyDatabase, 1)
    opening.onupgradeneeded = () => {
      if (!opening.result.objectStoreNames.contains(storeName)) opening.result.createObjectStore(storeName)
    }
    opening.onsuccess = () => resolve(opening.result)
    opening.onerror = () => reject(opening.error ?? new Error('IndexedDB'))
  })
}

function request<T>(of: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    of.onsuccess = () => resolve(of.result)
    of.onerror = () => reject(of.error ?? new Error('IndexedDB'))
  })
}

/** The wrapper the background uses. */
export const indexedDbNeverWrapper: NeverWrapper = wrapperOver(indexedDbWrapKey)
