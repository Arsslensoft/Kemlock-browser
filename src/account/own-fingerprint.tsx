// The account's own fingerprint, worked out in the core from the keys the vault holds: a device approved from here shows the same
// numbers, and the person compares the two before it keeps anything.
import { Group, Notice, Section, useLoad } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import { described } from './errors'
import { account } from './send'

export function OwnFingerprint() {
  const own = useLoad(async () => (await described(account('fingerprint'))).fingerprint)
  return (
    <Section title={t('account_fingerprint_title')}>
      <p class="lead">{t('account_fingerprint_lead')}</p>
      {own.error !== undefined ? <Notice kind="error">{own.error}</Notice> : null}
      {own.value === undefined ? null : (
        <Group pad>
          <p class="mono fingerprint">{own.value}</p>
        </Group>
      )}
    </Section>
  )
}
