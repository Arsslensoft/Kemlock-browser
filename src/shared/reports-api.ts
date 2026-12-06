// The security reports (docs/security-reports.md in Kemlock-core; plan phase 1): what the core's report engine finds in the open
// vault's logins, the report settings that sync with the vault, and what the pages and the background ask of it. `ReportsCoreApi` is
// what the background calls in the Dart core (core/lib/src/reports_service.dart answers each by name, with the arguments in order);
// `ReportsPageApi` is what the extension's own pages may ask the background (each request is `{ kind, ...args }`).

/** What a finding is about, in the order the contract lists them (the order the hub shows them in). */
export type FindingKind =
  'exposed' | 'compromisedSite' | 'reused' | 'weak' | 'unsecured' | 'noTwoStep'

export const findingKinds: readonly FindingKind[] = [
  'exposed',
  'compromisedSite',
  'reused',
  'weak',
  'unsecured',
  'noTwoStep',
]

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
}

/** One finding of the engine, about one login or a group of them. */
export interface ReportFinding {
  /** Stable: the kind, the ids and the context, which a dismissal names. */
  id: string
  kind: FindingKind
  severity: FindingSeverity
  /** The logins it is about, sorted. */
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
  /** How old a password may be before the old-password report names it; 0 turns it off (the report comes with a later phase). */
  oldPasswordDays: number
  leakDevice: LeakDevice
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

/** What the background calls in the core. */
export interface ReportsCoreApi {
  /** The report, with the passwords asked of Pwned Passwords first while the check is on and confirmed here. */
  securityReport(): Promise<SecurityReport>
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
  }): Promise<ReportSettingsView>
  /** This device's answer when the synced check is on and unconfirmed here: "Turn on here" or "Not on this device". */
  decideLeakCheck(confirmed: boolean): Promise<ReportSettingsView>
  /** Asks Pwned Passwords again for every password (while the check is on here) and the lists for newer ones (while on). */
  checkNow(): Promise<CheckNowResult>
  /** The estimator's score; needs no open vault. */
  passwordStrength(password: string, userInputs: string[]): Promise<PasswordStrength>
}

/** What the extension's own pages (the popup, setup) may ask the background. */
export interface ReportsPageApi {
  securityReport(): Promise<SecurityReport>
  dismissFinding(args: { findingId: string }): Promise<void>
  restoreFinding(args: { findingId: string }): Promise<void>
  switchToHttps(args: { loginId: string }): Promise<HttpsSwitch>
  reportSettings(): Promise<ReportSettingsView>
  saveReportSettings(args: {
    settings: { leakCheck?: boolean; listRefresh?: boolean }
  }): Promise<ReportSettingsView>
  decideLeakCheck(args: { confirmed: boolean }): Promise<ReportSettingsView>
  checkNow(): Promise<CheckNowResult>
  passwordStrength(args: { password: string; userInputs?: string[] }): Promise<PasswordStrength>
}
