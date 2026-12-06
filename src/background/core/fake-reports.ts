// The security reports of the fake core (src/shared/reports-api.ts): findings, dismissals and the report settings on the fake's disk.
// Like the rest of the fake, it follows the contract, not the engine's rules: those are Kemlock-core's (docs/security-reports.md
// there), and the Dart tests hold them. It is small on purpose: the fake knows one breached site, a few two-step sites, a handful of
// leaked passwords, and counts a score under 2 as weak.
import type { LoginHealth } from '../../shared/api'
import { cardYear } from '../../shared/card'
import {
  passwordKinds,
  type CheckNowResult,
  type DatedItem,
  type FindingKind,
  type FindingSeverity,
  type HttpsSwitch,
  type PasswordStrength,
  type ReportFinding,
  type ReportSettingsView,
  type ReportsCoreApi,
  type SecurityReport,
} from '../../shared/reports-api'
import { storedKeysOf } from './fake-keys'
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

/** The fake's few sites that offer passkeys. */
export const passkeySites = new Set(['github.com', 'orbit-cloud.com'])

const severities: Record<FindingKind, FindingSeverity> = {
  exposed: 'critical',
  compromisedSite: 'critical',
  reused: 'high',
  weak: 'high',
  unsecured: 'high',
  noTwoStep: 'medium',
  old: 'medium',
  expired: 'medium',
  historyReused: 'info',
  passkeyAvailable: 'info',
  expiring: 'info',
  missingFields: 'info',
}
const order: FindingKind[] = [
  'exposed',
  'compromisedSite',
  'reused',
  'weak',
  'unsecured',
  'noTwoStep',
  'old',
  'expired',
  'historyReused',
  'passkeyAvailable',
  'expiring',
  'missingFields',
]
const rank: FindingSeverity[] = ['critical', 'high', 'medium', 'info']

const dayMs = 86_400_000
/** How many whole days before the expiry an item starts to be "expiring" (the contract's table). */
const leads: Record<string, number> = { card: 61, identity: 183, passport: 274, pgpKey: 60, sshKey: 60 }
/** What a finding of each severity weighs in the score. */
const weights: Record<FindingSeverity, number> = { critical: 8, high: 4, medium: 2, info: 0 }

/** The last millisecond of the UTC day `yyyy-mm-dd` names, or undefined for text that is not a real day. */
export function endOfDay(text: string | undefined): number | undefined {
  const found = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text ?? '')
  if (found === null) return undefined
  const [year, month, day] = [Number(found[1]), Number(found[2]), Number(found[3])]
  const start = Date.UTC(year, month - 1, day)
  const check = new Date(start)
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day)
    return undefined
  return start + dayMs - 1
}

const utcDate = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

/** A card, identity or key with an expiry, as the report takes it. */
export interface Dated {
  id: string
  type: string
  expiresAt: number
  name: string
  kind: DatedItem['kind']
  pinned: boolean
}

/** The fake's cards, identity documents and keys that expire (the contract's section 2, in short). */
export function datedOf(disk: FakeDisk): Dated[] {
  const out: Dated[] = []
  for (const card of disk.items.cards) {
    const year = cardYear(card.expYear)
    const month = card.expMonth ?? 12
    if (year === null || !Number.isInteger(month) || month < 1 || month > 12) continue
    out.push({
      id: card.id,
      type: 'card',
      expiresAt: Date.UTC(year, month, 1) - 1,
      name: card.name,
      kind: 'card',
      pinned: card.pinned,
    })
  }
  for (const identity of disk.items.identities) {
    const documents = identity.documents.flatMap((document) => {
      const expiresAt = endOfDay(document.expiresOn)
      return expiresAt === undefined ? [] : [{ type: document.type, expiresAt }]
    })
    // A document is superseded by another of its type that expires later; of the rest, the one whose window opens first counts
    const kept = documents.filter(
      (document) =>
        !documents.some((other) => other.type === document.type && other.expiresAt > document.expiresAt),
    )
    const type = (document: { type: string }) => (document.type === 'passport' ? 'passport' : 'identity')
    const opens = (document: { type: string; expiresAt: number }) =>
      document.expiresAt - (leads[type(document)] ?? 0) * dayMs
    const first = kept.reduce<(typeof kept)[number] | undefined>(
      (best, document) => (best === undefined || opens(document) < opens(best) ? document : best),
      undefined,
    )
    if (first !== undefined)
      out.push({
        id: identity.id,
        type: type(first),
        expiresAt: first.expiresAt,
        name: identity.name,
        kind: 'identity',
        pinned: identity.pinned,
      })
  }
  for (const key of storedKeysOf(disk)) {
    const expiresAt = key.kind === 'pgp' ? key.expires : endOfDay(key.expiresOn)
    if (expiresAt === undefined || expiresAt < 1) continue
    out.push({
      id: key.id,
      type: key.kind === 'pgp' ? 'pgpKey' : 'sshKey',
      expiresAt,
      name: key.name,
      kind: 'key',
      pinned: false,
    })
  }
  return out
}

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

/** Whether the entry of [kind] on the item [id] dismisses a finding with [context] (a login's `passwordChangedAt` voids an older one). */
const dismissedBy = (
  disk: FakeDisk,
  id: string,
  kind: FindingKind,
  context: string,
  changedAt?: number,
) => {
  const entry = disk.reports?.dismissed?.[id]?.[kind]
  if (entry === undefined) return false
  if (kind === 'expired' || kind === 'expiring') return entry.context === context
  if (changedAt !== undefined && passwordKinds.includes(kind) && entry.at < changedAt) return false
  return kind === 'compromisedSite' ? entry.context >= context : true
}

/** The report's score from the findings kept, by the contract's formula (null for a vault with no logins). */
export function fakeScore(disk: FakeDisk, findings: ReportFinding[], dated: Dated[]): number | null {
  if (disk.logins.length === 0) return null
  const weight = new Map<string, number>()
  let total = 0
  for (const item of [...disk.logins.map((l) => ({ id: l.id, pinned: l.pinned === true })), ...dated]) {
    weight.set(item.id, item.pinned ? 2 : 1)
    total += item.pinned ? 2 : 1
  }
  let penalty = 0
  for (const finding of findings)
    penalty +=
      weights[finding.severity] * finding.itemIds.reduce((sum, id) => sum + (weight.get(id) ?? 1), 0)
  return Math.floor((1005 * total + 2 * penalty) / (10 * total + 4 * penalty))
}

/** The fake's findings, not yet minus the dismissed ones, and the ones that were left out. */
export function fakeFindings(
  disk: FakeDisk,
  now: number = Date.now(),
): { findings: ReportFinding[]; dismissed: number; dated: Dated[] } {
  const settings = reportSettings(disk)
  const leaks = settings.leakCheck && settings.leakDevice === 'confirmed'
  const logins = disk.logins
  const dated = datedOf(disk)
  const out: ReportFinding[] = []
  let dismissed = 0
  const add = (kind: FindingKind, ids: string[], context: string, detail: ReportFinding['detail']) => {
    const itemIds = [...ids].sort()
    const hidden = itemIds.every((id) => {
      const login = logins.find((l) => l.id === id)
      if (kind === 'noTwoStep' && login?.ignored === true) return true
      return dismissedBy(disk, id, kind, kind === 'reused' ? itemIds.join(',') : context, login?.passwordChangedAt)
    })
    if (hidden) {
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
    if (settings.oldPasswordDays > 0 && login.passwordChangedAt !== undefined) {
      const days = Math.floor((now - login.passwordChangedAt) / dayMs)
      if (days >= settings.oldPasswordDays) add('old', [login.id], '', { days })
    }
    const holders = logins
      .filter((other) => other.id !== login.id && other.previous.includes(login.password))
      .map((other) => other.id)
      .sort()
    if (holders.length > 0) add('historyReused', [login.id], '', { with: holders })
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
    const passkeySite = domains.find((d) => passkeySites.has(d))
    if (passkeySite !== undefined && !passkeyHere)
      add('passkeyAvailable', [login.id], '', { domain: passkeySite })
    const noPassword = login.password === ''
    const noWebsite = login.websites.every((w) => w.trim() === '')
    if (noPassword || noWebsite)
      add('missingFields', [login.id], '', { password: noPassword, website: noWebsite })
  }
  for (const item of dated) {
    const remaining = item.expiresAt - now
    const context = utcDate(item.expiresAt)
    if (remaining < 0) add('expired', [item.id], context, { type: item.type })
    else {
      const days = Math.floor(remaining / dayMs)
      if (days <= (leads[item.type] ?? 0)) add('expiring', [item.id], context, { type: item.type, days })
    }
  }
  out.sort(
    (a, b) =>
      rank.indexOf(a.severity) - rank.indexOf(b.severity) ||
      order.indexOf(a.kind) - order.indexOf(b.kind) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
  return { findings: out, dismissed, dated }
}

/** The contract's `publicHostname` (docs/security-reports.md, "Change-password links"), for the fake's links. */
export function fakePublicHostname(host: string): string | null {
  const name = (host.endsWith('.') ? host.slice(0, -1) : host).replace(/[A-Z]/g, (c) => c.toLowerCase())
  if (name === '' || name.length > 253) return null
  const labels = name.split('.')
  if (labels.length < 2 || !labels.every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))
    return null
  const last = labels[labels.length - 1]!
  if (/^(?:[0-9]+|0x[0-9a-f]*)$/.test(last)) return null
  if (['local', 'localhost', 'internal', 'localdomain', 'lan', 'arpa', 'invalid'].includes(last)) return null
  return name
}

/** "Change on site" and "Open site" for the logins that the password findings name. */
function fakeLinks(disk: FakeDisk, findings: ReportFinding[]): SecurityReport['links'] {
  const ids = new Set(findings.filter((f) => passwordKinds.includes(f.kind)).flatMap((f) => f.itemIds))
  const links: SecurityReport['links'] = {}
  for (const login of disk.logins) {
    if (!ids.has(login.id)) continue
    for (const website of login.websites) {
      const host = hostOf(website)
      const name = host === null ? null : fakePublicHostname(host)
      if (name === null) continue
      links[login.id] = { change: `https://${name}/.well-known/change-password`, site: `https://${name}/` }
      break
    }
  }
  return links
}

/** A login's row of findings, as its view and its page show them. */
export function healthOf(disk: FakeDisk, login: StoredLogin, now?: number): LoginHealth {
  const { findings } = fakeFindings(disk, now)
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
    const { findings, dismissed, dated } = fakeFindings(disk, this.now())
    const counts: SecurityReport['counts'] = {}
    for (const finding of findings) counts[finding.kind] = (counts[finding.kind] ?? 0) + 1
    const items: SecurityReport['items'] = {}
    for (const item of dated)
      if (findings.some((f) => f.itemIds.includes(item.id)))
        items[item.id] = { kind: item.kind, name: item.name }
    const alerts = disk.codes.filter((c) => c.issuer.toLowerCase() === 'orbit cloud').length
    return {
      findings,
      counts,
      score: fakeScore(disk, findings, dated),
      items,
      links: fakeLinks(disk, findings),
      newHits: 0,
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
    const found = fakeFindings(disk, this.now()).findings.find((f) => f.id === findingId)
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
    if (patch.oldPasswordDays !== undefined) reports.oldPasswordDays = Math.max(0, patch.oldPasswordDays)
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
