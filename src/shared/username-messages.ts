// The requests of the username generator that the extension's pages may send, as specs for the parser in ./messages (each is parsed into
// a fresh object of known fields, with its sizes bounded, so nothing a sender adds reaches the background's handlers).
import type { SpecHelpers } from './keys-messages'
import { forwarderIds, usernameKinds, type UsernamePageApi } from './username-api'

type Parse = (value: unknown) => unknown
interface Field {
  parse: Parse
  optional: boolean
}

/** The parsers of messages.ts that are about a menu frame: its one-time secret, and the ids of a tab, frame and field. */
export interface MenuParsers {
  menuToken: Parse
  browserId: Parse
  fieldId: Parse
}

/** The longest an address, a domain, a base URL and a token may be: what the core accepts. */
export const usernameLimits = { address: 320, domain: 253, url: 2048, token: 4096 } as const

export function usernamePageSpecs(
  h: SpecHelpers,
  menu: MenuParsers,
): { [K in keyof UsernamePageApi]: Record<string, Field> } {
  const { text, bool, oneOf, nullable, obj, opt, req } = h
  const service = obj({
    token: opt(text(usernameLimits.token)),
    baseUrl: opt(text(usernameLimits.url)),
    domain: opt(text(usernameLimits.domain)),
  })
  const patch = obj({
    type: opt(oneOf(...usernameKinds)),
    capitalise: opt(bool),
    includeNumber: opt(bool),
    baseEmail: opt(text(usernameLimits.address)),
    catchAllDomain: opt(text(usernameLimits.domain)),
    forwarder: opt(nullable(oneOf(...forwarderIds))),
    forwarders: opt(obj(Object.fromEntries(forwarderIds.map((id) => [id, opt(service)])))),
  })
  return {
    usernameSettings: { token: opt(menu.menuToken) },
    saveUsernameSettings: { patch: req(patch) },
    generateUsername: {
      website: opt(text(usernameLimits.url)),
      token: opt(menu.menuToken),
      tabId: opt(menu.browserId),
      frameId: opt(menu.browserId),
      fieldId: opt(menu.fieldId),
    },
    rememberGenerated: {
      value: req(text(4096, 1)),
      what: req(oneOf('password', 'username')),
      site: opt(text(253, 1)),
      via: opt(text(100, 1)),
    },
  }
}
