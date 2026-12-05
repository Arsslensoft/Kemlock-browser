// Pure helpers for the lists: grouping a code's digits, searching, health tags and counts.
import type { CodeView, LoginView } from '../shared/api'

/** "123456" as "123 456", "12345678" as "1234 5678"; a Steam code as it is. */
export function groupCode(code: string): string {
  if (/^\d+$/.test(code)) {
    if (code.length === 6) return `${code.slice(0, 3)} ${code.slice(3)}`
    if (code.length === 8) return `${code.slice(0, 4)} ${code.slice(4)}`
  }
  return code
}

/** The host of a website the vault holds, which may be written with or without a scheme. */
export function hostOf(website: string): string {
  try {
    return new URL(website.includes('://') ? website : `https://${website}`).hostname || website
  } catch {
    return website
  }
}

const contains = (haystack: (string | undefined)[], needle: string): boolean =>
  haystack.some((text) => text !== undefined && text.toLowerCase().includes(needle))

/** Search by name, issuer, account or website, whatever the case. An empty query matches. */
export function codeMatches(code: CodeView, query: string): boolean {
  const needle = query.trim().toLowerCase()
  return needle === '' || contains([code.name, code.issuer, code.account, ...code.websites], needle)
}

/** Search by name, username or website, whatever the case. An empty query matches. */
export function loginMatches(login: LoginView, query: string): boolean {
  const needle = query.trim().toLowerCase()
  return needle === '' || contains([login.name, login.username, ...login.websites], needle)
}

/** The vault's tags over codes, logins and the other kinds of item, sorted, for the filter. */
export function allTags(
  codes: { tags: string[] }[],
  logins: { tags: string[] }[],
  ...others: { tags: string[] }[][]
): string[] {
  const tags = new Set<string>()
  for (const item of [...codes, ...logins, ...others.flat()])
    for (const tag of item.tags) tags.add(tag)
  return [...tags].sort((a, b) => a.localeCompare(b))
}

/** What a login's row can say about it, worst first (the order of the report's severities and kinds). */
export type HealthTag =
  'breached' | 'compromised' | 'reused' | 'weak' | 'unsecured' | 'withoutItsCode'

/**
 * The tags a login shows, from the findings the core made of it: a finding the person dismissed is not there, and the password
 * check's only comes while it is on and confirmed on this device, so no switch is read here.
 */
export function healthTags(login: LoginView): HealthTag[] {
  const { health } = login
  const tags: HealthTag[] = []
  if (health.breached === true) tags.push('breached')
  if (health.compromised === true) tags.push('compromised')
  if (health.reused) tags.push('reused')
  if (health.weak) tags.push('weak')
  if (health.unsecured === true) tags.push('unsecured')
  if (health.withoutItsCode) tags.push('withoutItsCode')
  return tags
}

export type HealthCounts = Record<HealthTag, number>

export function healthCounts(logins: LoginView[]): HealthCounts {
  const counts: HealthCounts = {
    breached: 0,
    compromised: 0,
    reused: 0,
    weak: 0,
    unsecured: 0,
    withoutItsCode: 0,
  }
  for (const login of logins) for (const tag of healthTags(login)) counts[tag] += 1
  return counts
}

/**
 * The address of a page of the 2FA directory's data that explains two-step sign-in, when it is one to open: an `https://` address
 * with no user name or password. The data comes from outside, so nothing else (`javascript:`, `http:`, a relative address) is ever
 * made a link.
 */
export function safeDocsUrl(address: string | null | undefined): string | undefined {
  if (address === null || address === undefined) return undefined
  try {
    const url = new URL(address)
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') return undefined
    return url.href
  } catch {
    return undefined
  }
}
