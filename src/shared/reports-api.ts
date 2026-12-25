// The security reports (docs/security-reports.md in Klavidor-core; plan phases 1 to 3): what the core's report engine finds in the open
// vault's logins, the report settings that sync with the vault, and what the pages and the background ask of it. `ReportsCoreApi` is
// what the background calls in the Dart core (core/lib/src/reports_service.dart answers each by name, with the arguments in order);
// `ReportsPageApi` is what the extension's own pages may ask the background (each request is `{ kind, ...args }`).

/** What a finding is about, in the order the contract lists them (the order the hub shows them in). */
export type FindingKind =
  | 'exposed'
  | 'compromisedSite'
  | 'reused'
  | 'weak'
  | 'unsecured'
  | 'noTwoStep'
  | 'old'
  | 'expired'
  | 'historyReused'
  | 'passkeyAvailable'
  | 'expiring'
  | 'missingFields'

export const findingKinds: readonly FindingKind[] = [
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

/** The kinds that are about a login's password: the ones that offer "Change on site". */
export const passwordKinds: readonly FindingKind[] = [
  'exposed',
  'reused',
  'weak',
  'old',
  'compromisedSite',
]

/** The kinds whose items are cards, identities and keys (the others are about logins). */
export const datedKinds: readonly FindingKind[] = ['expired', 'expiring']

export type FindingSeverity = 'critical' | 'high' | 'medium' | 'info'

/** What each kind adds (the contract's `detail`). Everything in it is plain text or numbers: never HTML. */
export interface FindingDetail {
  /** `exposed`: how many times the password is in known breaches. */
  count?: number
  /** `compromisedSite`: the breaches of the site since the password was set, and the newest one's day. */
  breaches?: string[]
  breachDate?: string
  /** `reused`: how many logins share the password. */
  size?: number
  /** `weak`: zxcvbn's score, 0 to 2, and the guesses' base-10 logarithm. */
  score?: number
  guessesLog10?: number
  /** `unsecured`: the `http://` addresses. */
  uris?: string[]
  /** `noTwoStep`: the site, and the page of 2fa.directory's data that explains two-step sign-in there (an `https://` address). */
  domain?: string
  documentation?: string | null
  /** `old`: how many whole days ago the password was set; `expiring`: how many whole days are left (0 on the last day). */
  days?: number
  /** `historyReused`: the ids of the other logins that kept this password in their history. */
  with?: string[]
  /** `expired` and `expiring`: `card`, `identity`, `passport`, `pgpKey` or `sshKey`. */
  type?: string
  /** `missingFields`: which part the login lacks (true: missing). */
  password?: boolean
  website?: boolean
}

/** One finding of the engine, about one login or a group of them. */
export interface ReportFinding {
  /** Stable: the kind, the ids and the context, which a dismissal names. */
  id: string
  kind: FindingKind
  severity: FindingSeverity
  /** The logins it is about, sorted (the cards, identities or keys, for `expired` and `expiring`). */
  itemIds: string[]
  context: string
  detail: FindingDetail
}

/** This device's own answer to the password check the synced setting turned on: it is never synced. */
export type LeakDevice = 'confirmed' | 'declined' | 'unasked'

/** The report settings, which sync with the vault, and this device's choice about the password check. */
export interface ReportSettingsView {
  /** Look passwords up in Pwned Passwords (k-anonymity), on every device that confirms it. */
  leakCheck: boolean
  /** Ask for newer breach, two-step and passkey lists once a day. */
  listRefresh: boolean
  /** How old a password may be, in days, before the report names it; 0 turns the check off. */
  oldPasswordDays: number
  leakDevice: LeakDevice
}

/** A card, identity or key that an `expired` or `expiring` finding names, as the page lists it. */
export interface DatedItem {
  kind: 'card' | 'identity' | 'key'
  name: string
}

/** Where "Change on site" and "Open site" go for a login: `https://` addresses the core built from a public hostname of the login. */
export interface SiteLinks {
  /** `https://<host>/.well-known/change-password`: the site sends the person to its own page, or to its front page. */
  change: string
  /** `https://<host>/`. */
  site: string
}

/** The lists the report matches the logins against. */
export interface ReportLists {
  /** The day each list was made, `yyyy-mm-dd`; empty when the extension has none. */
  breachesUpdated: string
  twoFactorUpdated: string
  passkeysUpdated: string
  /** When the lists were last asked for newer ones. */
  checkedAt?: number
}

/** The report of the open vault's logins. */
export interface SecurityReport {
  /** Sorted by severity, kind and id; a dismissed finding is not in it. */
  findings: ReportFinding[]
  /** How many findings of each kind there are; a kind with none is left out. */
  counts: Partial<Record<FindingKind, number>>
  /** 0 to 100, or null when there is no score yet (a vault with no logins). */
  score: number | null
  /** The cards, identities and keys the `expired` and `expiring` findings name, by id. */
  items: Record<string, DatedItem>
  /** By login id, for the logins that the password findings name and that have a public website; none for the others. */
  links: Record<string, SiteLinks>
  /**
   * How many logins a refreshed breach list newly put on a breached site since the last report (only while the list refresh is on;
   * 0 for the first report). Only the count crosses: the notification says no names.
   */
  newHits: number
  /** How many findings the person (or a sharing member) dismissed. */
  dismissed: number
  settings: ReportSettingsView
  /** How many passwords the last lookup got no answer for. */
  leakFailed: number
  /** How many alerts there are for the services of the vault's codes and backup-code lists (breached services). */
  serviceBreaches: number
  lists: ReportLists
}

/** What "Check now" did. */
export interface CheckNowResult {
  at: number
  passwords: { on: boolean; breached: number; failed: number }
  lists: { on: boolean; checked: boolean; updated: boolean }
}

/** What switching a login to https did: how many of its addresses changed. */
export interface HttpsSwitch {
  changed: number
}

/** A password's strength as the estimator gives it: the meters show `score`. */
export interface PasswordStrength {
  /** 0 (very weak) to 4 (very strong). */
  score: number
  guessesLog10: number
}

/** A space whose report the person may run: a confirmed Owner or Admin of it, or a member with `manage` on a collection. */
export interface SpaceReportSpace {
  id: string
  name: string
  role: 'owner' | 'admin' | 'custom' | 'member'
  /** Only an Owner or Admin writes the space's critical sites; a member who manages a collection sees them but can't change them. */
  canMarkCritical: boolean
}

/** The findings on one site of a space. The group of `domain: ''` holds the items with no site (cards, identities, keys, a login with no website). */
export interface SpaceSiteReport {
  /** The registrable domain, or `''` for the group of items with no site. */
  domain: string
  /** A manager marked the site critical; critical sites come first. */
  critical: boolean
  /** In the engine's order; a finding about logins on several sites is in the group of each, whole. */
  findings: ReportFinding[]
  /** The items of this site that have a finding, sorted, each once. */
  itemIds: string[]
}

/** What a finding's item is in a space report, by id. */
export interface SpaceReportItem {
  kind: 'login' | 'card' | 'identity' | 'key'
  name: string
  /** The password is hidden from this person by their grant: the password checks skipped it. */
  passwordHidden?: boolean
  /** A change-password request stands on this login: when the server took it (Unix seconds). */
  requested?: number
}

/**
 * Why the space's critical sites are not shown: this device can't open them (`keyMissing`, `unreadable`), they were sealed under a key
 * that was replaced and that nobody holds any more (`replaced`: an owner or admin may reset the list), the space is a replica that
 * keeps none of it (`homeOnly`), or the server can't be reached.
 */
export type CriticalProblem = 'keyMissing' | 'unreadable' | 'replaced' | 'homeOnly' | 'unavailable'

/** A space's report: the engine's score and the findings by site, over the items the person manages. */
export interface SpaceReport {
  id: string
  name: string
  /** 0 to 100, or null when the space has no logins in the report. */
  score: number | null
  counts: Partial<Record<FindingKind, number>>
  /** Critical sites first, then the most serious finding, then how many findings, then the domain. */
  bySite: SpaceSiteReport[]
  items: Record<string, SpaceReportItem>
  /** "Change on site" and "Open site", by login id. */
  links: Record<string, SiteLinks>
  /** Every site marked critical, including those with no finding now. */
  criticalSites: string[]
  criticalProblem?: CriticalProblem
  /** The home server that keeps the space's report data, when the problem is `homeOnly` and the server named it. */
  homeServer?: string
  /** The list is `replaced` and this person may reset it ("Reset critical sites"). */
  canResetCritical?: boolean
  canMarkCritical: boolean
  /** How many items of the report have a password the person's grants hide. */
  hiddenItems: number
}

/** How marking a site critical ended; only `saved` and `unchanged` leave it as asked. */
export type CriticalSiteStatus =
  | 'saved'
  | 'unchanged'
  | 'forbidden'
  | 'keysMoved'
  | 'keysPending'
  | 'contended'
  | 'homeOnly'
  | 'keyMissing'
  | 'unreadable'
  /** A reset found a list that can still be opened, or none: nothing was written. */
  | 'notResettable'

export interface CriticalSiteResult {
  status: CriticalSiteStatus
  /** The list as it stands, when the answer knows it (`saved`, `unchanged`). */
  criticalSites?: string[]
  /** The home server that keeps the space's report data, with `homeOnly`, when the server named it. */
  homeServer?: string
}

/** The request to change a login's password that now stands. */
export interface PasswordChangeRequest {
  itemId: string
  /** The server's clock, Unix seconds. */
  requestedAt: number
}

/** A replica keeps no change-password requests: the page says where they are kept. Nothing failed. */
export interface HomeOnlyAnswer {
  homeOnly: true
  homeServer?: string
}

/** What the background calls in the core. */
export interface ReportsCoreApi {
  /** The report, with the passwords asked of Pwned Passwords first while the check is on and confirmed here. */
  securityReport(): Promise<SecurityReport>
  /**
   * How many findings ask for something (every severity but `info`), from what is known already: nothing is looked up, and a new
   * breach still counts as new to the report. For Home, which opens with every popup.
   */
  openFindings(): Promise<number>
  /** Dismisses the finding named (its `id`); read-only shared logins get a dismissal on this device only. */
  dismissFinding(findingId: string): Promise<void>
  /** Brings a dismissed finding back (the Undo of a dismissal): the synced dismissal goes from the logins that can be edited, and this device's own from the rest. */
  restoreFinding(findingId: string): Promise<void>
  /** Rewrites the login's `http://` addresses as `https://`, after the page asked the person. */
  switchToHttps(loginId: string): Promise<HttpsSwitch>
  reportSettings(): Promise<ReportSettingsView>
  /** Turning the password check on confirms it on this device; turning it off forgets every confirmation here. */
  saveReportSettings(patch: {
    leakCheck?: boolean
    listRefresh?: boolean
    oldPasswordDays?: number
  }): Promise<ReportSettingsView>
  /** This device's answer when the synced check is on and unconfirmed here: "Turn on here" or "Not on this device". */
  decideLeakCheck(confirmed: boolean): Promise<ReportSettingsView>
  /** Asks Pwned Passwords again for every password (while the check is on here) and the lists for newer ones (while on). */
  checkNow(): Promise<CheckNowResult>
  /** The estimator's score; needs no open vault. */
  passwordStrength(password: string, userInputs: string[]): Promise<PasswordStrength>
  /** The spaces whose report this person may run (none for one who manages nothing), as of the last sync. */
  spaceReportSpaces(): Promise<SpaceReportSpace[]>
  /** One space's report; `space_notManager` when the person manages none of it. */
  spaceReport(spaceId: string): Promise<SpaceReport>
  /** Marks (or unmarks) a site critical in the space's sealed report data. */
  setCriticalSite(spaceId: string, domain: string, critical: boolean): Promise<CriticalSiteResult>
  /** Replaces a list sealed under a replaced key with an empty one (an owner or admin); `notResettable` for a list that opens. */
  resetCriticalSites(spaceId: string): Promise<CriticalSiteResult>
  /** Asks the editors of a login to change its password (a manager of its collection). */
  requestPasswordChange(
    spaceId: string,
    loginId: string,
  ): Promise<PasswordChangeRequest | HomeOnlyAnswer>
}

/** What the extension's own pages (the popup, setup) may ask the background. */
export interface ReportsPageApi {
  securityReport(): Promise<SecurityReport>
  openFindings(): Promise<number>
  dismissFinding(args: { findingId: string }): Promise<void>
  restoreFinding(args: { findingId: string }): Promise<void>
  switchToHttps(args: { loginId: string }): Promise<HttpsSwitch>
  reportSettings(): Promise<ReportSettingsView>
  saveReportSettings(args: {
    settings: { leakCheck?: boolean; listRefresh?: boolean; oldPasswordDays?: number }
  }): Promise<ReportSettingsView>
  decideLeakCheck(args: { confirmed: boolean }): Promise<ReportSettingsView>
  checkNow(): Promise<CheckNowResult>
  passwordStrength(args: { password: string; userInputs?: string[] }): Promise<PasswordStrength>
  spaceReportSpaces(): Promise<SpaceReportSpace[]>
  spaceReport(args: { spaceId: string }): Promise<SpaceReport>
  setCriticalSite(args: {
    spaceId: string
    domain: string
    critical: boolean
  }): Promise<CriticalSiteResult>
  resetCriticalSites(args: { spaceId: string }): Promise<CriticalSiteResult>
  requestPasswordChange(args: {
    spaceId: string
    loginId: string
  }): Promise<PasswordChangeRequest | HomeOnlyAnswer>
}
