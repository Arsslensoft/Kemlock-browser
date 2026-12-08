// The username generator and the email-alias forwarders (Kemlock-core docs/username-generator.md). `UsernameCoreApi` is what the
// background calls in the Dart core (core/lib/src/username_tools.dart answers each by name); `UsernamePageApi` is what the popup
// and the in-page menu may ask the background, which checks the sender first.
//
// A service's token goes in through `saveUsernameSettings` and never comes out: a settings view says `hasToken` only.

/** The kinds of username: a random word, a plus address, a catch-all address, an alias a service makes. */
export type UsernameKind = 'word' | 'plus' | 'catchall' | 'forwarded'

export const usernameKinds: readonly UsernameKind[] = ['word', 'plus', 'catchall', 'forwarded']

/** The services that make an alias, by the id the settings carry. */
export type ForwarderId =
  | 'simplelogin'
  | 'addy'
  | 'relay'
  | 'duckduckgo'
  | 'fastmail'
  | 'forwardemail'

/** What the popup needs to know of a service: its name (a brand, the same in every language) and what its settings ask for. */
export interface ForwarderInfo {
  id: ForwarderId
  name: string
  /** Can be self-hosted, so a base URL counts. */
  baseUrl: boolean
  /** Asks for the domain the alias is on. */
  domain: boolean
  /** The domain used while none is set. */
  defaultDomain?: string
  /** The origins the extension reaches for it, for the permission its requests need. */
  origins: readonly string[]
}

/** The six services, with the origins their official APIs are at (they are in the manifests' optional host permissions). */
export const forwarders: readonly ForwarderInfo[] = [
  {
    id: 'simplelogin',
    name: 'SimpleLogin',
    baseUrl: true,
    domain: false,
    origins: ['https://app.simplelogin.io/*'],
  },
  {
    id: 'addy',
    name: 'addy.io',
    baseUrl: true,
    domain: true,
    defaultDomain: 'anonaddy.me',
    origins: ['https://app.addy.io/*'],
  },
  {
    id: 'relay',
    name: 'Firefox Relay',
    baseUrl: false,
    domain: false,
    origins: ['https://relay.firefox.com/*'],
  },
  {
    id: 'duckduckgo',
    name: 'DuckDuckGo Email Protection',
    baseUrl: false,
    domain: false,
    origins: ['https://quack.duckduckgo.com/*'],
  },
  {
    id: 'fastmail',
    name: 'Fastmail',
    baseUrl: false,
    domain: false,
    origins: ['https://api.fastmail.com/*'],
  },
  {
    id: 'forwardemail',
    name: 'Forward Email',
    baseUrl: true,
    domain: true,
    origins: ['https://api.forwardemail.net/*'],
  },
]

/** The pattern a request to `address` needs the browser's permission for, or null when it isn't a plain https address. */
export function originPatternOf(address: string): string | null {
  try {
    const url = new URL(address.includes('://') ? address : `https://${address}`)
    return url.protocol === 'https:' ? `${url.origin}/*` : null
  } catch {
    return null
  }
}

/**
 * The origins a service's requests go to: its official ones, or the server the person named for it. These are the only places an
 * alias request is ever sent.
 */
export function originsOf(info: ForwarderInfo, baseUrl: string): string[] {
  if (info.baseUrl && baseUrl.trim() !== '') {
    const own = originPatternOf(baseUrl.trim())
    return own === null ? [] : [own]
  }
  return [...info.origins]
}

export const forwarderIds: readonly ForwarderId[] = forwarders.map((forwarder) => forwarder.id)

/** One service's settings as a page sees them: never the token. */
export interface ForwarderView {
  hasToken: boolean
  baseUrl: string
  domain: string
}

export interface UsernameSettings {
  type: UsernameKind
  /** Word: a capital first letter. */
  capitalise: boolean
  /** Word: four digits after it. */
  includeNumber: boolean
  /** Plus address: the person's own address. */
  baseEmail: string
  /** Catch-all: the domain. */
  catchAllDomain: string
  /** The service used when `type` is `forwarded`. */
  forwarder: ForwarderId | null
  forwarders: Record<ForwarderId, ForwarderView>
}

/** A change to the settings: every member is optional and a missing one stays. */
export interface UsernameSettingsPatch {
  type?: UsernameKind
  capitalise?: boolean
  includeNumber?: boolean
  baseEmail?: string
  catchAllDomain?: string
  forwarder?: ForwarderId | null
  /** Per service: `token` is kept when missing, and removed when empty. */
  forwarders?: Partial<Record<ForwarderId, { token?: string; baseUrl?: string; domain?: string }>>
}

/** A username that was made, and the service that made it when it is an alias. */
export interface GeneratedUsername {
  value: string
  via?: string
}

/**
 * The codes a failure of the generator carries (`KemlockError.message`): `username_<problem>` for an address or domain that is
 * missing or wrong, `forwarder_<problem>` for a service that could not make the alias.
 */
export const usernameProblems = [
  'username_noBaseAddress',
  'username_badBaseAddress',
  'username_noDomain',
  'username_badDomain',
  'username_noWords',
  'forwarder_notConfigured',
  'forwarder_insecureUrl',
  'forwarder_invalidToken',
  'forwarder_forbidden',
  'forwarder_rateLimited',
  'forwarder_rejected',
  'forwarder_serverError',
  'forwarder_network',
  'forwarder_timeout',
  'forwarder_badResponse',
] as const

/** The name of the message that words a failure's code (locales/parts/username.<lang>.json). */
export const usernameErrorKey = (code: string): string => `username_error_${code}`

/** What the background calls in the core. */
export interface UsernameCoreApi {
  usernameSettings(): Promise<UsernameSettings>
  saveUsernameSettings(patch: UsernameSettingsPatch): Promise<UsernameSettings>
  /** A username by the stored settings. `website` is the address or host an alias is for. An alias is kept in the history at once. */
  generateUsername(args?: { website?: string }): Promise<GeneratedUsername>
}

/** What the extension's own pages may ask the background. */
export interface UsernamePageApi {
  /** The popup, setup and the menu may read the settings (never a token). */
  usernameSettings(args?: { token?: string }): Promise<UsernameSettings>
  /** The popup only. */
  saveUsernameSettings(args: { patch: UsernameSettingsPatch }): Promise<UsernameSettings>
  /**
   * The popup passes the `website` it names; the menu names its frame and field, and the background takes the website from that
   * frame, so a menu can't ask for an alias for a site it isn't on.
   */
  generateUsername(args?: {
    website?: string
    token?: string
    tabId?: number
    frameId?: number
    fieldId?: string
  }): Promise<GeneratedUsername>
  /**
   * The popup only: keeps a value its own generator gave, once it is copied or used, under Recently generated (what the in-page menu
   * fills is kept by the fill itself).
   */
  rememberGenerated(args: {
    value: string
    /** Not `kind`: that is the request's own. */
    what: 'password' | 'username'
    site?: string
    via?: string
  }): Promise<void>
}
