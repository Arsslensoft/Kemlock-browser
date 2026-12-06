// @vitest-environment jsdom
// The Security hub's phase 2: the findings about old passwords, expired and expiring cards, documents and keys, reused old passwords,
// passkeys on offer and missing details, the score, "Change on site" and "Open site", the dismissal of a card or a key, and the banner
// for logins that a list refresh put on breached sites.
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from './send'
import reportsFr from '../../locales/parts/reports.fr.json'
import type { ReportFinding, SecurityReport } from '../shared/reports-api'
import { ToastProvider } from '../shared/ui/components'
import type { Vault } from './data'
import { HealthPage } from './health'
import {
  background,
  button,
  card,
  click,
  finding,
  identity,
  installChrome,
  login,
  message,
  mount,
  reportSettings,
  securityReport,
  settings,
  text,
  unmountAll,
} from './testing'

vi.mock('./send', async (importActual) => {
  const actual = await importActual<typeof Send>()
  const { background } = await import('./testing')
  return {
    ...actual,
    ask: (...args: [string, Record<string, unknown>?]) => background.ask(...args),
  }
})

beforeEach(() => {
  installChrome()
  background.reset()
})

afterEach(() => {
  unmountAll()
})

const orbit = login({ id: 'l1', name: 'Orbit Cloud', websites: ['https://orbit-cloud.com'] })
const docs = login({
  id: 'l3',
  name: 'Docs',
  username: 'sam',
  websites: ['https://docs.example.org'],
})
const visa = card({ id: 'k1', name: 'Everyday Visa' })

const vaultOf = (over: Partial<Vault> = {}): Vault => ({
  codes: [],
  logins: [orbit, docs],
  backups: [],
  settings: settings(),
  reports: reportSettings(),
  notes: [],
  cards: [visa],
  identities: [identity({ id: 'i1', name: 'Me' })],
  reload: async () => undefined,
  ...over,
})

const kinds: Record<string, ReportFinding> = {
  old: finding({
    id: 'old:l1',
    kind: 'old',
    severity: 'medium',
    itemIds: ['l1'],
    detail: { days: 400 },
  }),
  expired: finding({
    id: 'expired:k1@2026-10-31',
    kind: 'expired',
    severity: 'medium',
    itemIds: ['k1'],
    context: '2026-10-31',
    detail: { type: 'card' },
  }),
  expiring: finding({
    id: 'expiring:i1@2026-12-20',
    kind: 'expiring',
    severity: 'info',
    itemIds: ['i1'],
    context: '2026-12-20',
    detail: { type: 'passport', days: 15 },
  }),
  history: finding({
    id: 'historyReused:l3',
    kind: 'historyReused',
    severity: 'info',
    itemIds: ['l3'],
    detail: { with: ['l1'] },
  }),
  passkey: finding({
    id: 'passkeyAvailable:l1',
    kind: 'passkeyAvailable',
    severity: 'info',
    itemIds: ['l1'],
    detail: { domain: 'orbit-cloud.com' },
  }),
  missing: finding({
    id: 'missingFields:l3',
    kind: 'missingFields',
    severity: 'info',
    itemIds: ['l3'],
    detail: { password: false, website: true },
  }),
}

const items: SecurityReport['items'] = {
  k1: { kind: 'card', name: 'Everyday Visa' },
  i1: { kind: 'identity', name: 'Me' },
  s1: { kind: 'key', name: 'deploy key' },
}

/** A UTC day as the page words it. */
const day = (text: string): string =>
  new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(`${text}T00:00:00Z`),
  )

const showHub = async (
  report: SecurityReport,
  over: {
    vault?: Vault
    opened?: {
      card?: (id: string) => void
      identity?: (id: string) => void
      key?: (route: unknown) => void
    }
  } = {},
) => {
  background.reset({ securityReport: (() => report) as never })
  return mount(
    h(
      ToastProvider,
      null,
      h(HealthPage, {
        vault: over.vault ?? vaultOf(),
        onBack: () => undefined,
        onOpenLogin: () => undefined,
        onOpenCard: over.opened?.card,
        onOpenIdentity: over.opened?.identity,
        onOpenKey: over.opened?.key as never,
        onSettings: () => undefined,
      }),
    ),
  )
}

describe('the security hub, phase 2', () => {
  it('lists every new kind with its severity and count', async () => {
    const root = await showHub(securityReport({ findings: Object.values(kinds), items, score: 70 }))
    for (const [title, count] of [
      ['reports_kindOld', 1],
      ['reports_kindExpired', 1],
      ['reports_kindHistoryReused', 1],
      ['reports_kindPasskeyAvailable', 1],
      ['reports_kindExpiring', 1],
      ['reports_kindMissingFields', 1],
    ] as const)
      expect(text(root)).toContain(`${message('en', title)} · ${count}`)
    // Medium for the old and expired ones, info for the others
    const badges = [...root.querySelectorAll('.badge')].map((badge) => badge.textContent)
    expect(
      badges.filter((badge) => badge === message('en', 'reports_severityMedium')),
    ).toHaveLength(2)
    expect(badges.filter((badge) => badge === message('en', 'reports_severityInfo'))).toHaveLength(
      4,
    )
    expect(text(root)).toContain(message('en', 'reports_detailOld', ['400']))
    expect(text(root)).toContain(message('en', 'reports_detailPasskey', ['orbit-cloud.com']))
    expect(text(root)).toContain(message('en', 'reports_detailMissingWebsite'))
    expect(text(root)).toContain(message('en', 'reports_detailHistoryReused'))
    expect(text(root)).toContain(
      message('en', 'reports_detailExpired', [
        message('en', 'reports_typeCard'),
        day('2026-10-31'),
      ]),
    )
    expect(text(root)).toContain(
      message('en', 'reports_detailExpiring', [
        message('en', 'reports_typePassport'),
        day('2026-12-20'),
      ]),
    )
    // Nothing is said to be all clear while findings are listed
    expect(text(root)).not.toContain(message('en', 'popup_healthNone'))
  })

  it('opens the login, card, identity or key a finding names', async () => {
    const opened = { card: vi.fn(), identity: vi.fn(), key: vi.fn() }
    const root = await showHub(
      securityReport({
        findings: [
          kinds.old!,
          kinds.expired!,
          kinds.expiring!,
          finding({
            id: 'expiring:s1@2026-12-30',
            kind: 'expiring',
            severity: 'info',
            itemIds: ['s1'],
            context: '2026-12-30',
            detail: { type: 'sshKey', days: 25 },
          }),
        ],
        items,
      }),
      { opened },
    )
    await click(button(root, message('en', 'reports_openItem', ['Everyday Visa'])))
    expect(opened.card).toHaveBeenCalledWith('k1')
    await click(button(root, message('en', 'reports_openItem', ['Me'])))
    expect(opened.identity).toHaveBeenCalledWith('i1')
    await click(button(root, message('en', 'reports_openItem', ['deploy key'])))
    expect(opened.key).toHaveBeenCalledWith({ name: 'key', id: 's1' })
  })

  it('shows the score ring, and "No score yet" when the report has none', async () => {
    let root = await showHub(securityReport({ score: 82 }))
    const ring = root.querySelector('svg.score-ring')
    expect(ring?.getAttribute('aria-label')).toBe(message('en', 'reports_scoreAria', ['82']))
    expect(root.querySelector('.score-good')).not.toBeNull()
    expect(text(root)).toContain('82')
    unmountAll()

    root = await showHub(securityReport({ score: null }))
    expect(root.querySelector('svg.score-ring')?.getAttribute('aria-label')).toBe(
      message('en', 'reports_scoreNone'),
    )
    expect(text(root)).toContain(message('en', 'reports_scoreNone'))
    expect(root.querySelector('.score-none')).not.toBeNull()
    unmountAll()

    root = await showHub(securityReport({ score: 31 }))
    expect(root.querySelector('.score-poor')).not.toBeNull()
  })
})

describe('the French words of an expiry', () => {
  it('say that the item "a expiré", which agrees with a feminine type too', () => {
    const expired = (reportsFr as Record<string, string>).reports_detailExpired
    expect(expired).toBe('{type} : a expiré le {date}')
  })
})

describe('"Change on site" and "Open site"', () => {
  const weak = finding({ id: 'weak:l1', kind: 'weak', itemIds: ['l1'] })
  const links = {
    l1: {
      change: 'https://orbit-cloud.com/.well-known/change-password',
      site: 'https://orbit-cloud.com/',
    },
  }

  it('open the addresses the core gave in a new tab, without the opener', async () => {
    const root = await showHub(securityReport({ findings: [weak], links }))
    const change = root.querySelector<HTMLAnchorElement>(
      'a[href="https://orbit-cloud.com/.well-known/change-password"]',
    )
    const site = root.querySelector<HTMLAnchorElement>('a[href="https://orbit-cloud.com/"]')
    expect(change?.textContent).toBe(message('en', 'reports_changeOnSite'))
    expect(change?.getAttribute('aria-label')).toBe(
      message('en', 'reports_changeOnSiteOf', ['Orbit Cloud']),
    )
    expect(site?.textContent).toBe(message('en', 'reports_openSite'))
    for (const link of [change, site]) {
      expect(link?.rel).toBe('noopener noreferrer')
      expect(link?.target).toBe('_blank')
    }
  })

  it('are offered on every kind of password finding, and on no other', async () => {
    const root = await showHub(
      securityReport({
        findings: [
          finding({ id: 'exposed:l1', kind: 'exposed', severity: 'critical', itemIds: ['l1'] }),
          finding({ id: 'reused:l1,l3', kind: 'reused', itemIds: ['l1', 'l3'] }),
          kinds.old!,
          finding({
            id: 'compromisedSite:l1@2026-02-01',
            kind: 'compromisedSite',
            severity: 'critical',
            itemIds: ['l1'],
            context: '2026-02-01',
            detail: { breaches: ['OrbitCloud'], breachDate: '2026-02-01' },
          }),
          kinds.passkey!,
          kinds.missing!,
        ],
        links,
      }),
    )
    // One of each of the four password findings on l1 (l3 has no address): none for the passkey or missing details
    expect(root.querySelectorAll('a[href$="/.well-known/change-password"]')).toHaveLength(4)
    expect(root.querySelectorAll('a[href="https://orbit-cloud.com/"]')).toHaveLength(4)
    expect(text(root)).toContain(message('en', 'reports_changeOnSite'))
  })

  it('are hidden for a login with no valid host, and for an address that is not https', async () => {
    let root = await showHub(securityReport({ findings: [weak], links: {} }))
    expect(root.querySelector('a[href*="change-password"]')).toBeNull()
    expect(text(root)).not.toContain(message('en', 'reports_changeOnSite'))
    expect(text(root)).not.toContain(message('en', 'reports_openSite'))
    unmountAll()

    root = await showHub(
      securityReport({
        findings: [weak],
        links: { l1: { change: 'javascript:alert(1)', site: 'http://orbit-cloud.com/' } },
      }),
    )
    expect(root.querySelector('a[href^="javascript"]')).toBeNull()
    expect(root.querySelector('a[href^="http://"]')).toBeNull()
    expect(text(root)).not.toContain(message('en', 'reports_changeOnSite'))
  })
})

describe('dismissing a card, an identity or a key', () => {
  it('asks the core to dismiss the finding, and the Undo brings it back', async () => {
    background.reset({
      securityReport: (() => securityReport({ findings: [kinds.expired!], items })) as never,
      dismissFinding: (() => undefined) as never,
      restoreFinding: (() => undefined) as never,
    })
    const root = await mount(
      h(
        ToastProvider,
        null,
        h(HealthPage, {
          vault: vaultOf(),
          onBack: () => undefined,
          onOpenLogin: () => undefined,
          onSettings: () => undefined,
        }),
      ),
    )
    await click(button(root, message('en', 'reports_dismissOf', ['Everyday Visa'])))
    expect(background.of('dismissFinding')[0]?.args).toEqual({ findingId: 'expired:k1@2026-10-31' })
    expect(text(root)).toContain(message('en', 'reports_dismissedDone'))
    await click(button(root, message('en', 'tools_undo')))
    expect(background.of('restoreFinding')[0]?.args).toEqual({ findingId: 'expired:k1@2026-10-31' })
  })

  it('says it stays on this browser for a card of a space that can only be read', async () => {
    background.reset({
      securityReport: (() => securityReport({ findings: [kinds.expired!], items })) as never,
      dismissFinding: (() => undefined) as never,
    })
    const shared = card({ id: 'k1', name: 'Everyday Visa', space: { id: 's1', canEdit: false } })
    const root = await mount(
      h(
        ToastProvider,
        null,
        h(HealthPage, {
          vault: vaultOf({ cards: [shared] }),
          onBack: () => undefined,
          onOpenLogin: () => undefined,
          onSettings: () => undefined,
        }),
      ),
    )
    await click(button(root, message('en', 'reports_dismissOf', ['Everyday Visa'])))
    expect(text(root)).toContain(message('en', 'reports_dismissedDevice'))
  })
})

describe('a list refresh that hits logins', () => {
  it('says how many, with no name, and keeps saying it while the page reloads', async () => {
    const hit = finding({
      id: 'compromisedSite:l1@2026-02-01',
      kind: 'compromisedSite',
      severity: 'critical',
      itemIds: ['l1'],
      context: '2026-02-01',
      detail: { breaches: ['OrbitCloud'], breachDate: '2026-02-01' },
    })
    const root = await showHub(securityReport({ findings: [hit], newHits: 2 }))
    expect(text(root)).toContain(message('en', 'reports_newHits', ['2']))
    // The next report no longer carries the count: the banner stays for as long as the page is open
    background.reset({
      securityReport: (() => securityReport({ findings: [hit] })) as never,
      dismissFinding: (() => undefined) as never,
    })
    await click(button(root, message('en', 'reports_dismissOf', ['Orbit Cloud'])))
    expect(text(root)).toContain(message('en', 'reports_newHits', ['2']))
  })

  it('says nothing when no list hit anything new', async () => {
    const root = await showHub(securityReport({ newHits: 0 }))
    expect(text(root)).not.toContain(message('en', 'reports_newHits', ['0']))
    expect(root.querySelector('.notice.warn')).toBeNull()
  })
})
