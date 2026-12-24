// Which items a site offers: the core's matching, and the picks the person asked to keep for a host.
import type { CoreApi, SiteMatch } from '../shared/api'
import { picksOn } from './picks'

/** The host of a web address, or null for anything else. */
export function hostOf(address: string): string | null {
  try {
    const url = new URL(address)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.hostname : null
  } catch {
    return null
  }
}

/**
 * The website a page's address is saved as: its host, and for a name of one label or an IPv6
 * address the page's origin, since such a host is read as one only with its scheme or port. Null
 * for what is no web page.
 */
export function websiteOf(address: string): string | null {
  const host = hostOf(address)
  if (host === null) return null
  const name = host.replace(/\.$/, '')
  const own = name.startsWith('[') || (name !== 'localhost' && !name.includes('.'))
  return own ? new URL(address).origin : host
}

/**
 * Whether two hosts are the same or one is a parent of the other (`login.example.com` and `example.com`, a site and its `www`).
 * Siblings are not: on a host whose users' subdomains are not on the Public Suffix List, two of them are two people's.
 */
export function sameOrParentHost(a: string, b: string): boolean {
  const [x, y] = [a.toLowerCase(), b.toLowerCase()]
  if (x === y) return true
  const [child, parent] = x.length > y.length ? [x, y] : [y, x]
  return parent.includes('.') && child.endsWith(`.${parent}`)
}

/** What the core matches the address with, and the items picked on this host before ("Always suggest here"). */
export async function siteMatch(core: CoreApi, address: string | null): Promise<SiteMatch> {
  const host = address === null ? null : hostOf(address)
  if (address === null || host === null) return { site: '', logins: [], codes: [] }
  const match = await core.match(address)
  const picked = await picksOn(core, host)
  if (picked.length === 0) return match
  const [logins, codes] = await Promise.all([core.logins(), core.codes()])
  const loginIds = new Set(logins.map((login) => login.id))
  const codeIds = new Set(codes.map((code) => code.id))
  const merged: SiteMatch = {
    site: match.site,
    logins: [...new Set([...match.logins, ...picked.filter((id) => loginIds.has(id))])],
    codes: [...new Set([...match.codes, ...picked.filter((id) => codeIds.has(id))])],
    ...(match.passkeys === undefined ? {} : { passkeys: match.passkeys }),
  }
  if (merged.logins.length + merged.codes.length === 0 && match.lookAlikeOf !== undefined)
    merged.lookAlikeOf = match.lookAlikeOf
  return merged
}
