// The one place that names algorithms: what Klavidor uses today, for whoever wants to know. Closed at first, at the end of the
// settings. Keep it to what the code does (the pinned core and the server's docs/crypto.md).
import { Group, Section } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'

const rows = [
  'vault',
  'password',
  'passkey',
  'items',
  'exchange',
  'signatures',
  'accountKey',
  'signIn',
  'device',
  'webdav',
  'breach',
] as const

export function TechnicalDetails() {
  return (
    <Section>
      <Group pad>
        <details class="technical">
          <summary>{t('popup_technical')}</summary>
          <dl>
            {rows.map((row) => (
              <div key={row}>
                <dt>{t(`popup_technical_${row}`)}</dt>
                <dd>{t(`popup_technical_${row}_value`)}</dd>
              </div>
            ))}
          </dl>
        </details>
      </Group>
    </Section>
  )
}
