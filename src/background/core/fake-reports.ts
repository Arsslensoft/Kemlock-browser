// The security reports of the fake core (src/shared/reports-api.ts): findings, dismissals and the report settings on the fake's disk.
// Like the rest of the fake, it follows the contract, not the engine's rules: those are Kemlock-core's (docs/security-reports.md
// there), and the Dart tests hold them. It is small on purpose: the fake knows one breached site, a few two-step sites, a handful of
// leaked passwords, and counts a score under 2 as weak.
import type { LoginHealth } from '../../shared/api'
import type {
  CheckNowResult,
  FindingKind,
  FindingSeverity,
  HttpsSwitch,
  PasswordStrength,
  ReportFinding,
  ReportSettingsView,
  ReportsCoreApi,
  SecurityReport,
} from '../../shared/reports-api'
import {
  breachedPasswords,
  hostOf,
  registrable,
  strengthOf,
  twoStepSites,
  type FakeDisk,
  type StoredLogin,
} from './fake'

/** What the fake keeps of the reports on its disk. */
export interface ReportsDisk {
  /** The synced settings (`changedAt` per field is the real thing's; the fake keeps the values). */
  leakCheck?: boolean
  listRefresh?: boolean
  oldPasswordDays?: number
  /** This device's answer; never synced. */
  leakDevice?: 'confirmed' | 'declined'
  /** Dismissals by login: `{ loginId: { kind: { at, context } } }`. */
  dismissed?: Record<string, Partial<Record<FindingKind, { at: number; context: string }>>>
  /** When "Check now" last asked for newer lists. */
  checkedAt?: number
}

interface Internals {
  disk: FakeDisk
  need(): FakeDisk
  now: () => number
}

const failure = (word: string): Error => Object.assign(new Error(word), { name: 'KemlockError' })

/** The fake's one breach with passwords, as `fake-tools.ts` lists it. */
const breach = { name: 'OrbitCloud', domain: 'orbit-cloud.com', breachDate: '2026-02-01' }

const severities: Record<FindingKind, FindingSeverity> = {
  exposed: 'critical',
  compromisedSite: 'critical',
  reused: 'high',
  weak: 'high',
  unsecured: 'high',
  noTwoStep: 'medium',
}
const order: FindingKind[] = [
  'exposed',
  'compromisedSite',
  'reused',
  'weak',
  'unsecured',
  'noTwoStep',
]
const rank: FindingSeverity[] = ['critical', 'high', 'medium', 'info']

const privateHost = /^(localhost|.*\.localhost|.*\.local|127\.|10\.|192\.168\.|169\.254\.|\[::1\])/

/** The `http://` addresses of a login the report names: not a rule that is a pattern or "never", and not a local address. */
export function insecureAddresses(login: StoredLogin): string[] {
  return login.websites.filter((uri) => {
    if (!uri.trim().toLowerCase().startsWith('http://')) return false
    const rule = login.websiteRules?.find((r) => r.uri === uri)?.match
    if (rule === 'regex' || rule === 'never') return false
    const host = hostOf(uri)
    return host !== null && !privateHost.test(host)
  })
}

export function reportSettings(disk: FakeDisk): ReportSettingsView {
  const held = disk.reports ?? {}
  const leakCheck = held.leakCheck === true
  return {
    leakCheck,
    listRefresh: held.listRefresh === true,
    oldPasswordDays: held.oldPasswordDays ?? 365,
    // A synced check that is off has nothing to confirm
    leakDevice: leakCheck ? (held.leakDevice ?? 'unasked') : 'unasked',
  }
}

const dismissedBy = (disk: FakeDisk, login: StoredLogin, kind: FindingKind, context: string) => {
  if (kind === 'noTwoStep' && login.ignored) return true
  const entry = disk.reports?.dismissed?.[login.id]?.[kind]
  if (entry === undefined) return false
  if (login.passwordChangedAt !== undefined && entry.at < login.passwordChangedAt) return false
  return kind === 'compromisedSite' ? entry.context >= context : true
}

/** The fake's findings, not yet minus the dismissed ones, and the ones that were left out. */
export function fakeFindings(disk: FakeDisk): { findings: ReportFinding[]; dismissed: number } {
  const settings = reportSettings(disk)
  const leaks = settings.leakCheck && settings.leakDevice === 'confirmed'
  const logins = disk.logins
  const out: ReportFinding[] = []
  let dismissed = 0
  const add = (kind: FindingKind, ids: string[], context: string, detail: ReportFinding['detail']) => {
    const members = logins.filter((l) => ids.includes(l.id))
    const itemIds = [...ids].sort()
    if (members.every((l) => dismissedBy(disk, l, kind, kind === 'reused' ? itemIds.join(',') : context))) {
      dismissed += 1
      return
    }
    out.push({
      id: `${kind}:${itemIds.join(',')}${context === '' ? '' : `@${context}`}`,
      kind,
      severity: severities[kind],
      itemIds,
      context,
      detail,
    })
  }
  const groups = new Map<string, string[]>()
  for (const login of logins) {
    if (login.password === '') continue
    groups.set(login.password, [...(groups.get(login.password) ?? []), login.id])
    if (leaks && breachedPasswords.has(login.password)) add('exposed', [login.id], '', { count: 1000 })
    if (strengthOf(login.password) < 2)
      add('weak', [login.id], '', { score: strengthOf(login.password), guessesLog10: 3 })
  }
  for (const ids of groups.values()) if (ids.length > 1) add('reused', ids, '', { size: ids.length })
  for (const login of logins) {
    const domains = login.websites.map((w) => hostOf(w)).filter((h): h is string => h !== null).map(registrable)
    const since = Date.parse(breach.breachDate)
    if (
      domains.includes(breach.domain) &&
      (login.passwordChangedAt === undefined || login.passwordChangedAt < since)
    )
      add('compromisedSite', [login.id], breach.breachDate, {
        breaches: [breach.name],
        breachDate: breach.breachDate,
      })
    const uris = insecureAddresses(login)
    if (uris.length > 0) add('unsecured', [login.id], '', { uris })
    const site = domains.find((d) => twoStepSites.has(d))
    const passkeyHere = (disk.passkeys ?? []).some((p) =>
      domains.some((d) => d === registrable(p.rpId)),
    )
    if (login.codeId === undefined && site !== undefined && !passkeyHere)
      add('noTwoStep', [login.id], '', { domain: site, documentation: `https://2fa.directory/${site}` })
  }
  out.sort(
    (a, b) =>
      rank.indexOf(a.severity) - rank.indexOf(b.severity) ||
      order.indexOf(a.kind) - order.indexOf(b.kind) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
  return { findings: out, dismissed }
}

/** A login's row of findings, as its view and its page show them. */
export function healthOf(disk: FakeDisk, login: StoredLogin): LoginHealth {
  const { findings } = fakeFindings(disk)
  const has = (kind: FindingKind) => findings.some((f) => f.kind === kind && f.itemIds.includes(login.id))
  return {
    reused: has('reused'),
    weak: has('weak'),
    withoutItsCode: has('noTwoStep'),
    ...(has('exposed') ? { breached: true } : {}),
    ...(has('compromisedSite') ? { compromised: true } : {}),
    ...(has('unsecured') ? { unsecured: true } : {}),
    ignored: login.ignored || disk.reports?.dismissed?.[login.id]?.noTwoStep !== undefined,
  }
}

/** The reports of the fake core, put on `FakeCore.prototype`; each runs with the core as `this`. */
export const fakeReportsMethods: ReportsCoreApi & ThisType<Internals> = {
  async securityReport(): Promise<SecurityReport> {
    const disk = this.need()
    const { findings, dismissed } = fakeFindings(disk)
    const counts: SecurityReport['counts'] = {}
    for (const finding of findings) counts[finding.kind] = (counts[finding.kind] ?? 0) + 1
    const alerts = disk.codes.filter((c) => c.issuer.toLowerCase() === 'orbit cloud').length
    return {
      findings,
      counts,
      dismissed,
      settings: reportSettings(disk),
      leakFailed: 0,
      serviceBreaches: alerts,
      lists: {
        breachesUpdated: '2026-11-15',
        twoFactorUpdated: '2026-11-15',
        passkeysUpdated: '2026-11-15',
        ...(disk.reports?.checkedAt === undefined ? {} : { checkedAt: disk.reports.checkedAt }),
      },
    }
  },

  async dismissFinding(findingId: string): Promise<void> {
    const disk = this.need()
    const found = fakeFindings(disk).findings.find((f) => f.id === findingId)
    if (found === undefined) throw failure('notFound')
    const reports = (disk.reports ??= {})
    const dismissed = (reports.dismissed ??= {})
    for (const id of found.itemIds) {
      const entry = {
        at: this.now(),
        context: found.kind === 'reused' ? found.itemIds.join(',') : found.context,
      }
      dismissed[id] = { ...dismissed[id], [found.kind]: entry }
      // "Don't warn" is read by clients that don't know the dismissals
      if (found.kind === 'noTwoStep') {
        const login = disk.logins.find((l) => l.id === id)
        if (login !== undefined) login.ignored = true
      }
    }
  },

  async restoreFinding(findingId: string): Promise<void> {
    const disk = this.need()
    // A dismissed finding is not in the report any more: its id (`kind:id,id@context`) names what to bring back
    const colon = findingId.indexOf(':')
    const kind = findingId.slice(0, colon)
    const ids = findingId
      .slice(colon + 1)
      .split('@')[0]!
      .split(',')
      .filter((id) => id !== '')
    if (colon < 0 || !order.includes(kind as FindingKind) || ids.length === 0) throw failure('notFound')
    for (const id of ids) {
      const held = disk.reports?.dismissed?.[id]
      if (held !== undefined) delete held[kind as FindingKind]
      if (kind === 'noTwoStep') {
        const login = disk.logins.find((l) => l.id === id)
        if (login !== undefined) login.ignored = false
      }
    }
  },

  async switchToHttps(loginId: string): Promise<HttpsSwitch> {
    const login = this.need().logins.find((l) => l.id === loginId)
    if (login === undefined) throw failure('notFound')
    const targets = insecureAddresses(login)
    login.websites = login.websites.map((uri) => (targets.includes(uri) ? uri.replace(/^http:/i, 'https:') : uri))
    if (login.websiteRules !== undefined)
      login.websiteRules = login.websiteRules.map((rule) => ({
        ...rule,
        uri: targets.includes(rule.uri) ? rule.uri.replace(/^http:/i, 'https:') : rule.uri,
      }))
    return { changed: targets.length }
  },

  async reportSettings(): Promise<ReportSettingsView> {
    return reportSettings(this.need())
  },

  async saveReportSettings(patch): Promise<ReportSettingsView> {
    const disk = this.need()
    const reports = (disk.reports ??= {})
    if (patch.listRefresh !== undefined) reports.listRefresh = patch.listRefresh
    if (patch.leakCheck !== undefined) {
      reports.leakCheck = patch.leakCheck
      // Turning it on is the person's own say here; turning it off clears the confirmation
      if (patch.leakCheck) reports.leakDevice = 'confirmed'
      else delete reports.leakDevice
    }
    return reportSettings(disk)
  },

  async decideLeakCheck(confirmed: boolean): Promise<ReportSettingsView> {
    const disk = this.need()
    if (disk.reports?.leakCheck !== true) throw failure('invalid')
    disk.reports.leakDevice = confirmed ? 'confirmed' : 'declined'
    return reportSettings(disk)
  },

  async checkNow(): Promise<CheckNowResult> {
    const disk = this.need()
    const settings = reportSettings(disk)
    const on = settings.leakCheck && settings.leakDevice === 'confirmed'
    const breached = on
      ? disk.logins.filter((login) => breachedPasswords.has(login.password)).length
      : 0
    if (settings.listRefresh) (disk.reports ??= {}).checkedAt = this.now()
    return {
      at: this.now(),
      passwords: { on, breached, failed: 0 },
      lists: { on: settings.listRefresh, checked: settings.listRefresh, updated: false },
    }
  },

  async passwordStrength(password: string): Promise<PasswordStrength> {
    const score = password === '' ? 0 : Math.min(strengthOf(password), 4)
    return { score, guessesLog10: score * 3 }
  },
}
