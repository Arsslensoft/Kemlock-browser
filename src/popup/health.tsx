// The Security hub: what the core's report engine finds in the open vault's logins (exposed, compromised websites, reused, weak,
// unsecured, inactive two-step), with the severity and count of each, the lists, "Check now", dismissals that sync with the item (a
// read-only shared one is dismissed on this device only), and the data's attributions. Worked out in the browser from the vault.
import { useState } from 'preact/hooks'
import type { LoginView } from '../shared/api'
import {
  findingKinds,
  type FindingKind,
  type FindingSeverity,
  type ReportFinding,
} from '../shared/reports-api'
import type { ContactView, KeyView } from '../shared/keys-api'
import {
  Badge,
  Button,
  Group,
  Notice,
  PageHeader,
  Section,
  Tile,
  useLoad,
  useToast,
} from '../shared/ui/components'
import { errorMessage, t } from '../shared/ui/i18n'
import { Icon } from '../shared/ui/icons'
import type { Vault } from './data'
import { loadKeys } from './keys/data'
import type { KeysRoute } from './keys/route'
import { DocsLink, SwitchToHttps, useDismissFinding } from './finding-actions'
import { LeakBanner, leakCheckRuns, needsLeakAnswer } from './report-settings'
import { ask } from './send'

interface FlaggedKeyItem {
  id: string
  name: string
  detail: string
  route: KeysRoute
  weak: boolean
}

function flaggedKeys(keys: KeyView[], contacts: ContactView[]): FlaggedKeyItem[] {
  const out: FlaggedKeyItem[] = []
  for (const key of keys) {
    if (key.warnings === undefined || key.warnings.length === 0) continue
    out.push({
      id: `key:${key.id}`,
      name: key.name,
      detail: key.warnings[0]?.detail ?? key.line,
      route: { name: 'key', id: key.id },
      weak: key.warnings.some((w) => w.severity === 'weak'),
    })
  }
  for (const contact of contacts) {
    if (contact.warnings === undefined || contact.warnings.length === 0) continue
    out.push({
      id: `contact:${contact.id}`,
      name: contact.name,
      detail: contact.warnings[0]?.detail ?? contact.line,
      route: { name: 'contact', id: contact.id },
      weak: contact.warnings.some((w) => w.severity === 'weak'),
    })
  }
  return out
}

const kindTitle: Record<FindingKind, string> = {
  exposed: 'reports_kindExposed',
  compromisedSite: 'reports_kindCompromised',
  reused: 'reports_kindReused',
  weak: 'reports_kindWeak',
  unsecured: 'reports_kindUnsecured',
  noTwoStep: 'reports_kindNoTwoStep',
}

const severityText: Record<FindingSeverity, string> = {
  critical: 'reports_severityCritical',
  high: 'reports_severityHigh',
  medium: 'reports_severityMedium',
  info: 'reports_severityInfo',
}

/** One line about a finding, from what the engine says of it: plain text only, whatever the data held. */
function detailLine(finding: ReportFinding): string {
  const { detail } = finding
  switch (finding.kind) {
    case 'exposed':
      return t('reports_detailExposed', detail.count ?? 0)
    case 'compromisedSite':
      return t(
        'reports_detailCompromised',
        (detail.breaches ?? []).join(', '),
        detail.breachDate ?? finding.context,
      )
    case 'reused':
      return t('reports_detailReused', detail.size ?? finding.itemIds.length)
    case 'weak':
      return t(
        'reports_detailWeak',
        t(`popup_strength${Math.max(0, Math.min(4, detail.score ?? 0))}`),
      )
    case 'unsecured':
      return (detail.uris ?? []).join(' · ')
    case 'noTwoStep':
      return t('reports_detailNoTwoStep', detail.domain ?? '')
  }
}

export function HealthPage(props: {
  vault: Vault
  onBack: () => void
  onOpenLogin: (id: string) => void
  onOpenKey?: (route: KeysRoute) => void
  onSettings: () => void
  /** Opens the breach alerts of the vault's services (the vault tools). */
  onBreaches?: () => void
}) {
  const { vault } = props
  const say = useToast()
  const report = useLoad(() => ask('securityReport'))
  const keyItems = useLoad(() => loadKeys().catch(() => ({ keys: [], contacts: [] })))
  const [checking, setChecking] = useState(false)

  const reload = async () => {
    await Promise.all([vault.reload(), report.reload()])
  }

  // "Check now" asks Pwned Passwords again for every password, and the lists for newer ones, whatever they said before
  const checkNow = async () => {
    setChecking(true)
    try {
      const check = await ask('checkNow')
      await reload()
      say(
        check.passwords.on || check.lists.on
          ? t('tools_checkedPasswords', check.passwords.breached, check.passwords.failed)
          : t('tools_nothingToCheck'),
      )
    } catch (error) {
      say(errorMessage(error))
    } finally {
      setChecking(false)
    }
  }
  const login = (id: string): LoginView | undefined => vault.logins.find((l) => l.id === id)

  const dismissFinding = useDismissFinding(reload)
  const dismiss = (finding: ReportFinding) =>
    dismissFinding(
      finding.id,
      finding.itemIds.some((id) => login(id)?.space?.canEdit === false),
    )

  const row = (item: LoginView, line: string, key: string) => (
    <button
      type="button"
      class="health-open hov"
      key={key}
      aria-label={t('popup_openLogin', item.name)}
      onClick={() => props.onOpenLogin(item.id)}
    >
      <Tile name={item.name} />
      <span class="grow lines">
        <span class="name ellipsis">{item.name}</span>
        {item.username !== '' && <span class="label ellipsis">{item.username}</span>}
        {line !== '' && <span class="label ellipsis">{line}</span>}
      </span>
      <Icon name="chevron" size={16} weight={2} />
    </button>
  )

  const findingItem = (finding: ReportFinding) => {
    const members = finding.itemIds.map(login).filter((l): l is LoginView => l !== undefined)
    if (members.length === 0) return null
    const first = members[0]!
    return (
      <div class="health-item" key={finding.id}>
        {members.map((member, i) => row(member, i === 0 ? detailLine(finding) : '', member.id))}
        <div class="health-actions">
          {finding.kind === 'unsecured' && <SwitchToHttps login={first} onDone={reload} />}
          {finding.kind === 'noTwoStep' && (
            <DocsLink address={finding.detail.documentation} site={finding.detail.domain ?? ''} />
          )}
          <button
            type="button"
            class="link-btn hov health-ignore"
            aria-label={t('reports_dismissOf', first.name)}
            onClick={() => void dismiss(finding)}
          >
            {t('reports_dismiss')}
          </button>
        </div>
      </div>
    )
  }

  const data = report.value
  const settings = data?.settings ?? vault.reports
  const flagged = flaggedKeys(keyItems.value?.keys ?? [], keyItems.value?.contacts ?? [])
  const weakKeys = flagged.filter((item) => item.weak)
  const notPqKeys = flagged.filter((item) => !item.weak)
  const nothing = data !== undefined && data.findings.length === 0 && flagged.length === 0
  const bySeverity = (severity: FindingSeverity) =>
    (data?.findings ?? []).filter((finding) => finding.severity === severity).length

  const section = (kind: FindingKind) => {
    const found = (data?.findings ?? []).filter((finding) => finding.kind === kind)
    if (found.length === 0) return null
    return (
      <Section title={`${t(kindTitle[kind])} · ${found.length}`} key={kind}>
        <p class="muted small">
          <Badge kind={found[0]!.severity === 'critical' ? 'danger' : 'warn'}>
            {t(severityText[found[0]!.severity])}
          </Badge>
        </p>
        <Group>{found.map(findingItem)}</Group>
      </Section>
    )
  }

  const keySection = (title: string, items: FlaggedKeyItem[]) =>
    items.length === 0 || props.onOpenKey === undefined ? null : (
      <Section title={`${title} · ${items.length}`}>
        <Group>
          {items.map((item) => (
            <div class="health-item" key={item.id}>
              <button
                type="button"
                class="health-open hov"
                aria-label={t('popup_openKeyItem', item.name)}
                onClick={() => props.onOpenKey?.(item.route)}
              >
                <Tile name={item.name} />
                <span class="grow lines">
                  <span class="name ellipsis">{item.name}</span>
                  {item.detail !== '' && <span class="label ellipsis">{item.detail}</span>}
                </span>
                <Icon name="chevron" size={16} weight={2} />
              </button>
            </div>
          ))}
        </Group>
      </Section>
    )

  return (
    <div class="screen">
      <PageHeader
        title={t('popup_healthTitle')}
        onBack={props.onBack}
        backLabel={t('popup_back')}
      />
      <div class="body">
        {report.error !== undefined && <Notice kind="error">{report.error}</Notice>}
        <LeakBanner settings={settings} onChanged={() => void reload()} />
        {data !== undefined && (
          <>
            {!settings.leakCheck && (
              <Notice>
                <p>{t('popup_breachOff')}</p>
                <button type="button" class="note-link" onClick={props.onSettings}>
                  {t('popup_settings')}
                </button>
              </Notice>
            )}
            {settings.leakCheck && settings.leakDevice === 'declined' && (
              <Notice>
                <p>{t('reports_declinedHere')}</p>
                <button type="button" class="note-link" onClick={props.onSettings}>
                  {t('popup_settings')}
                </button>
              </Notice>
            )}
            {data.leakFailed > 0 && (
              <Notice kind="warn">{t('reports_leakFailed', data.leakFailed)}</Notice>
            )}
            {data.findings.length > 0 && (
              <p class="summary-line" aria-label={t('reports_summary')}>
                {(['critical', 'high', 'medium'] as const)
                  .filter((severity) => bySeverity(severity) > 0)
                  .map((severity) =>
                    t('reports_summaryOf', bySeverity(severity), t(severityText[severity])),
                  )
                  .join(' · ')}
              </p>
            )}
            <div class="actions start">
              {(leakCheckRuns(settings) || settings.listRefresh) && (
                <Button icon="refresh" busy={checking} onClick={() => void checkNow()}>
                  {t('tools_checkNow')}
                </Button>
              )}
              {props.onBreaches !== undefined && (
                <Button onClick={props.onBreaches}>
                  {data.serviceBreaches > 0
                    ? t('reports_serviceBreachesCount', data.serviceBreaches)
                    : t('tools_serviceBreaches')}
                </Button>
              )}
            </div>
            {findingKinds.map(section)}
            {keySection(t('popup_sectionWeakKeys'), weakKeys)}
            {keySection(t('popup_sectionNotPqKeys'), notPqKeys)}
            {nothing && (
              <div class="all-clear">
                <span class="empty-icon solid" aria-hidden="true">
                  <Icon name="shieldCheck" size={24} />
                </span>
                <p class="muted">{t('popup_healthNone')}</p>
              </div>
            )}
            {data.dismissed > 0 && (
              <p class="note-faint">{t('reports_dismissedCount', data.dismissed)}</p>
            )}
            <p class="note-faint">
              {needsLeakAnswer(settings) ? t('reports_notCheckedHere') : t('popup_healthNote')}
            </p>
            <p class="note-faint">
              {t('reports_creditHibp')}{' '}
              <a href="https://haveibeenpwned.com" target="_blank" rel="noopener noreferrer">
                haveibeenpwned.com
              </a>
            </p>
            <p class="note-faint">
              {t('reports_credit2fa')}{' '}
              <a href="https://2fa.directory" target="_blank" rel="noopener noreferrer">
                2fa.directory
              </a>
            </p>
          </>
        )}
      </div>
    </div>
  )
}
