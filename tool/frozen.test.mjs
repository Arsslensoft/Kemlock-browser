// The strings that kept the old name when the product became Klavidor: what is stored, sealed or signed in under them is lost if
// one changes. The old name is put together here, so that a search and replace over the repository can't change this file too.
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const readText = (path) => readFile(join(root, path), 'utf8')

const old = ['kem', 'lock'].join('')
const Old = ['Kem', 'lock'].join('')

/** The names stored data is kept under, by the file that names it. */
const stored = {
  'src/background/account.ts': [`${old}_approvals_seen`, `${old}_recovery_seen`],
  'src/background/autolock.ts': [`${old}_autolock`],
  'src/background/background.ts': [`${old}_backup_used`, `${old}_autofilled`],
  'src/background/clipboard.ts': [`${old}_clipboard`],
  'src/background/core/never-key.ts': [`${old}-never-lock`],
  'src/background/core/session-key.ts': [`${old}.sessionKey`],
  'src/background/exclusions.ts': [`${old}_no_button_hosts`],
  'src/background/fill.ts': [`${old}_recent`],
  'src/background/image-code.ts': [`${old}_image_code`],
  'src/background/passkey-prefs.ts': [`${old}_passkey_prefs`, `${old}_passkeys_off_here`],
  'src/background/passkey-requests.ts': [`${old}_passkey_requests`],
  'src/background/prefs.ts': [`${old}_prefs`, `${old}_never_save`],
  'src/background/shell.ts': [`${old}_pin`],
  'src/background/sync.ts': [`${old}_sync_due`],
  'src/background/tabs.ts': [`${old}_tabs`],
  'src/background/vault.ts': [
    `${old}_session`,
    `${old}_never_open`,
    `${old}-device-keys`,
    `${old}-item-files`,
  ],
  'src/popup/choices.ts': [`${old}_popup_generator`],
  'src/popup/sync-state.tsx': [`${old}_sync_place`],
  'src/shared/drafts.ts': [`${old}_draft`, `${old}_draft_key`],
  'src/shared/theme.ts': [`${old}_theme`],
  'core/lib/src/js/device_keys.dart': [`${old}-device-keys`],
  'core/lib/src/js/file_blobs.dart': [`${old}-item-files`],
  'core/lib/src/kemlock_pins.dart': [`backmycodes_${old}_pins`],
  'core/lib/src/spaces_service.dart': [`${old}_spaces_older`, `${old}_space_drops`],
}

describe('the frozen names', () => {
  it.each(Object.entries(stored))('%s keeps what it stores under', async (file, names) => {
    const text = await readText(file)
    for (const name of names) expect(text, name).toContain(`'${name}'`)
  })

  it("keeps a space's cache key", async () => {
    const text = await readText('core/lib/src/spaces_service.dart')
    expect(text).toContain(`'backmycodes_${old}_space_$space'`)
  })

  it('keeps the Firefox add-on id', async () => {
    const manifest = JSON.parse(await readText('manifests/firefox.json'))
    expect(manifest.browser_specific_settings.gecko.id).toBe(`${old}@arsslensoft.com`)
  })

  it('keeps the labels keys are sealed with', async () => {
    expect(await readText('core/lib/src/passkey_unlock.dart')).toContain(
      `'${Old} browser passkey unlock v1: wrap'`,
    )
    const kit = await readText('core/lib/src/account/kit.dart')
    for (const label of [`${old}/v1/kit-wrap`, `${old}/v1/root-wrap/kit`])
      expect(kit, label).toContain(`'${label}'`)
  })

  it('keeps the device kind and the Safari bundle id', async () => {
    expect(await readText('core/lib/src/browser.dart')).toContain(`'${old}-browser'`)
    expect(await readText('tool/safari/convert.sh')).toContain(`:-com.${old}.browser}`)
  })
})
