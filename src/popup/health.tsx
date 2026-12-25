// The Security hub: what the core's report engine finds in the open vault (exposed, compromised websites, reused, weak, unsecured,
// inactive two-step, old, expired and expiring cards, documents and keys, reused old passwords, passkeys on offer, missing details),
// with the score, the severity and count of each kind, the lists, "Check now", dismissals that sync with the item (a read-only shared
// one is dismissed on this device only), and the data's attributions. Worked out in the browser from the vault.
import { useEffect, useState } from 'preact/hooks'
import type { LoginView } from '../shared/api'
import {
  findingKinds,
  passwordKinds,
  type DatedItem,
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
import { errorMessage, formatUtcDay, t, tCount } from '../shared/ui/i18n'
import { Icon } from '../shared/ui/icons'
import type { Vault } from './data'
import { EmailBreach } from './email-breach'
import { loadKeys } from './keys/data'
import type { KeysRoute } from './keys/route'
import { DocsLink, SiteActions, SwitchToHttps, useDismissFinding } from './finding-actions'
import { LeakBanner, leakCheckRuns, needsLeakAnswer } from './report-settings'
import { ask } from './send'
import { SpaceReports } from './space-report'

interface FlaggedKeyItem {
  id: string
  name: string
  detail: string
  route: KeysRoute
  weak: boolean
}

export function flaggedKeys(keys: KeyView[], contacts: ContactView[]): FlaggedKeyItem[] {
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

export const kindTitle: Record<FindingKind, string> = {
  exposed: 'reports_kindExposed',
  compromisedSite: 'reports_kindCompromised',
  reused: 'reports_kindReused',
  weak: 'reports_kindWeak',
  unsecured: 'reports_kindUnsecured',
  noTwoStep: 'reports_kindNoTwoStep',
  old: 'reports_kindOld',
  expired: 'reports_kindExpired',
  historyReused: 'reports_kindHistoryReused',
  passkeyAvailable: 'reports_kindPasskeyAvailable',
  expiring: 'reports_kindExpiring',
  missingFields: 'reports_kindMissingFields',
}

/** What an expiring item is, in words: the contract's `type` of an `expired` or `expiring` finding. */
const datedType: Record<string, string> = {
  card: 'reports_typeCard',
  identity: 'reports_typeIdentity',
  passport: 'reports_typePassport',
  pgpKey: 'reports_typePgpKey',
  sshKey: 'reports_typeSshKey',
}

export const severityText: Record<FindingSeverity, string> = {
  critical: 'reports_severityCritical',
  high: 'reports_severityHigh',
  medium: 'reports_severityMedium',
  info: 'reports_severityInfo',
}

/** One line about a finding, from what the engine says of it: plain text only, whatever the data held. */
export function detailLine(finding: ReportFinding): string {
  const { detail } = finding
  switch (finding.kind) {
    case 'exposed':
      return tCount('reports_detailExposed', detail.count ?? 0)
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
    case 'old':
      return t('reports_detailOld', detail.days ?? 0)
    case 'expired':
    case 'expiring': {
      const type =
        datedType[detail.type ?? ''] === undefined ? '' : t(datedType[detail.type ?? '']!)
      if (finding.kind === 'expired')
        return t('reports_detailExpired', type, formatUtcDay(finding.context))
      return (detail.days ?? 0) === 0
        ? t('reports_detailExpiresToday', type)
        : t('reports_detailExpiring', type, formatUtcDay(finding.context))
    }
    case 'historyReused':
      return (detail.with ?? []).length > 1
        ? t('reports_detailHistoryReusedMany', (detail.with ?? []).length)
        : t('reports_detailHistoryReused')
    case 'passkeyAvailable':
      return t('reports_detailPasskey', detail.domain ?? '')
    case 'missingFields':
      return detail.password === true && detail.website === true
        ? t('reports_detailMissingBoth')
        : detail.password === true
          ? t('reports_detailMissingPassword')
          : t('reports_detailMissingWebsite')
  }
}

/** The ring of the score: the part of it that is filled is the score's, in the colour of how well the vault is doing. */
export function ScoreRing(props: { score: number | null }) {
  const { score } = props
  const radius = 26
  const length = 2 * Math.PI * radius
  const shown = score === null ? 0 : Math.max(0, Math.min(100, score))
  const tone = score === null ? 'none' : score >= 80 ? 'good' : score >= 50 ? 'fair' : 'poor'
  return (
    <div class={`score-card score-${tone}`}>
      <svg
        class="score-ring"
        width="72"
        height="72"
        viewBox="0 0 64 64"
        role="img"
        aria-label={score === null ? t('reports_scoreNone') : t('reports_scoreAria', score)}
      >
        <circle class="score-track" cx="32" cy="32" r={radius} fill="none" stroke-width="6" />
        <circle
          class="score-arc"
          cx="32"
          cy="32"
          r={radius}
          fill="none"
          stroke-width="6"
          stroke-linecap="round"
          stroke-dasharray={`${(shown / 100) * length} ${length}`}
          transform="rotate(-90 32 32)"
        />
        <text class="score-number" x="32" y="37" text-anchor="middle">
          {score === null ? '–' : score}
        </text>
      </svg>
      <span class="grow lines">
        <span class="name">{t('reports_scoreTitle')}</span>
        <span class="label">
          {score === null ? t('reports_scoreNone') : t('reports_scoreOutOf')}
        </span>
      </span>
    </div>
  )
}

export function HealthPage(props: {
  vault: Vault
  onBack: () => void
  onOpenLogin: (id: string) => void
  onOpenKey?: (route: KeysRoute) => void
  /** Opens a card or an identity that an `expired` or `expiring` finding names. */
  onOpenCard?: (id: string) => void
  onOpenIdentity?: (id: string) => void
  onSettings: () => void
  /** Opens the breach alerts of the vault's services (the vault tools). */
  onBreaches?: () => void
}) {
  const { vault } = props
  const say = useToast()
  const report = useLoad(() => ask('securityReport'))
  const keyItems = useLoad(() => loadKeys().catch(() => ({ keys: [], contacts: [] })))
  const [checking, setChecking] = useState(false)
  // A refresh that put logins on breached sites says so once: the banner stays while the page is open, through its reloads
  const [newHits, setNewHits] = useState(0)
  const hitsSeen = report.value?.newHits ?? 0
  useEffect(() => {
    if (hitsSeen > 0) setNewHits(hitsSeen)
  }, [hitsSeen])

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
  // A shared item the person may only read keeps the dismissal on this device (a key's rights aren't known here: it says the usual)
  const readOnly = (id: string): boolean =>
    login(id)?.space?.canEdit === false ||
    vault.cards.find((card) => card.id === id)?.space?.canEdit === false ||
    vault.identities.find((identity) => identity.id === id)?.space?.canEdit === false
  const dismiss = (finding: ReportFinding) =>
    dismissFinding(finding.id, finding.itemIds.some(readOnly))

  /** Opens the card, identity or key a dated finding names. */
  const openDated = (id: string, item: DatedItem) => {
    if (item.kind === 'card') props.onOpenCard?.(id)
    else if (item.kind === 'identity') props.onOpenIdentity?.(id)
    else props.onOpenKey?.({ name: 'key', id })
  }
  const datedRow = (id: string, item: DatedItem, line: string) => (
    <button
      type="button"
      class="health-open hov"
      key={id}
      aria-label={t('reports_openItem', item.name)}
      onClick={() => openDated(id, item)}
    >
      <Tile name={item.name} />
      <span class="grow lines">
        <span class="name ellipsis">{item.name}</span>
        {line !== '' && <span class="label ellipsis">{line}</span>}
      </span>
      <Icon name="chevron" size={16} weight={2} />
    </button>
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
    if (finding.kind === 'expired' || finding.kind === 'expiring') {
      const named = finding.itemIds.flatMap((id) => {
        const item = data?.items[id]
        return item === undefined ? [] : [{ id, item }]
      })
      if (named.length === 0) return null
      return (
        <div class="health-item" key={finding.id}>
          {named.map(({ id, item }, i) => datedRow(id, item, i === 0 ? detailLine(finding) : ''))}
          <div class="health-actions">
            <button
              type="button"
              class="link-btn hov health-ignore"
              aria-label={t('reports_dismissOf', named[0]!.item.name)}
              onClick={() => void dismiss(finding)}
            >
              {t('reports_dismiss')}
            </button>
          </div>
        </div>
      )
    }
    const members = finding.itemIds.map(login).filter((l): l is LoginView => l !== undefined)
    if (members.length === 0) return null
    const first = members[0]!
    return (
      <div class="health-item" key={finding.id}>
        {members.map((member, i) => row(member, i === 0 ? detailLine(finding) : '', member.id))}
        <div class="health-actions">
          {passwordKinds.includes(finding.kind) &&
            members.map((member) => (
              <SiteActions key={member.id} name={member.name} links={data?.links[member.id]} />
            ))}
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
          <Badge
            kind={
              found[0]!.severity === 'critical'
                ? 'danger'
                : found[0]!.severity === 'info'
                  ? 'neutral'
                  : 'warn'
            }
          >
            {t(severityText[found[0]!.severity])}
          </Badge>
        </p>
        <Group>{found.map(findingItem)}</Group>
      </Section>
    )
  }

  const keySection = (title: string, items: FlaggedKeyItem[], note?: string) =>
    items.length === 0 || props.onOpenKey === undefined ? null : (
      <Section title={`${title} · ${items.length}`}>
        {note === undefined ? null : <p class="muted small">{note}</p>}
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
            {newHits > 0 && <Notice kind="warn">{t('reports_newHits', newHits)}</Notice>}
            {data.leakFailed > 0 && (
              <Notice kind="warn">{tCount('reports_leakFailed', data.leakFailed)}</Notice>
            )}
            <ScoreRing score={data.score} />
            {data.findings.length > 0 && (
              <p class="summary-line" aria-label={t('reports_summary')}>
                {(['critical', 'high', 'medium', 'info'] as const)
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
            {keySection(t('popup_sectionNotPqKeys'), notPqKeys, t('popup_sectionNotPqKeysNote'))}
            {nothing && (
              <div class="all-clear">
                <span class="empty-icon solid" aria-hidden="true">
                  <Icon name="shieldCheck" size={24} />
                </span>
                <p class="muted">{t('popup_healthNone')}</p>
              </div>
            )}
            <SpaceReports onOpenLogin={props.onOpenLogin} />
            <EmailBreach />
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
