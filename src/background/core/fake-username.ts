// The username generator of the fake core (src/shared/username-api.ts): the settings on the fake's disk, a token that goes in and never
// comes out, and a username or an alias with no network. Like the rest of the fake, it follows the contract, not the real rules: those
// are Klavidor-core's (docs/username-generator.md), and the Dart tests hold them.
import type { GeneratedPassword } from '../../shared/api'
import {
  forwarderIds,
  forwarders,
  usernameKinds,
  type ForwarderId,
  type GeneratedUsername,
  type UsernameCoreApi,
  type UsernameSettings,
  type UsernameSettingsPatch,
} from '../../shared/username-api'
import type { FakeDisk } from './fake'

/** What the fake keeps of the settings: the view's members, with each service's token in full. */
export interface StoredUsername {
  type: UsernameSettings['type']
  capitalise: boolean
  includeNumber: boolean
  baseEmail: string
  catchAllDomain: string
  forwarder: ForwarderId | null
  forwarders: Partial<Record<ForwarderId, { token: string; baseUrl: string; domain: string }>>
}

interface Internals {
  need(): FakeDisk
  now: () => number
  addRecentPassword(password: GeneratedPassword): Promise<void>
  log?(name: string): void
}

const failure = (word: string): Error => Object.assign(new Error(word), { name: 'KemlockError' })

const words = ['acorn', 'badge', 'camel', 'dune', 'ember']

const held = (disk: FakeDisk): StoredUsername =>
  (disk.username ??= {
    type: 'word',
    capitalise: false,
    includeNumber: false,
    baseEmail: '',
    catchAllDomain: '',
    forwarder: null,
    forwarders: {},
  })

/** The settings as a page sees them: `hasToken`, never the token. */
function view(stored: StoredUsername): UsernameSettings {
  const forwardersView = {} as UsernameSettings['forwarders']
  for (const id of forwarderIds) {
    const one = stored.forwarders[id]
    forwardersView[id] = {
      hasToken: (one?.token ?? '') !== '',
      baseUrl: one?.baseUrl ?? '',
      domain: one?.domain ?? '',
    }
  }
  return {
    type: stored.type,
    capitalise: stored.capitalise,
    includeNumber: stored.includeNumber,
    baseEmail: stored.baseEmail,
    catchAllDomain: stored.catchAllDomain,
    forwarder: stored.forwarder,
    forwarders: forwardersView,
  }
}

const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789'
const random = (length: number): string =>
  Array.from({ length }, () => alphabet[Math.floor(Math.random() * alphabet.length)]).join('')

let aliases = 0

export const fakeUsernameMethods: UsernameCoreApi & ThisType<Internals> = {
  async usernameSettings(): Promise<UsernameSettings> {
    return view(held(this.need()))
  },

  async saveUsernameSettings(patch: UsernameSettingsPatch): Promise<UsernameSettings> {
    const stored = held(this.need())
    if (patch.type !== undefined) {
      if (!usernameKinds.includes(patch.type)) throw failure('invalid')
      stored.type = patch.type
    }
    if (patch.capitalise !== undefined) stored.capitalise = patch.capitalise
    if (patch.includeNumber !== undefined) stored.includeNumber = patch.includeNumber
    if (patch.baseEmail !== undefined) stored.baseEmail = patch.baseEmail.trim()
    if (patch.catchAllDomain !== undefined) stored.catchAllDomain = patch.catchAllDomain.trim()
    if (patch.forwarder !== undefined) stored.forwarder = patch.forwarder
    for (const [id, change] of Object.entries(patch.forwarders ?? {})) {
      if (!forwarderIds.includes(id as ForwarderId)) throw failure('invalid')
      const one = (stored.forwarders[id as ForwarderId] ??= { token: '', baseUrl: '', domain: '' })
      if (change.token !== undefined) one.token = change.token.trim()
      if (change.baseUrl !== undefined) one.baseUrl = change.baseUrl.trim()
      if (change.domain !== undefined) one.domain = change.domain.trim()
    }
    return view(stored)
  },

  async generateUsername(args?: { website?: string }): Promise<GeneratedUsername> {
    this.log?.('generateUsername')
    const stored = held(this.need())
    switch (stored.type) {
      case 'word': {
        let word = words[Math.floor(Math.random() * words.length)]!
        if (stored.capitalise) word = word[0]!.toUpperCase() + word.slice(1)
        if (stored.includeNumber) word += String(1000 + Math.floor(Math.random() * 9000))
        return { value: word }
      }
      case 'plus': {
        if (stored.baseEmail === '') throw failure('username_noBaseAddress')
        const match = /^([^@+\s]+)(?:\+[^@\s]*)?@([^@\s]+\.[^@\s]+)$/.exec(stored.baseEmail)
        if (match === null) throw failure('username_badBaseAddress')
        return { value: `${match[1]}+${random(8)}@${match[2]}` }
      }
      case 'catchall': {
        if (stored.catchAllDomain === '') throw failure('username_noDomain')
        if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(stored.catchAllDomain))
          throw failure('username_badDomain')
        return { value: `${random(8)}@${stored.catchAllDomain.toLowerCase()}` }
      }
      case 'forwarded': {
        const id = stored.forwarder
        const one = id === null ? undefined : stored.forwarders[id]
        if (id === null || one === undefined || one.token === '')
          throw failure('forwarder_notConfigured')
        const info = forwarders.find((forwarder) => forwarder.id === id)!
        aliases += 1
        const value = `alias${aliases}@${id}.example`
        let site: string | undefined
        try {
          site = args?.website === undefined ? undefined : new URL(args.website).hostname
        } catch {
          site = args?.website
        }
        await this.addRecentPassword({
          value,
          at: this.now(),
          kind: 'username',
          via: info.name,
          ...(site === undefined ? {} : { site }),
        })
        return { value, via: info.name }
      }
    }
  },
}
