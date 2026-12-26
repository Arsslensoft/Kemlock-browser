// Algorithm and protocol names belong in the settings' "Technical details", not on the screens a person lives with
// (docs/store is not a screen). The words come from the locale files, so every screen is covered by reading them.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const parts = join(import.meta.dirname, '..', '..', 'locales', 'parts')

const technical =
  /ML-KEM|ML-DSA|X25519|X448|Ed25519|Ed448|AES|Argon|scrypt|PBKDF|HKDF|OPAQUE|DPoP|\bPRF\b|WebAuthn|FIDO2|SHA-?\d|\bRFC\b|\bNIST\b|\bFIPS\b|[Cc]iphertext|[Kk]ey encapsulation|[Kk]ey ?pair|[Ee]phemeral|[ÉéEe]ph[ée]m[èe]re|\b[KM]iB\b|\b[KM]io\b|[Pp]ost-[Qq]uant/

// Where a name is what the person works with: the type of a key they make or hold, KeePass's own setting names, and the
// section that is there to say them
const allowed = [
  /^popup_technical_/,
  /^keys_generate_/,
  /^keys_pgp_[A-Za-z0-9]+(_caption)?$/,
  /^transfer_error_importKdbx/,
]

describe.each(['en', 'fr'])('the %s screens', (language) => {
  it('name no algorithm outside the technical details', () => {
    const found = readdirSync(parts)
      .filter((file) => file.endsWith(`.${language}.json`))
      .flatMap((file) =>
        Object.entries(JSON.parse(readFileSync(join(parts, file), 'utf8')) as object),
      )
      .filter(([name, text]) => technical.test(String(text)) && !allowed.some((a) => a.test(name)))
      .map(([name]) => name)
    expect(found).toEqual([])
  })
})
