// Settings › Excluded sites: the sites Kemlock stays out of, by name, each with what is left out there (never offer to save, never draw
// Kemlock's button, never answer passkey requests). A site is added by its address, a kind is removed from a site one at a time, and
// the entries older than the names (a digest of the host, with no name to show) are counted and cleared together.
import { useState } from 'preact/hooks'
import type { ExcludedSites, ExclusionKind, SiteExclusion } from '../shared/fill-api'
import { exclusionKinds } from '../shared/fill-api'
import {
  Button,
  Group,
  IconButton,
  Notice,
  Section,
  SelectField,
  TextField,
  useLoad,
} from '../shared/ui/components'
import { errorMessage, t, tCount } from '../shared/ui/i18n'
import './fill.css'
import { ask } from './send'

const kindName = (kind: ExclusionKind): string => t(`fill_kind_${kind}`)

export function ExcludedSitesSection() {
  const loaded = useLoad(() => ask('excludedSites'))
  const [changed, setChanged] = useState<ExcludedSites | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [address, setAddress] = useState('')
  const [kind, setKind] = useState<ExclusionKind>('save')
  const [busy, setBusy] = useState(false)
  const held = changed ?? loaded.value

  const run = async (work: () => Promise<ExcludedSites>): Promise<boolean> => {
    setBusy(true)
    setError(undefined)
    try {
      setChanged(await work())
      return true
    } catch (failure) {
      setError(failure instanceof Error && failure.message === 'badRequest'
        ? t('fill_excluded_badAddress')
        : errorMessage(failure))
      return false
    } finally {
      setBusy(false)
    }
  }

  const add = async (event: Event) => {
    event.preventDefault()
    if (address.trim() === '') return
    if (await run(() => ask('excludeSite', { host: address.trim(), what: kind }))) setAddress('')
  }

  const remove = (site: SiteExclusion, which: ExclusionKind) =>
    void run(() => ask('includeSite', { host: site.host, what: which }))

  return (
    <Section title={t('fill_excluded_title')}>
      <Group pad>
        <p class="muted">{t('fill_excluded_body')}</p>
        {error !== undefined && <Notice kind="error">{error}</Notice>}
        {loaded.error !== undefined && held === undefined && (
          <Notice kind="error">{loaded.error}</Notice>
        )}
        {held !== undefined && held.sites.length === 0 && held.older === 0 && (
          <p class="muted">{t('fill_excluded_none')}</p>
        )}
        {held?.sites.map((site) => (
          <div class="excluded-site" key={site.host}>
            <span class="strong mono ellipsis">{site.host}</span>
            {site.kinds.map((each) => (
              <div class="row" key={each}>
                <span class="grow">{kindName(each)}</span>
                <IconButton
                  icon="trash"
                  size={16}
                  label={t('fill_excluded_remove', kindName(each), site.host)}
                  disabled={busy}
                  onClick={() => remove(site, each)}
                />
              </div>
            ))}
          </div>
        ))}
        {held !== undefined && held.older > 0 && (
          <div class="row">
            <span class="grow">{tCount('fill_excluded_older', held.older)}</span>
            <Button
              disabled={busy}
              onClick={() => void run(() => ask('clearOlderExclusions'))}
            >
              {t('fill_excluded_clearAll')}
            </Button>
          </div>
        )}
      </Group>
      <form onSubmit={(event) => void add(event)}>
        <Group pad>
          <TextField
            label={t('fill_excluded_address')}
            value={address}
            placeholder="example.com"
            onInput={setAddress}
          />
          <SelectField
            label={t('fill_excluded_kind')}
            value={kind}
            options={exclusionKinds.map((each) => ({ value: each, label: kindName(each) }))}
            onChange={setKind}
          />
          <div class="actions start">
            <Button type="submit" busy={busy} disabled={address.trim() === ''}>
              {t('fill_excluded_add')}
            </Button>
          </div>
        </Group>
      </form>
    </Section>
  )
}
