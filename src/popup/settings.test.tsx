// @vitest-environment jsdom
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from './send'
import type { Settings, SyncStatus } from '../shared/api'
import type { ReportSettingsView } from '../shared/reports-api'
import { ToastProvider } from '../shared/ui/components'
import { App } from './app'
import {
  background,
  button,
  choose,
  click,
  installChrome,
  message,
  mount,
  reportSettings,
  selectOf,
  settings,
  switchOf,
  syncStatus,
  text,
  toggle,
  unlockedHandlers,
  unmountAll,
  vaultState,
  type FakeChrome,
} from './testing'

vi.mock('./send', async (importActual) => {
  const actual = await importActual<typeof Send>()
  const { background } = await import('./testing')
  return {
    ...actual,
    ask: (...args: [string, Record<string, unknown>?]) => background.ask(...args),
  }
})

const openPopup = () => mount(h(ToastProvider, null, h(App, null)))

let fake: FakeChrome
let current: Settings
let status: SyncStatus | null
let reports: ReportSettingsView

/** The popup over a vault whose settings and sync status the test can change. */
function setUp(over: { granted?: boolean; reports?: ReportSettingsView } = {}) {
  current = settings()
  status = null
  reports = over.reports ?? reportSettings()
  background.reset({
    ...unlockedHandlers({ reports }),
    reportSettings: (() => reports) as never,
    saveReportSettings: ((args: {
      settings: { leakCheck?: boolean; listRefresh?: boolean; oldPasswordDays?: number }
    }) => {
      reports = {
        ...reports,
        ...args.settings,
        ...(args.settings.leakCheck === true ? { leakDevice: 'confirmed' as const } : {}),
      }
      return reports
    }) as never,
    decideLeakCheck: ((args: { confirmed: boolean }) => {
      reports = { ...reports, leakDevice: args.confirmed ? 'confirmed' : 'declined' }
      return reports
    }) as never,
    settings: (() => current) as never,
    saveSettings: ((args: { settings: Partial<Settings> }) => {
      current = { ...current, ...args.settings }
      return current
    }) as never,
    allSitesGranted: (() => over.granted ?? false) as never,
    syncStatus: (() => status) as never,
  })
}

async function openSettings(lang: 'en' | 'fr' = 'en') {
  const root = await openPopup()
  await click(button(root, message(lang, 'popup_settings')))
  return root
}

beforeEach(() => {
  fake = installChrome()
})

afterEach(() => {
  unmountAll()
})

describe('the settings', () => {
  it('saves the auto-lock time and the clipboard seconds', async () => {
    setUp()
    const root = await openSettings()
    await choose(selectOf(root, 'Lock after'), '15')
    expect(background.of('saveSettings')[0]?.args).toEqual({ settings: { autoLockMinutes: 15 } })
    await choose(selectOf(root, 'Clear the clipboard after'), '60')
    expect(background.of('saveSettings')[1]?.args).toEqual({ settings: { clipboardSeconds: 60 } })
    expect(selectOf(root, 'Lock after')!.value).toBe('15')
  })

  it('says a locked screen locks nothing where the browser never reports one', async () => {
    const note = message('en', 'popup_lockOnSleepOnly')
    const api = (globalThis as unknown as { chrome: { idle?: unknown } }).chrome
    setUp()
    // Firefox's idle API: the event is there, the list of states is not
    api.idle = { onStateChanged: { addListener: () => {} } }
    expect((await openSettings()).textContent).toContain(note)
    unmountAll()
    api.idle = { onStateChanged: { addListener: () => {} }, IdleState: { LOCKED: 'locked' } }
    expect((await openSettings()).textContent).not.toContain(note)
  })

  it('saves each switch', async () => {
    setUp()
    const root = await openSettings()
    await toggle(switchOf(root, 'Lock when the computer sleeps'), false)
    await toggle(switchOf(root, 'Offer the MFA code after the password'), false)
    await toggle(switchOf(root, 'Offer to save logins'), false)
    expect(background.of('saveSettings').map((call) => call.args.settings)).toEqual([
      { lockOnSleep: false },
      { codeAfterPassword: false },
      { offerToSave: false },
    ])
  })

  it('shows the privacy notice before the password check turns on, and sends nothing until it is confirmed', async () => {
    setUp()
    const root = await openSettings()
    await toggle(switchOf(root, 'Check for breached passwords'), true)
    expect(text(root)).toContain(message('en', 'reports_notice_body'))
    expect(background.of('saveReportSettings')).toHaveLength(0)
    await click(button(root, message('en', 'popup_cancel')))
    expect(background.of('saveReportSettings')).toHaveLength(0)

    await toggle(switchOf(root, 'Check for breached passwords'), true)
    await click(button(root, message('en', 'reports_notice_turnOn')))
    expect(background.of('saveReportSettings')[0]?.args).toEqual({
      settings: { leakCheck: true },
    })
    expect(switchOf(root, 'Check for breached passwords')!.checked).toBe(true)
  })

  it('saves the daily refresh of the lists and turns the password check off without asking', async () => {
    setUp()
    const root = await openSettings()
    await toggle(switchOf(root, message('en', 'tools_refreshSwitch')), true)
    expect(background.of('saveReportSettings')[0]?.args).toEqual({
      settings: { listRefresh: true },
    })
    await toggle(switchOf(root, 'Check for breached passwords'), true)
    await click(button(root, message('en', 'reports_notice_turnOn')))
    await toggle(switchOf(root, 'Check for breached passwords'), false)
    expect(background.of('saveReportSettings')[2]?.args).toEqual({
      settings: { leakCheck: false },
    })
  })

  it('saves how old a password may get before the report names it, and Off turns that report off', async () => {
    setUp()
    const root = await openSettings()
    const label = message('en', 'reports_oldPasswords')
    expect(selectOf(root, label)?.value).toBe('365')
    expect([...(selectOf(root, label)?.options ?? [])].map((option) => option.value)).toEqual([
      '90',
      '180',
      '365',
      '730',
      '0',
    ])
    await choose(selectOf(root, label), '730')
    await choose(selectOf(root, label), '0')
    expect(background.of('saveReportSettings').map((call) => call.args)).toEqual([
      { settings: { oldPasswordDays: 730 } },
      { settings: { oldPasswordDays: 0 } },
    ])
    expect(selectOf(root, label)?.value).toBe('0')
    expect([...(selectOf(root, label)?.options ?? [])].find((o) => o.value === '0')?.text).toBe(
      message('en', 'reports_oldOff'),
    )
  })

  it('lists an age another device chose, so the choice always shows what the setting is', async () => {
    setUp({ reports: reportSettings({ oldPasswordDays: 100 }) })
    const root = await openSettings()
    const select = selectOf(root, message('en', 'reports_oldPasswords'))
    expect(select?.value).toBe('100')
    expect([...(select?.options ?? [])].at(-1)?.text).toBe(
      message('en', 'reports_oldAfter', ['100']),
    )
  })

  it("shows the banner for a check turned on elsewhere, and keeps this device's refusal", async () => {
    setUp({ reports: reportSettings({ leakCheck: true }) })
    const root = await openSettings()
    expect(text(root)).toContain(message('en', 'reports_bannerTitle'))
    await click(button(root, message('en', 'reports_notOnThisDevice')))
    expect(background.of('decideLeakCheck')[0]?.args).toEqual({ confirmed: false })
    expect(text(root)).toContain(message('en', 'reports_declinedHere'))
    await click(button(root, message('en', 'reports_turnOnHere')))
    expect(background.of('decideLeakCheck')[1]?.args).toEqual({ confirmed: true })
  })

  it('asks for all sites from the switch’s own click, then turns the buttons on', async () => {
    setUp()
    const root = await openSettings()
    expect(switchOf(root, 'Button in sign-in and MFA code fields')!.checked).toBe(false)
    await toggle(switchOf(root, 'Button in sign-in and MFA code fields'), true)
    expect(fake.permissionRequests).toEqual([{ origins: ['<all_urls>'] }])
    expect(background.of('saveSettings')[0]?.args).toEqual({ settings: { buttonsOnPages: true } })
    expect(switchOf(root, 'Button in sign-in and MFA code fields')!.checked).toBe(true)
    expect(text(root)).toContain(message('en', 'popup_accessAll'))
  })

  it('leaves the buttons off when all sites is refused', async () => {
    setUp()
    fake.grant = false
    const root = await openSettings()
    await toggle(switchOf(root, 'Button in sign-in and MFA code fields'), true)
    expect(background.of('saveSettings')).toHaveLength(0)
    expect(text(root)).toContain(message('en', 'popup_accessRefused'))
  })

  it('can stop allowing all sites', async () => {
    setUp({ granted: true })
    current = settings({ buttonsOnPages: true })
    const root = await openSettings()
    expect(switchOf(root, 'Button in sign-in and MFA code fields')!.checked).toBe(true)
    await click(button(root, 'Stop allowing all sites'))
    expect(fake.permissionRemovals).toEqual([{ origins: ['<all_urls>'] }])
    expect(background.of('saveSettings')[0]?.args).toEqual({
      settings: { buttonsOnPages: false, listOnFocus: false },
    })
  })

  it('asks for all sites from the list-on-focus switch too, and turns only that setting on', async () => {
    setUp()
    current = settings({ listOnFocus: false })
    const root = await openSettings()
    const label = message('en', 'popup_listOnFocus')
    expect(switchOf(root, label)!.checked).toBe(false)
    await toggle(switchOf(root, label), true)
    expect(fake.permissionRequests).toEqual([{ origins: ['<all_urls>'] }])
    expect(background.of('saveSettings')[0]?.args).toEqual({ settings: { listOnFocus: true } })
    expect(switchOf(root, label)!.checked).toBe(true)
  })

  it('leaves the list on focus off when all sites is refused, and turns it off without asking', async () => {
    setUp({ granted: true })
    current = settings({ listOnFocus: true })
    const root = await openSettings()
    const label = message('en', 'popup_listOnFocus')
    expect(switchOf(root, label)!.checked).toBe(true)
    await toggle(switchOf(root, label), false)
    expect(fake.permissionRequests).toEqual([])
    expect(background.of('saveSettings')[0]?.args).toEqual({ settings: { listOnFocus: false } })
  })

  it('sets up again, and removes Klavidor from this browser after confirming', async () => {
    setUp()
    let exists = true
    background.set({
      popup: (() => ({ state: vaultState({ exists }) })) as never,
      removeVault: (() => {
        exists = false
      }) as never,
    })
    const root = await openSettings()
    await click(button(root, 'Set up again'))
    expect(fake.tabsCreated).toEqual(['chrome-extension://kemlock/src/setup/index.html#again'])

    await click(button(root, 'Remove Klavidor from this browser'))
    expect(background.of('removeVault')).toHaveLength(0)
    await click(button(root, 'Remove'))
    expect(background.of('removeVault')).toHaveLength(1)
    expect(fake.tabsCreated.at(-1)).toBe('chrome-extension://kemlock/src/setup/index.html')
  })

  it('keeps the algorithm names in a section closed at first', async () => {
    setUp()
    const root = await openSettings()
    const details = root.querySelector<HTMLDetailsElement>('details.technical')
    expect(details?.open).toBe(false)
    expect(details?.querySelector('summary')?.textContent).toBe('Technical details')
    expect(details?.textContent).toContain('ML-KEM-1024')
  })

  it('shows no Premium anywhere', async () => {
    setUp()
    status = syncStatus({ place: 'kemlock' })
    const root = await openSettings()
    expect(text(root)).not.toMatch(/premium|upgrade|paywall|subscribe|purchase/i)
  })
})

describe('the sync card', () => {
  it('offers to set sync up when there is none', async () => {
    setUp()
    const root = await openSettings()
    expect(text(root)).toContain(message('en', 'popup_syncOff'))
    await click(button(root, 'Set up sync'))
    expect(fake.tabsCreated.at(-1)).toBe('chrome-extension://kemlock/src/setup/index.html#again')
  })

  it('shows where it syncs, and syncs now', async () => {
    setUp()
    status = syncStatus({
      place: 'kemlock',
      server: 'https://vault.example.com',
      account: 'sam@example.com',
      deviceName: 'Klavidor · Chrome',
      lastSync: Date.parse('2026-11-20T10:00:00Z'),
    })
    background.set({
      syncNow: (() => ({ ...status!, lastSync: Date.parse('2026-11-21T10:00:00Z') })) as never,
    })
    const root = await openSettings()
    const card = text(root)
    for (const value of [
      'Klavidor Server',
      'https://vault.example.com',
      'sam@example.com',
      'Klavidor · Chrome',
    ])
      expect(card).toContain(value)

    await click(button(root, 'Sync now'))
    expect(background.of('syncNow')).toHaveLength(1)
  })

  it('says why sync stopped in the app’s words, English and French', async () => {
    setUp()
    status = syncStatus({ problem: 'kemlockOlder' })
    let root = await openSettings()
    expect(text(root)).toContain(message('en', 'sync_problem_kemlockOlder'))
    unmountAll()

    fake = installChrome('fr')
    root = await openSettings('fr')
    expect(text(root)).toContain(message('fr', 'sync_problem_kemlockOlder'))
    expect(message('fr', 'sync_problem_kemlockOlder')).not.toBe(
      message('en', 'sync_problem_kemlockOlder'),
    )
  })

  it('takes a restored server’s copy only after asking', async () => {
    setUp()
    status = syncStatus({ place: 'kemlock', problem: 'kemlockOlder' })
    background.set({ acceptRestored: (() => ({ ...status!, problem: undefined })) as never })
    // The banner above the lists offers it, not the settings card
    const root = await openPopup()
    await click(button(root, message('en', 'popup_restored')))
    expect(background.of('acceptRestored')).toHaveLength(0)
    expect(text(root)).toContain(message('en', 'popup_restoredTitle'))
    const confirm = root.querySelector<HTMLElement>('.confirm')!
    await click(button(confirm, message('en', 'popup_restored')))
    expect(background.of('acceptRestored')).toHaveLength(1)
  })

  it('opens setup to sign in again after a session the server ended', async () => {
    setUp()
    status = syncStatus({ place: 'kemlock', problem: 'sessionEnded' })
    const root = await openSettings()
    await click(button(root, 'Sign in again'))
    expect(fake.tabsCreated.at(-1)).toBe('chrome-extension://kemlock/src/setup/index.html#signin')
  })

  it('says how many would go and offers Keep, Review and Remove', async () => {
    setUp()
    status = syncStatus({
      problem: 'removals',
      pendingRemovals: 6,
      scopeSize: 22,
      pendingRemovalItems: [
        { name: 'GitHub', kind: 'code' },
        { name: 'Bank', kind: 'login' },
      ],
    })
    background.set({
      confirmRemovals: (() => syncStatus({ lastSync: Date.now() })) as never,
      keepRemovals: (() => syncStatus({ lastSync: Date.now() })) as never,
    })
    const root = await openSettings()
    expect(text(root)).toContain('would remove 6 of 22 items')

    // Review lists them by name and kind, and sends nothing
    expect(text(root)).not.toContain('GitHub')
    await click(button(root, 'Review'))
    expect(text(root)).toContain('GitHub')
    expect(text(root)).toContain('Bank')
    expect(text(root)).toContain('Login')
    expect(background.of('keepRemovals')).toHaveLength(0)
    expect(background.of('confirmRemovals')).toHaveLength(0)

    // Remove asks first
    await click(button(root, 'Remove'))
    expect(text(root)).toContain(message('en', 'popup_removalsTitle', ['6']))
    expect(background.of('confirmRemovals')).toHaveLength(0)
    await click(button(root, 'Remove'))
    expect(background.of('confirmRemovals')).toHaveLength(1)
    expect(background.of('keepRemovals')).toHaveLength(0)
  })

  it('offers to start a missing sync file again, after a question', async () => {
    setUp()
    status = syncStatus({ problem: 'missing' })
    background.set({
      restartSyncFile: (() => {
        status = syncStatus({ lastSync: Date.now() })
      }) as never,
    })
    const root = await openSettings()
    await click(button(root, message('en', 'sync_missing_restart')))
    expect(background.of('restartSyncFile')).toHaveLength(0)
    expect(text(root)).toContain(message('en', 'sync_missing_confirmBody'))
    await click(button(root, message('en', 'sync_missing_confirm')))
    expect(background.of('restartSyncFile')).toHaveLength(1)
    expect(text(root)).not.toContain(message('en', 'sync_missing_body'))
  })

  it('keeps everything with Keep, at once', async () => {
    setUp()
    status = syncStatus({ problem: 'removals', pendingRemovals: 7 })
    background.set({ keepRemovals: (() => syncStatus({ lastSync: Date.now() })) as never })
    const root = await openSettings()
    // With no total, the count stands alone; a sync that can't name them says so
    expect(text(root)).toContain('would remove 7 items')
    await click(button(root, 'Review'))
    expect(text(root)).toContain(message('en', 'popup_removalsNoList'))
    await click(button(root, 'Keep'))
    expect(background.of('keepRemovals')).toHaveLength(1)
    expect(background.of('confirmRemovals')).toHaveLength(0)
    expect(text(root)).not.toContain('would remove')
  })

  it('says how many items of the vault are held back, and keeps or deletes each', async () => {
    setUp()
    status = syncStatus({ place: 'kemlock', account: 'sam@example.com' })
    background.set({
      heldItems: (() => [{ id: 'h1', kind: 'login', name: 'Bank', canKeep: true }]) as never,
      keepHeld: (() => undefined) as never,
      deleteHeld: (() => undefined) as never,
    })
    const root = await openSettings()
    expect(text(root)).toContain('1 item is held back.')
    await click(button(root, message('en', 'popup_heldShow')))
    expect(text(root)).toContain('Bank')
    await click(button(root, message('en', 'popup_heldKeep')))
    expect(background.of('keepHeld')[0]?.args).toEqual({ item: 'h1' })
    await click(button(root, message('en', 'popup_heldDelete')))
    expect(background.of('deleteHeld')).toHaveLength(0)
    await click(button(root.querySelector('.confirm')!, message('en', 'popup_heldDelete')))
    expect(background.of('deleteHeld')[0]?.args).toEqual({ item: 'h1' })
  })

  it('signs out only after confirming, and keeps nothing of the old sync on screen', async () => {
    setUp()
    status = syncStatus({ account: 'sam@example.com' })
    background.set({ signOut: (() => undefined) as never })
    const root = await openSettings()
    await click(button(root, 'Sign out'))
    expect(background.of('signOut')).toHaveLength(0)
    expect(text(root)).toContain(message('en', 'popup_signOutTitle'))
    await click(button(root, 'Sign out'))
    expect(background.of('signOut')).toHaveLength(1)
    expect(text(root)).toContain(message('en', 'popup_syncOff'))
  })

  it('names the shared items never sent, and signs out only as the person then says', async () => {
    setUp()
    status = syncStatus({ account: 'sam@example.com' })
    background.set({
      signOut: ((message: { choice?: string }) =>
        message.choice === undefined
          ? [{ id: 's1', name: 'Team', count: 2, cannotKeep: 1 }]
          : null) as never,
    })
    const root = await openSettings()
    await click(button(root, 'Sign out'))
    await click(button(root, 'Sign out'))
    expect(text(root)).toContain(message('en', 'popup_unsentTitle'))
    expect(text(root)).toContain('Team')
    expect(text(root)).toContain('2 items')
    await click(button(root, message('en', 'popup_unsentStay')))
    expect(background.of('signOut')).toHaveLength(1)
    expect(text(root)).not.toContain(message('en', 'popup_unsentTitle'))

    await click(button(root, 'Sign out'))
    await click(button(root, 'Sign out'))
    await click(button(root, message('en', 'popup_unsentKeep')))
    expect(background.of('signOut').at(-1)?.args).toEqual({ choice: 'keep' })
  })
})
