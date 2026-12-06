// The space reports in the Security hub: for each space whose items the person manages, the findings by site with the critical sites
// first, a star that marks a site critical (an owner or admin of the space), and a button that asks the editors of a login to change
// its password. A person who manages nothing is offered nothing: the core lists no space for them. The report is worked out in the core
// from the items the person manages; nothing of it is asked of a site.
import { useState } from 'preact/hooks'
import {
  passwordKinds,
  type CriticalSiteStatus,
  type ReportFinding,
  type SpaceReportSpace,
  type SpaceSiteReport,
} from '../shared/reports-api'
import {
  Badge,
  Button,
  Confirm,
  Group,
  IconButton,
  Notice,
  Section,
  Tile,
  useLoad,
  useToast,
} from '../shared/ui/components'
import { formatDate, t, tCount } from '../shared/ui/i18n'
import { Icon } from '../shared/ui/icons'
import { SiteActions } from './finding-actions'
import { detailLine, kindTitle, ScoreRing, severityText } from './health'
import { ask } from './send'
import { spaceError, statusText } from './spaces-ui'

/** Where a replica keeps a space's report data, in words: its home server, by name when the server gave it. */
export function homeOnlyText(server?: string): string {
  return server === undefined || server === ''
    ? t('reports_homeOnly')
    : t('reports_homeOnlyAt', server)
}

/** What marking (or unmarking) [site] critical did, in words: the plain line for each way it can end. */
export function criticalMessage(
  status: CriticalSiteStatus,
  marked: boolean,
  site: string,
  server?: string,
): string {
  switch (status) {
    case 'saved':
      return t(marked ? 'reports_criticalSaved' : 'reports_criticalRemoved', site)
    case 'unchanged':
      return t('reports_criticalUnchanged')
    case 'forbidden':
      return t('reports_criticalForbidden')
    case 'keysMoved':
      return t('reports_criticalKeysMoved')
    case 'keysPending':
      return t('reports_criticalKeysPending')
    case 'contended':
      return t('reports_criticalContended')
    case 'homeOnly':
      return homeOnlyText(server)
    case 'notResettable':
      return t('reports_criticalNotResettable')
    case 'keyMissing':
      return t('reports_criticalKeyMissing')
    case 'unreadable':
      return t('reports_criticalUnreadable')
  }
}

/**
 * "Ask for a new password": a manager asks the editors of a shared login to change its password. While a request stands, the date is
 * shown instead (a second request would keep the first). [requested] is when the server took it, in Unix seconds.
 */
export function RequestChange(props: {
  spaceId: string
  loginId: string
  name: string
  requested?: number | undefined
  /** In a login's note, where the link looks like the note's others. */
  note?: boolean
  onDone: () => void | Promise<void>
}) {
  const say = useToast()
  const [busy, setBusy] = useState(false)
  if (props.requested !== undefined)
    return <span class="label">{t('reports_requested', formatDate(props.requested * 1000))}</span>
  const send = async () => {
    setBusy(true)
    try {
      const result = await ask('requestPasswordChange', {
        spaceId: props.spaceId,
        loginId: props.loginId,
      })
      // A replica keeps no requests: nothing failed, and the person is told where they are kept
      if ('homeOnly' in result) {
        say(homeOnlyText(result.homeServer))
        return
      }
      say(t('reports_requestSent', props.name))
      await props.onDone()
    } catch (error) {
      say(spaceError(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <button
      type="button"
      class={props.note === true ? 'note-link' : 'link-btn hov health-ignore'}
      aria-label={t('reports_requestChangeOf', props.name)}
      disabled={busy}
      onClick={() => void send()}
    >
      {t('reports_requestChange')}
    </button>
  )
}

function SpaceReportView(props: {
  space: SpaceReportSpace
  onBack: () => void
  onOpenLogin: (id: string) => void
}) {
  const say = useToast()
  const { space } = props
  const report = useLoad(() => ask('spaceReport', { spaceId: space.id }), [space.id])
  const [busy, setBusy] = useState('')
  const [resetting, setResetting] = useState<'asking' | 'busy'>()
  const data = report.value

  // The list was sealed under a key that was replaced and nobody holds: an owner or admin may start it again
  const reset = async () => {
    setResetting('busy')
    try {
      const result = await ask('resetCriticalSites', { spaceId: space.id })
      say(
        result.status === 'saved'
          ? t('reports_criticalResetDone')
          : criticalMessage(result.status, false, '', result.homeServer),
      )
      setResetting(undefined)
      await report.reload()
    } catch (error) {
      say(spaceError(error))
      setResetting('asking')
    }
  }

  const toggle = async (domain: string, mark: boolean) => {
    setBusy(domain)
    try {
      const result = await ask('setCriticalSite', { spaceId: space.id, domain, critical: mark })
      say(criticalMessage(result.status, mark, domain, result.homeServer))
      // A saved list may hold other managers' changes too: read the report again
      if (result.status === 'saved' || result.status === 'unchanged') await report.reload()
    } catch (error) {
      say(spaceError(error))
    } finally {
      setBusy('')
    }
  }

  const star = (domain: string, critical: boolean) =>
    data?.canMarkCritical !== true || domain === '' ? null : (
      <IconButton
        icon="star"
        size={16}
        pressed={critical}
        disabled={busy === domain}
        label={t(critical ? 'reports_spaceCriticalUnmark' : 'reports_spaceCriticalMark', domain)}
        onClick={() => void toggle(domain, !critical)}
      />
    )

  const findingBlock = (site: SpaceSiteReport, finding: ReportFinding) => {
    const items = data?.items ?? {}
    const members = finding.itemIds.filter(
      (id) => site.itemIds.includes(id) && items[id] !== undefined,
    )
    if (members.length === 0) return null
    return (
      <div class="health-item" key={finding.id}>
        <p class="muted small space-finding">
          <Badge
            kind={
              finding.severity === 'critical'
                ? 'danger'
                : finding.severity === 'info'
                  ? 'neutral'
                  : 'warn'
            }
          >
            {t(severityText[finding.severity])}
          </Badge>{' '}
          {t(kindTitle[finding.kind])}
        </p>
        {members.map((id, i) => {
          const item = items[id]!
          return (
            <button
              type="button"
              class="health-open hov"
              key={id}
              aria-label={t('popup_openLogin', item.name)}
              disabled={item.kind !== 'login'}
              onClick={() => props.onOpenLogin(id)}
            >
              <Tile name={item.name} />
              <span class="grow lines">
                <span class="name ellipsis">{item.name}</span>
                {i === 0 && <span class="label ellipsis">{detailLine(finding)}</span>}
                {item.passwordHidden === true && (
                  <span class="label ellipsis">{t('reports_spacePasswordHidden')}</span>
                )}
              </span>
              <Icon name="chevron" size={16} weight={2} />
            </button>
          )
        })}
        <div class="health-actions">
          {passwordKinds.includes(finding.kind) &&
            members.map((id) => (
              <SiteActions key={id} name={items[id]!.name} links={data?.links[id]} />
            ))}
          {/* Only a finding about the password asks for a new one, as the app's does */}
          {passwordKinds.includes(finding.kind) &&
            members
              .filter((id) => items[id]!.kind === 'login')
              .map((id) => (
                <RequestChange
                  key={id}
                  spaceId={space.id}
                  loginId={id}
                  name={items[id]!.name}
                  requested={items[id]!.requested}
                  onDone={() => report.reload()}
                />
              ))}
        </div>
      </div>
    )
  }

  const siteBlock = (site: SpaceSiteReport) => (
    <div class="space-site" key={site.domain === '' ? '(none)' : site.domain}>
      <div class="space-site-head">
        <span class="grow lines">
          <span class="name ellipsis">
            {site.domain === '' ? t('reports_spaceNoSite') : site.domain}
          </span>
          <span class="label">{t('reports_spaceSiteCount', site.findings.length)}</span>
        </span>
        {site.critical && <Badge kind="danger">{t('reports_spaceCriticalBadge')}</Badge>}
        {star(site.domain, site.critical)}
      </div>
      {site.findings.map((finding) => findingBlock(site, finding))}
    </div>
  )

  // A critical site with no finding now is listed so that an owner or admin can still take the mark off
  const shown = new Set((data?.bySite ?? []).map((site) => site.domain))
  const clean = (data?.criticalSites ?? []).filter((domain) => !shown.has(domain))

  return (
    <div class="space-report">
      <div class="actions start">
        <Button icon="back" onClick={props.onBack}>
          {t('reports_spaceAll')}
        </Button>
      </div>
      <h3 class="space-report-title">{t('reports_spaceHeading', space.name)}</h3>
      {report.error !== undefined && <Notice kind="error">{report.error}</Notice>}
      {data !== undefined && (
        <>
          <ScoreRing score={data.score} />
          {data.criticalProblem === 'keyMissing' && (
            <Notice kind="warn">{t('reports_spaceProblemKey')}</Notice>
          )}
          {data.criticalProblem === 'unreadable' && (
            <Notice kind="warn">{t('reports_spaceProblemUnreadable')}</Notice>
          )}
          {data.criticalProblem === 'replaced' && (
            <Notice kind="warn">
              <p>{t('reports_spaceProblemReplaced')}</p>
              {data.canResetCritical === true && (
                <button type="button" class="note-link" onClick={() => setResetting('asking')}>
                  {t('reports_criticalReset')}
                </button>
              )}
            </Notice>
          )}
          {data.criticalProblem === 'homeOnly' && <Notice>{homeOnlyText(data.homeServer)}</Notice>}
          {resetting !== undefined && (
            <Confirm
              title={t('reports_criticalResetTitle')}
              body={t('reports_criticalResetBody')}
              confirmLabel={t('reports_criticalReset')}
              cancelLabel={t('popup_cancel')}
              danger
              busy={resetting === 'busy'}
              onConfirm={() => void reset()}
              onCancel={() => setResetting(undefined)}
            />
          )}
          {data.criticalProblem === 'unavailable' && (
            <Notice kind="warn">{t('reports_spaceProblemOffline')}</Notice>
          )}
          {data.hiddenItems > 0 && (
            <Notice>{tCount('reports_spaceHidden', data.hiddenItems)}</Notice>
          )}
          <p class="note-faint">{t('reports_spaceCriticalNote')}</p>
          {data.bySite.length === 0 ? (
            <div class="all-clear">
              <span class="empty-icon solid" aria-hidden="true">
                <Icon name="shieldCheck" size={24} />
              </span>
              <p class="muted">{t('reports_spaceNoFindings')}</p>
            </div>
          ) : (
            <Section title={t('reports_spaceSites')}>
              <Group>{data.bySite.map(siteBlock)}</Group>
            </Section>
          )}
          {clean.length > 0 && (
            <Section title={t('reports_spaceCleanSites')}>
              <Group>
                {clean.map((domain) => (
                  <div class="space-site-head" key={domain}>
                    <span class="grow lines">
                      <span class="name ellipsis">{domain}</span>
                      <span class="label">{t('reports_spaceCleanSite')}</span>
                    </span>
                    <Badge kind="danger">{t('reports_spaceCriticalBadge')}</Badge>
                    {star(domain, true)}
                  </div>
                ))}
              </Group>
            </Section>
          )}
        </>
      )}
    </div>
  )
}

/**
 * The space reports of the Security hub: a row for each space the person may run the report of, and the report of the one they open.
 * Nothing shows for a person who manages no space, or when the core can't say.
 */
export function SpaceReports(props: { onOpenLogin: (id: string) => void }) {
  const spaces = useLoad(() => ask('spaceReportSpaces'))
  const [open, setOpen] = useState<string>()
  const list = spaces.value ?? []
  if (list.length === 0) return null
  const opened = list.find((space) => space.id === open)
  return (
    <Section title={t('reports_spacesTitle')} class="space-reports">
      {opened === undefined ? (
        <>
          <p class="note-faint">{t('reports_spacesIntro')}</p>
          <Group>
            {list.map((space) => (
              <button
                type="button"
                class="health-open hov"
                key={space.id}
                aria-label={t('reports_spaceOpen', space.name)}
                onClick={() => setOpen(space.id)}
              >
                <Tile name={space.name} />
                <span class="grow lines">
                  <span class="name ellipsis">{space.name}</span>
                  <span class="label ellipsis">{statusText({ status: space.role })}</span>
                </span>
                <Icon name="chevron" size={16} weight={2} />
              </button>
            ))}
          </Group>
        </>
      ) : (
        <SpaceReportView
          space={opened}
          onBack={() => setOpen(undefined)}
          onOpenLogin={props.onOpenLogin}
        />
      )}
    </Section>
  )
}
