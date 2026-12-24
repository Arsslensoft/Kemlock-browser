// The space reports of the fake core (src/shared/reports-api.ts, phase 3): which spaces a person may run a report for, one space's
// findings grouped by site, the critical sites under optimistic concurrency, and the change-password requests. Like the rest of the
// fake it follows the contract (docs/security-reports.md in Klavidor-core, section 12), not the engine: a space is a few facts on the
// fake's disk (a role, a grant per collection, the logins in it) and the findings are the personal report's, over the logins the
// person manages. Klavidor-core's Dart tests hold the real rules.
import type { SpaceNote } from '../../shared/spaces-api'
import {
  type CriticalProblem,
  type CriticalSiteResult,
  type HomeOnlyAnswer,
  type PasswordChangeRequest,
  type ReportFinding,
  type SpaceReport,
  type SpaceReportItem,
  type SpaceReportSpace,
  type SpaceSiteReport,
} from '../../shared/reports-api'
import { fakeFindings, fakeLinks, fakeScore } from './fake-reports'
import { hostOf, registrable, type FakeDisk, type StoredLogin } from './fake'

/** What a person's grant of a collection allows (the chain's `CollectionPermission`). */
export type FakeGrant = 'view' | 'view-hide-passwords' | 'edit' | 'edit-hide-passwords' | 'manage'

/** One request to change a login's password, as the server keeps it. */
export interface FakeRequest {
  itemId: string
  /** The server's clock, Unix seconds. */
  requestedAt: number
}

/** A space of the fake: this account's role and grants, the sealed critical-sites list and the requests the server holds. */
export interface FakeSpace {
  id: string
  name: string
  role: 'owner' | 'admin' | 'custom' | 'member'
  /** This account's grant of each collection, by collection id. An Owner or Admin with none is not hidden from and may not edit. */
  grants: Record<string, FakeGrant>
  /** The sites marked critical (kept sorted, lower case). */
  criticalSites: string[]
  /** The server's revision of the sealed report data; each write adds one. */
  revision: number
  /**
   * Writes other managers make between this client's read and its PUT, one list of sites for each attempt: it makes that PUT a
   * `stale-revision`, and the client reads again and applies the same change. Four of them leave the change contended.
   */
  raceSites?: string[][]
  /** How many PUTs of the report data the server took, and how many it refused as stale. */
  puts?: number
  stale?: number
  /**
   * The server refuses every write with this (`stale-key-version`, `space-keys-pending`, `home-only`), or the blob can't be opened here:
   * `keyMissing` for want of the key this device has yet to fetch, `replaced` for a list under a key nobody holds any more (which a
   * reset replaces), `unreadable` for another version's format.
   */
  blocked?:
    | 'keysMoved'
    | 'keysPending'
    | 'homeOnly'
    | 'keyMissing'
    | 'replaced'
    | 'unreadable'
    | 'offline'
  /** The home server a replica names when it refuses with `home-only`. */
  homeServer?: string
  requests: FakeRequest[]
}

interface Internals {
  disk: FakeDisk
  need(): FakeDisk
  now: () => number
}

const failure = (word: string): Error => Object.assign(new Error(word), { name: 'KemlockError' })

/** What a replica answers for the critical sites: they are kept at its home. */
const homeOnly = (space: FakeSpace): CriticalSiteResult => ({
  status: 'homeOnly',
  ...(space.homeServer === undefined ? {} : { homeServer: space.homeServer }),
})

/** The most times a write is tried against a server that keeps getting ahead of it. */
const attempts = 4

const isAdmin = (space: FakeSpace) => space.role === 'owner' || space.role === 'admin'

/** Whether the account manages the items of [collection]: an Owner or Admin, or a `manage` grant of it. */
export const managesCollection = (space: FakeSpace, collection: string | undefined): boolean =>
  isAdmin(space) || (collection !== undefined && space.grants[collection] === 'manage')

/** Whether every grant the account holds of [collection] hides passwords from it. */
export const hidesPasswords = (space: FakeSpace, collection: string | undefined): boolean => {
  const grant = collection === undefined ? undefined : space.grants[collection]
  return grant === 'view-hide-passwords' || grant === 'edit-hide-passwords'
}

const mayEdit = (space: FakeSpace, collection: string | undefined): boolean => {
  const grant = collection === undefined ? undefined : space.grants[collection]
  return grant === 'edit' || grant === 'edit-hide-passwords' || grant === 'manage'
}

/** A person who runs the report of a space: an Owner or Admin, or one who manages a collection of it. */
const runsReport = (space: FakeSpace): boolean =>
  isAdmin(space) || Object.values(space.grants).includes('manage')

const normalise = (sites: Iterable<string>): string[] =>
  [...new Set([...sites].map((site) => site.trim().toLowerCase()).filter((site) => site !== ''))].sort()

const spaceOf = (disk: FakeDisk, id: string): FakeSpace => {
  const found = disk.reports?.spaces?.find((space) => space.id === id)
  if (found === undefined) throw failure('space_notChecked')
  return found
}

/** The site keys of a login: its websites' registrable domains, or none. */
const domainsOf = (login: StoredLogin): string[] => [
  ...new Set(
    login.websites
      .map((website) => hostOf(website))
      .filter((host): host is string => host !== null)
      .map(registrable),
  ),
]

/** The request on [login], by the server's id of it (the fake's logins have UUID-like ids already). */
const requestOn = (space: FakeSpace, login: StoredLogin): FakeRequest | undefined =>
  space.requests.find((request) => request.itemId === login.id)

/** What a login's view says of the space it is in (`SpaceNote`). */
export function spaceNoteOf(disk: FakeDisk, login: StoredLogin): SpaceNote | undefined {
  if (login.space === undefined) return undefined
  const space = disk.reports?.spaces?.find((held) => held.id === login.space)
  if (space === undefined) return undefined
  const request = requestOn(space, login)
  return {
    id: space.id,
    name: space.name,
    canEdit: mayEdit(space, login.collection),
    passwordHidden: hidesPasswords(space, login.collection),
    ...(login.collection === undefined ? {} : { collection: login.collection }),
    ...(managesCollection(space, login.collection) ? { canRequestChange: true } : {}),
    ...(request === undefined ? {} : { passwordRequest: { at: request.requestedAt } }),
  }
}

/** A saved login's password changed: its request is taken back (the editor's client sends the `DELETE`). */
export function clearRequestOnEdit(disk: FakeDisk, login: StoredLogin): void {
  const space = disk.reports?.spaces?.find((held) => held.id === login.space)
  if (space !== undefined) space.requests = space.requests.filter((request) => request.itemId !== login.id)
}

/** After a sync: a request whose login's password changed since it was made is taken back (`passwordChangedAt` against the server's seconds). */
export function clearRequestsByDate(disk: FakeDisk): void {
  for (const space of disk.reports?.spaces ?? [])
    space.requests = space.requests.filter((request) => {
      const login = disk.logins.find((held) => held.id === request.itemId && held.space === space.id)
      return login?.passwordChangedAt === undefined || login.passwordChangedAt <= request.requestedAt * 1000
    })
}

const rank = ['critical', 'high', 'medium', 'info'] as const
const worst = (findings: ReportFinding[]): number =>
  Math.min(...findings.map((finding) => rank.indexOf(finding.severity)))

/** The logins of [space] that [space]'s account manages, with the passwords it hides blanked (the engine skips a hidden password). */
function scopeOf(disk: FakeDisk, space: FakeSpace): { logins: StoredLogin[]; hidden: Set<string> } {
  const hidden = new Set<string>()
  const logins: StoredLogin[] = []
  for (const login of disk.logins) {
    if (login.space !== space.id || !managesCollection(space, login.collection)) continue
    if (hidesPasswords(space, login.collection)) {
      hidden.add(login.id)
      logins.push({ ...login, password: '', previous: [] })
    } else logins.push(login)
  }
  return { logins, hidden }
}

/** The fake's space report. */
export function fakeSpaceReport(disk: FakeDisk, space: FakeSpace, now: number): SpaceReport {
  if (!runsReport(space)) throw failure('space_notManager')
  const { logins, hidden } = scopeOf(disk, space)
  const scoped: FakeDisk = { ...disk, logins, codes: disk.codes, items: { ...disk.items, cards: [], identities: [] } }
  const found = fakeFindings(scoped, now)
  // A space has no cards, identities or keys here, and a hidden password is not "missing": the person only can't see it
  const findings = found.findings.flatMap((finding): ReportFinding[] => {
    if (finding.kind === 'expired' || finding.kind === 'expiring') return []
    if (finding.kind !== 'missingFields' || !finding.itemIds.every((id) => hidden.has(id))) return [finding]
    if (finding.detail.website !== true) return []
    return [{ ...finding, detail: { ...finding.detail, password: false } }]
  })
  const counts: SpaceReport['counts'] = {}
  for (const finding of findings) counts[finding.kind] = (counts[finding.kind] ?? 0) + 1
  const groups = new Map<string, { findings: ReportFinding[]; itemIds: Set<string> }>()
  for (const finding of findings) {
    const placed = new Set<string>()
    for (const id of finding.itemIds) {
      const login = logins.find((held) => held.id === id)
      const domains = login === undefined ? [] : domainsOf(login)
      for (const domain of domains.length === 0 ? [''] : domains) {
        const group = groups.get(domain) ?? { findings: [], itemIds: new Set<string>() }
        groups.set(domain, group)
        if (!placed.has(domain)) group.findings.push(finding)
        placed.add(domain)
        group.itemIds.add(id)
      }
    }
  }
  const critical = new Set(space.criticalSites)
  const bySite: SpaceSiteReport[] = [...groups.entries()]
    .map(([domain, group]) => ({
      domain,
      critical: critical.has(domain),
      findings: group.findings,
      itemIds: [...group.itemIds].sort(),
    }))
    .sort(
      (a, b) =>
        Number(b.critical) - Number(a.critical) ||
        worst(a.findings) - worst(b.findings) ||
        b.findings.length - a.findings.length ||
        Number(a.domain === '') - Number(b.domain === '') ||
        (a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0),
    )
  const items: Record<string, SpaceReportItem> = {}
  for (const finding of findings)
    for (const id of finding.itemIds) {
      const login = logins.find((held) => held.id === id)
      if (login === undefined) continue
      const request = requestOn(space, login)
      items[id] = {
        kind: 'login',
        name: login.name,
        ...(hidden.has(id) ? { passwordHidden: true } : {}),
        ...(request === undefined ? {} : { requested: request.requestedAt }),
      }
    }
  const problem: CriticalProblem | undefined =
    space.blocked === 'keyMissing' ||
    space.blocked === 'unreadable' ||
    space.blocked === 'replaced' ||
    space.blocked === 'homeOnly'
      ? space.blocked
      : space.blocked === 'offline'
        ? 'unavailable'
        : undefined
  return {
    id: space.id,
    name: space.name,
    score: fakeScore(scoped, findings, []),
    counts,
    bySite,
    items,
    links: fakeLinks(scoped, findings),
    criticalSites: problem === undefined ? [...space.criticalSites] : [],
    ...(problem === undefined ? {} : { criticalProblem: problem }),
    ...(problem === 'homeOnly' && space.homeServer !== undefined
      ? { homeServer: space.homeServer }
      : {}),
    ...(problem === 'replaced' && isAdmin(space) ? { canResetCritical: true } : {}),
    canMarkCritical: isAdmin(space),
    hiddenItems: hidden.size,
  }
}

export interface SpaceReportMethods {
  spaceReportSpaces(): Promise<SpaceReportSpace[]>
  spaceReport(spaceId: string): Promise<SpaceReport>
  setCriticalSite(spaceId: string, domain: string, critical: boolean): Promise<CriticalSiteResult>
  resetCriticalSites(spaceId: string): Promise<CriticalSiteResult>
  requestPasswordChange(
    spaceId: string,
    loginId: string,
  ): Promise<PasswordChangeRequest | HomeOnlyAnswer>
}

/** The space reports of the fake core, put on `FakeCore.prototype`; each runs with the core as `this`. */
export const fakeSpaceReportMethods: SpaceReportMethods & ThisType<Internals> = {
  async spaceReportSpaces(): Promise<SpaceReportSpace[]> {
    const spaces = this.need().reports?.spaces ?? []
    return spaces
      .filter(runsReport)
      .map((space) => ({
        id: space.id,
        name: space.name,
        role: space.role,
        canMarkCritical: isAdmin(space),
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  },

  async spaceReport(spaceId: string): Promise<SpaceReport> {
    const disk = this.need()
    return fakeSpaceReport(disk, spaceOf(disk, spaceId), this.now())
  },

  async setCriticalSite(
    spaceId: string,
    domain: string,
    critical: boolean,
  ): Promise<CriticalSiteResult> {
    const space = spaceOf(this.need(), spaceId)
    const site = domain.trim().toLowerCase()
    if (site === '') throw failure('invalid')
    // Only an Owner or Admin writes the sealed report data
    if (!isAdmin(space)) return { status: 'forbidden' }
    if (space.blocked === 'offline') throw failure('network')
    if (space.blocked === 'homeOnly') return homeOnly(space)
    // The key that would open the list is not held, whether it is yet to be fetched or was replaced
    if (space.blocked === 'replaced') return { status: 'keyMissing' }
    if (space.blocked !== undefined) return { status: space.blocked }
    for (let attempt = 0; attempt < attempts; attempt++) {
      // Read, apply the change to what is found, and write it naming the revision read
      const read = { sites: [...space.criticalSites], revision: space.revision }
      const next = normalise(
        critical ? [...read.sites, site] : read.sites.filter((held) => held !== site),
      )
      if (next.join('\n') === read.sites.join('\n'))
        return { status: 'unchanged', criticalSites: read.sites }
      // Another manager writes between the read and the PUT
      const race = space.raceSites?.shift()
      if (race !== undefined) {
        space.criticalSites = normalise([...space.criticalSites, ...race])
        space.revision += 1
      }
      space.puts = (space.puts ?? 0) + 1
      if (read.revision !== space.revision) {
        space.stale = (space.stale ?? 0) + 1
        continue
      }
      space.criticalSites = next
      space.revision += 1
      return { status: 'saved', criticalSites: [...next] }
    }
    return { status: 'contended' }
  },

  async resetCriticalSites(spaceId: string): Promise<CriticalSiteResult> {
    const space = spaceOf(this.need(), spaceId)
    if (!isAdmin(space)) return { status: 'forbidden' }
    if (space.blocked === 'offline') throw failure('network')
    if (space.blocked === 'homeOnly') return homeOnly(space)
    if (space.blocked === 'keysMoved' || space.blocked === 'keysPending')
      return { status: space.blocked }
    // Only a list that can never be opened again is replaced, so a list that can be read is never wiped
    if (space.blocked !== 'replaced') return { status: 'notResettable' }
    space.criticalSites = []
    space.revision += 1
    delete space.blocked
    return { status: 'saved', criticalSites: [] }
  },

  async requestPasswordChange(
    spaceId: string,
    loginId: string,
  ): Promise<PasswordChangeRequest | HomeOnlyAnswer> {
    const disk = this.need()
    const space = spaceOf(disk, spaceId)
    if (space.blocked === 'homeOnly')
      return { homeOnly: true, ...(space.homeServer === undefined ? {} : { homeServer: space.homeServer }) }
    const login = disk.logins.find((held) => held.id === loginId && held.space === spaceId)
    if (login === undefined) throw failure('notFound')
    if (!managesCollection(space, login.collection)) throw failure('space_notManager')
    // A second request keeps the first
    const held = requestOn(space, login)
    if (held !== undefined) return { itemId: loginId, requestedAt: held.requestedAt }
    const request = { itemId: loginId, requestedAt: Math.floor(this.now() / 1000) }
    space.requests.push(request)
    return { itemId: loginId, requestedAt: request.requestedAt }
  },
}
