// @vitest-environment jsdom
// The space reports in the Security hub and the change-password requests on a login: nothing for a person who manages no space, the
// report by site with critical sites first, the star of an owner or admin and what each way of saving ends in, passwords a grant hides,
// "Ask for a new password", and the banner an editor sees on the login while a request stands.
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from './send'
import type {
  CriticalSiteResult,
  SpaceReport,
  SpaceReportSpace,
  SpaceSiteReport,
} from '../shared/reports-api'
import type { SpaceNote } from '../shared/spaces-api'
import { ToastProvider } from '../shared/ui/components'
import type { Vault } from './data'
import { App } from './app'
import { HealthPage } from './health'
import {
  background,
  button,
  click,
  finding,
  installChrome,
  login,
  message,
  mount,
  reportSettings,
  securityReport,
  settings,
  text,
  unlockedHandlers,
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
  background.reset()
})

const day = (seconds: number): string =>
  new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(new Date(seconds * 1000))

const requestedAt = 1_800_000_000

const bank = login({ id: 'sp-fin', name: 'Bank', websites: ['http://bank.com/login'] })
const docs = login({ id: 'sp-all', name: 'Docs', websites: ['https://other.com'] })

const vaultOf = (): Vault => ({
  codes: [],
  logins: [bank, docs],
  backups: [],
  settings: settings(),
  reports: reportSettings(),
  notes: [],
  cards: [],
  identities: [],
  reload: async () => undefined,
})

const owner: SpaceReportSpace = {
  id: 'space-1',
  name: 'Team',
  role: 'owner',
  canMarkCritical: true,
}
const manager: SpaceReportSpace = {
  id: 'space-1',
  name: 'Team',
  role: 'member',
  canMarkCritical: false,
}

const weakBank = finding({
  id: 'weak:sp-fin',
  kind: 'weak',
  severity: 'high',
  itemIds: ['sp-fin'],
  detail: { score: 1 },
})
const unsecuredBank = finding({
  id: 'unsecured:sp-fin',
  kind: 'unsecured',
  severity: 'high',
  itemIds: ['sp-fin'],
  detail: { uris: ['http://bank.com/login'] },
})
const weakDocs = finding({
  id: 'weak:sp-all',
  kind: 'weak',
  severity: 'high',
  itemIds: ['sp-all'],
  detail: { score: 0 },
})

const site = (
  domain: string,
  critical: boolean,
  ...rest: Partial<SpaceSiteReport>[]
): SpaceSiteReport => ({
  domain,
  critical,
  findings: [],
  itemIds: [],
  ...Object.assign({}, ...rest),
})

const spaceReport = (over: Partial<SpaceReport> = {}): SpaceReport => ({
  id: 'space-1',
  name: 'Team',
  score: 62,
  counts: { weak: 2, unsecured: 1 },
  bySite: [
    site('other.com', true, { findings: [weakDocs], itemIds: ['sp-all'] }),
    site('bank.com', false, { findings: [weakBank, unsecuredBank], itemIds: ['sp-fin'] }),
  ],
  items: {
    'sp-fin': { kind: 'login', name: 'Bank' },
    'sp-all': { kind: 'login', name: 'Docs' },
  },
  links: {
    'sp-fin': { change: 'https://bank.com/.well-known/change-password', site: 'https://bank.com/' },
  },
  criticalSites: ['other.com'],
  canMarkCritical: true,
  hiddenItems: 0,
  ...over,
})

const showHub = (spaces: SpaceReportSpace[], reports: SpaceReport[], extra = {}) => {
  let read = 0
  background.reset({
    securityReport: (() => securityReport()) as never,
    spaceReportSpaces: (() => spaces) as never,
    spaceReport: (() => reports[Math.min(read++, reports.length - 1)]) as never,
    ...extra,
  })
  return mount(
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
}

const openReport = async (root: HTMLElement, name = 'Team') =>
  click(button(root, message('en', 'reports_spaceOpen', [name])))

describe('the space reports in the security hub', () => {
  it('leave no trace for a person who manages no space', async () => {
    const root = await showHub([], [])
    expect(text(root)).not.toContain(message('en', 'reports_spacesTitle'))
    expect(background.of('spaceReport')).toHaveLength(0)
  })

  it('leave no trace either when the core can not say', async () => {
    background.reset({
      securityReport: (() => securityReport()) as never,
      spaceReportSpaces: (() => {
        throw new Error('unsupported')
      }) as never,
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
    expect(text(root)).not.toContain(message('en', 'reports_spacesTitle'))
  })

  it('list the spaces a person manages, with their role, and open one', async () => {
    const root = await showHub([manager], [spaceReport({ canMarkCritical: false })])
    expect(text(root)).toContain(message('en', 'reports_spacesTitle'))
    expect(text(root)).toContain('Team')
    expect(text(root)).toContain(message('en', 'spaces_status_member'))
    expect(background.of('spaceReport')).toHaveLength(0)
    await openReport(root)
    expect(background.of('spaceReport')[0]!.args).toEqual({ spaceId: 'space-1' })
    expect(text(root)).toContain(message('en', 'reports_spaceHeading', ['Team']))
    expect(root.querySelector('.space-report .score-ring')?.getAttribute('aria-label')).toBe(
      message('en', 'reports_scoreAria', ['62']),
    )
  })

  it('show the sites in the order the core gives, critical ones first, with each finding and the login it names', async () => {
    const root = await showHub([owner], [spaceReport()])
    await openReport(root)
    const heads = [...root.querySelectorAll('.space-site-head .name')].map((el) => el.textContent)
    expect(heads).toEqual(['other.com', 'bank.com'])
    const badges = [...root.querySelectorAll('.space-site-head .badge')].map((el) => el.textContent)
    expect(badges).toEqual([message('en', 'reports_spaceCriticalBadge')])
    expect(text(root)).toContain(message('en', 'reports_spaceSiteCount', ['2']))
    expect(text(root)).toContain(message('en', 'reports_kindWeak'))
    expect(text(root)).toContain(message('en', 'reports_kindUnsecured'))
    expect(text(root)).toContain('Bank')
    // "Change on site" is offered for a password finding of a login with a public site
    expect(
      root.querySelector('a[href="https://bank.com/.well-known/change-password"]'),
    ).not.toBeNull()
  })

  it('say what a group of items with no site is, and when there is nothing to report', async () => {
    const root = await showHub(
      [owner],
      [spaceReport({ bySite: [site('', false, { findings: [weakDocs], itemIds: ['sp-all'] })] })],
    )
    await openReport(root)
    expect(text(root)).toContain(message('en', 'reports_spaceNoSite'))
    unmountAll()
    const clear = await showHub(
      [owner],
      [spaceReport({ bySite: [], criticalSites: [], score: 100 })],
    )
    await openReport(clear)
    expect(text(clear)).toContain(message('en', 'reports_spaceNoFindings'))
  })

  it('open the login a finding names', async () => {
    const opened = vi.fn()
    background.reset({
      securityReport: (() => securityReport()) as never,
      spaceReportSpaces: (() => [owner]) as never,
      spaceReport: (() => spaceReport()) as never,
    })
    const root = await mount(
      h(
        ToastProvider,
        null,
        h(HealthPage, {
          vault: vaultOf(),
          onBack: () => undefined,
          onOpenLogin: opened,
          onSettings: () => undefined,
        }),
      ),
    )
    await openReport(root)
    await click(button(root, 'Open Docs'))
    expect(opened).toHaveBeenCalledWith('sp-all')
  })

  it('tell of a password a grant hides, and of how many items it applies to', async () => {
    const root = await showHub(
      [owner],
      [
        spaceReport({
          hiddenItems: 1,
          items: {
            'sp-fin': { kind: 'login', name: 'Bank', passwordHidden: true },
            'sp-all': { kind: 'login', name: 'Docs' },
          },
        }),
      ],
    )
    await openReport(root)
    expect(text(root)).toContain(message('en', 'reports_spaceHidden_one'))
    expect(text(root)).toContain(message('en', 'reports_spacePasswordHidden'))
  })

  it('says how many items have a hidden password in the right number', async () => {
    const root = await showHub([owner], [spaceReport({ hiddenItems: 3 })])
    await openReport(root)
    expect(text(root)).toContain(message('en', 'reports_spaceHidden_other', ['3']))
    expect(text(root)).not.toContain(message('en', 'reports_spaceHidden_one'))
  })

  it('say why the critical sites are not shown', async () => {
    for (const [problem, key] of [
      ['keyMissing', 'reports_spaceProblemKey'],
      ['unreadable', 'reports_spaceProblemUnreadable'],
      ['unavailable', 'reports_spaceProblemOffline'],
    ] as const) {
      const root = await showHub([owner], [spaceReport({ criticalProblem: problem })])
      await openReport(root)
      expect(text(root), problem).toContain(message('en', key))
      unmountAll()
    }
  })
})

describe('marking a site critical', () => {
  const setCritical = (result: CriticalSiteResult) => vi.fn(() => result)

  it('is offered to an owner or admin, as a star on each site, and not to a manager of a collection', async () => {
    const root = await showHub([owner], [spaceReport()])
    await openReport(root)
    expect(button(root, message('en', 'reports_spaceCriticalMark', ['bank.com']))).not.toBeNull()
    expect(button(root, message('en', 'reports_spaceCriticalUnmark', ['other.com']))).not.toBeNull()
    expect(
      button(root, message('en', 'reports_spaceCriticalUnmark', ['other.com']))?.getAttribute(
        'aria-pressed',
      ),
    ).toBe('true')
    unmountAll()
    const member = await showHub([manager], [spaceReport({ canMarkCritical: false })])
    await openReport(member)
    expect(member.querySelector('.space-site-head .icon-btn')).toBeNull()
    // The mark itself is still shown to them
    expect(text(member)).toContain(message('en', 'reports_spaceCriticalBadge'))
  })

  it('saves through the core, says so, and reads the report again', async () => {
    const save = setCritical({ status: 'saved', criticalSites: ['bank.com', 'other.com'] })
    const after = spaceReport({
      criticalSites: ['bank.com', 'other.com'],
      bySite: [
        site('bank.com', true, { findings: [weakBank], itemIds: ['sp-fin'] }),
        site('other.com', true, { findings: [weakDocs], itemIds: ['sp-all'] }),
      ],
    })
    const root = await showHub([owner], [spaceReport(), after], { setCriticalSite: save })
    await openReport(root)
    await click(button(root, message('en', 'reports_spaceCriticalMark', ['bank.com'])))
    expect(save).toHaveBeenCalledWith({ spaceId: 'space-1', domain: 'bank.com', critical: true })
    expect(text(root)).toContain(message('en', 'reports_criticalSaved', ['bank.com']))
    expect(background.of('spaceReport')).toHaveLength(2)
    expect(
      [...root.querySelectorAll('.space-site-head .name')].map((el) => el.textContent),
    ).toEqual(['bank.com', 'other.com'])
  })

  it('takes the mark off a site, and says so', async () => {
    const save = setCritical({ status: 'saved', criticalSites: [] })
    const root = await showHub([owner], [spaceReport()], { setCriticalSite: save })
    await openReport(root)
    await click(button(root, message('en', 'reports_spaceCriticalUnmark', ['other.com'])))
    expect(save).toHaveBeenCalledWith({ spaceId: 'space-1', domain: 'other.com', critical: false })
    expect(text(root)).toContain(message('en', 'reports_criticalRemoved', ['other.com']))
  })

  it('keeps a critical site with no finding listed, so its mark can come off', async () => {
    const root = await showHub(
      [owner],
      [spaceReport({ criticalSites: ['other.com', 'quiet.com'] })],
    )
    await openReport(root)
    expect(text(root)).toContain(message('en', 'reports_spaceCleanSites'))
    expect(button(root, message('en', 'reports_spaceCriticalUnmark', ['quiet.com']))).not.toBeNull()
  })

  it('says each way a save can end in its own words, and reads again only when the list is as asked', async () => {
    for (const [status, key, reads] of [
      ['unchanged', 'reports_criticalUnchanged', 2],
      ['forbidden', 'reports_criticalForbidden', 1],
      ['keysMoved', 'reports_criticalKeysMoved', 1],
      ['keysPending', 'reports_criticalKeysPending', 1],
      ['contended', 'reports_criticalContended', 1],
      ['homeOnly', 'reports_homeOnly', 1],
      ['notResettable', 'reports_criticalNotResettable', 1],
      ['keyMissing', 'reports_criticalKeyMissing', 1],
      ['unreadable', 'reports_criticalUnreadable', 1],
    ] as const) {
      const root = await showHub([owner], [spaceReport()], {
        setCriticalSite: setCritical({ status }),
      })
      await openReport(root)
      await click(button(root, message('en', 'reports_spaceCriticalMark', ['bank.com'])))
      expect(text(root), status).toContain(message('en', key))
      expect(background.of('spaceReport'), status).toHaveLength(reads)
      unmountAll()
    }
  })

  it('says what went wrong when the core fails', async () => {
    const root = await showHub([owner], [spaceReport()], {
      setCriticalSite: () => {
        throw new Error('space_notChecked')
      },
    })
    await openReport(root)
    await click(button(root, message('en', 'reports_spaceCriticalMark', ['bank.com'])))
    expect(text(root)).toContain(message('en', 'spaces_err_notChecked'))
  })
})

describe('a list sealed under a replaced key', () => {
  const replaced = (over: Partial<SpaceReport> = {}) =>
    spaceReport({
      criticalSites: [],
      criticalProblem: 'replaced',
      canResetCritical: true,
      ...over,
    })
  const resetButton = (root: HTMLElement) => button(root, message('en', 'reports_criticalReset'))

  it('is said to be replaced, with a reset an owner or admin confirms', async () => {
    const reset = vi.fn(() => ({ status: 'saved' as const, criticalSites: [] }))
    const root = await showHub([owner], [replaced(), spaceReport({ criticalSites: [] })], {
      resetCriticalSites: reset,
    })
    await openReport(root)
    expect(text(root)).toContain(message('en', 'reports_spaceProblemReplaced'))
    // Nothing is sent until the person confirms
    await click(resetButton(root))
    expect(reset).not.toHaveBeenCalled()
    expect(text(root)).toContain(message('en', 'reports_criticalResetTitle'))
    await click(root.querySelector('.confirm .btn.danger'))
    expect(reset).toHaveBeenCalledWith({ spaceId: 'space-1' })
    expect(text(root)).toContain(message('en', 'reports_criticalResetDone'))
    // The report is read again, and no longer says it
    expect(background.of('spaceReport')).toHaveLength(2)
    expect(text(root)).not.toContain(message('en', 'reports_spaceProblemReplaced'))
  })

  it('is not reset when the person cancels', async () => {
    const reset = vi.fn(() => ({ status: 'saved' as const }))
    const root = await showHub([owner], [replaced()], { resetCriticalSites: reset })
    await openReport(root)
    await click(resetButton(root))
    await click(button(root, message('en', 'popup_cancel')))
    expect(reset).not.toHaveBeenCalled()
    expect(text(root)).not.toContain(message('en', 'reports_criticalResetTitle'))
  })

  it('is told to a member who may not reset it, with no button', async () => {
    const root = await showHub(
      [manager],
      [spaceReport({ canMarkCritical: false, criticalSites: [], criticalProblem: 'replaced' })],
    )
    await openReport(root)
    expect(text(root)).toContain(message('en', 'reports_spaceProblemReplaced'))
    expect(resetButton(root)).toBeNull()
  })

  it('says what a reset that wrote nothing found', async () => {
    const root = await showHub([owner], [replaced()], {
      resetCriticalSites: () => ({ status: 'notResettable' }),
    })
    await openReport(root)
    await click(resetButton(root))
    await click(root.querySelector('.confirm .btn.danger'))
    expect(text(root)).toContain(message('en', 'reports_criticalNotResettable'))
  })

  it('keeps the question open and says why when the core fails', async () => {
    const root = await showHub([owner], [replaced()], {
      resetCriticalSites: () => {
        throw new Error('space_notChecked')
      },
    })
    await openReport(root)
    await click(resetButton(root))
    await click(root.querySelector('.confirm .btn.danger'))
    expect(text(root)).toContain(message('en', 'spaces_err_notChecked'))
    expect(text(root)).toContain(message('en', 'reports_criticalResetTitle'))
  })
})

describe('a space that is a replica', () => {
  it('says its report data is kept on its home server, by name when it has one', async () => {
    const root = await showHub(
      [owner],
      [spaceReport({ criticalSites: [], criticalProblem: 'homeOnly', homeServer: 'home.example' })],
    )
    await openReport(root)
    expect(text(root)).toContain(message('en', 'reports_homeOnlyAt', ['home.example']))
    unmountAll()
    const unnamed = await showHub(
      [owner],
      [spaceReport({ criticalSites: [], criticalProblem: 'homeOnly' })],
    )
    await openReport(unnamed)
    expect(text(unnamed)).toContain(message('en', 'reports_homeOnly'))
    expect(text(unnamed)).not.toContain(message('en', 'reports_homeOnlyAt', ['']))
  })

  it('says it too, instead of failing, when a mark is set', async () => {
    const root = await showHub([owner], [spaceReport()], {
      setCriticalSite: () => ({ status: 'homeOnly', homeServer: 'home.example' }),
    })
    await openReport(root)
    await click(button(root, message('en', 'reports_spaceCriticalMark', ['bank.com'])))
    expect(text(root)).toContain(message('en', 'reports_homeOnlyAt', ['home.example']))
  })

  it('says it for the ask button, and does not say a request was sent', async () => {
    const root = await showHub([owner], [spaceReport()], {
      requestPasswordChange: () => ({ homeOnly: true, homeServer: 'home.example' }),
    })
    await openReport(root)
    await click(button(root, message('en', 'reports_requestChangeOf', ['Bank'])))
    expect(text(root)).toContain(message('en', 'reports_homeOnlyAt', ['home.example']))
    expect(text(root)).not.toContain(message('en', 'reports_requestSent', ['Bank']))
    // Nothing stands, so the button is still there
    expect(button(root, message('en', 'reports_requestChangeOf', ['Bank']))).not.toBeNull()
  })
})

describe('asking for a new password from the report', () => {
  const ask = (name: string) => message('en', 'reports_requestChangeOf', [name])

  it('asks the editors of the login, and shows the date once the request stands', async () => {
    const send = vi.fn(() => ({ itemId: 'sp-fin', requestedAt }))
    const after = spaceReport({
      items: {
        'sp-fin': { kind: 'login', name: 'Bank', requested: requestedAt },
        'sp-all': { kind: 'login', name: 'Docs' },
      },
    })
    const root = await showHub([owner], [spaceReport(), after], { requestPasswordChange: send })
    await openReport(root)
    await click(button(root, ask('Bank')))
    expect(send).toHaveBeenCalledWith({ spaceId: 'space-1', loginId: 'sp-fin' })
    expect(text(root)).toContain(message('en', 'reports_requestSent', ['Bank']))
    expect(text(root)).toContain(message('en', 'reports_requested', [day(requestedAt)]))
    // A second request would keep the first, so there is no button for it
    expect(button(root, ask('Bank'))).toBeNull()
    expect(button(root, ask('Docs'))).not.toBeNull()
  })

  it('is offered under a finding about the password, and not under one about the site', async () => {
    const root = await showHub([owner], [spaceReport()])
    await openReport(root)
    // Bank has a weak password and an http:// address: one button, under the weak one
    expect(
      [...root.querySelectorAll('button')].filter(
        (el) => el.getAttribute('aria-label') === ask('Bank'),
      ),
    ).toHaveLength(1)
    unmountAll()
    const siteOnly = await showHub(
      [owner],
      [
        spaceReport({
          bySite: [site('bank.com', false, { findings: [unsecuredBank], itemIds: ['sp-fin'] })],
        }),
      ],
    )
    await openReport(siteOnly)
    expect(text(siteOnly)).toContain(message('en', 'reports_kindUnsecured'))
    expect(button(siteOnly, ask('Bank'))).toBeNull()
  })

  it('says why when the core refuses', async () => {
    const root = await showHub([owner], [spaceReport()], {
      requestPasswordChange: () => {
        throw new Error('space_notManager')
      },
    })
    await openReport(root)
    await click(button(root, ask('Bank')))
    expect(text(root)).toContain(message('en', 'spaces_err_notManager'))
  })
})

describe('change-password requests on a login', () => {
  const inSpace = (over: Partial<SpaceNote>) =>
    login({
      id: 'sp-all',
      name: 'Docs',
      space: { id: 'space-1', name: 'Team', canEdit: true, ...over },
    })
  const openLogin = async (loginView: ReturnType<typeof login>, extra = {}) => {
    background.reset({ ...unlockedHandlers({ codes: [], logins: [loginView] }), ...extra })
    const root = await mount(h(ToastProvider, null, h(App, null)))
    await click(button(root, 'Logins 1'))
    await click(button(root, 'Open Docs'))
    return root
  }

  it('shows an editor a banner while a request stands, with its date', async () => {
    const root = await openLogin(inSpace({ passwordRequest: { at: requestedAt } }))
    expect(text(root)).toContain(message('en', 'reports_requestBannerTitle'))
    expect(text(root)).toContain(message('en', 'reports_requestBannerBody', [day(requestedAt)]))
    // Nothing to ask: this person does not manage the login
    expect(text(root)).not.toContain(message('en', 'reports_requestChange'))
  })

  it('shows no banner without a request, or to a person who may only view the login', async () => {
    const none = await openLogin(inSpace({}))
    expect(text(none)).not.toContain(message('en', 'reports_requestBannerTitle'))
    unmountAll()
    const viewer = await openLogin(
      inSpace({ canEdit: false, passwordRequest: { at: requestedAt } }),
    )
    expect(text(viewer)).not.toContain(message('en', 'reports_requestBannerTitle'))
  })

  it('offers a manager the request, which they send once', async () => {
    const send = vi.fn(() => ({ itemId: 'sp-all', requestedAt }))
    const root = await openLogin(inSpace({ canRequestChange: true }), {
      requestPasswordChange: send,
    })
    await click(button(root, message('en', 'reports_requestChangeOf', ['Docs'])))
    expect(send).toHaveBeenCalledWith({ spaceId: 'space-1', loginId: 'sp-all' })
    expect(text(root)).toContain(message('en', 'reports_requestSent', ['Docs']))
  })

  it('shows a manager the date instead of the button while a request stands', async () => {
    const root = await openLogin(
      inSpace({ canRequestChange: true, canEdit: false, passwordRequest: { at: requestedAt } }),
    )
    expect(text(root)).toContain(message('en', 'reports_requested', [day(requestedAt)]))
    expect(button(root, message('en', 'reports_requestChangeOf', ['Docs']))).toBeNull()
  })

  it('offers no request for a login outside a space, or one the person does not manage', async () => {
    const root = await openLogin(login({ id: 'sp-all', name: 'Docs' }))
    expect(text(root)).not.toContain(message('en', 'reports_requestChange'))
    unmountAll()
    const editor = await openLogin(inSpace({}))
    expect(text(editor)).not.toContain(message('en', 'reports_requestChange'))
  })
})
