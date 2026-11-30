// The 256-bit key that seals the open vault's session blob in `storage.session` (KB-8 / KB-10).
// Kept separate from `wasm.ts` so background unit tests never pull in the build-only WASM loader.

export const sessionSealKeyName = 'kemlock.sessionKey'

function base64(bytes: Uint8Array): string {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text)
}

/** Generates a fresh 256-bit base64 key for sealing the open vault's session. */
export function newSessionSealKey(): string {
  return base64(crypto.getRandomValues(new Uint8Array(32)))
}
