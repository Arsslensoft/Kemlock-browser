// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from './send'
import type { LoginView } from '../shared/api'
import { ToastProvider } from '../shared/ui/components'
import {
  forwarderIds,
  forwarders,
  originPatternOf,
  originsOf,
  type ForwarderId,
  type UsernameSettings,
} from '../shared/username-api'
import { App } from './app'
import {
  background,
  button,
  change,
  choose,
  click,
  input,
  installChrome,
  login,
  message,
  mount,
  selectOf,
  switchOf,
  text,
  toggle,
  unlockedHandlers,
  unmountAll,
  type FakeChrome,
} from './testing'
import { patchOf } from './username'

vi.mock('./send', async (importActual) => {
  const actual = await importActual<typeof Send>()
  const { background } = await import('./testing')
  return {
    ...actual,
    ask: (...args: [string, Record<string, unknown>?]) => background.ask(...args),
  }
})

const openPopup = () => mount(h(ToastProvider, null, h(App, null)))
const say = (name: string, subs: string[] = []) => message('en', name, subs)

const viewOf = (over: Partial<UsernameSettings> = {}): UsernameSettings => ({
  type: 'word',
  capitalise: false,
  includeNumber: false,
  baseEmail: '',
  catchAllDomain: '',
  forwarder: null,
  forwarders: Object.fromEntries(
    forwarderIds.map((id) => [id, { hasToken: false, baseUrl: '', domain: '' }]),
  ) as UsernameSettings['forwarders'],
  ...over,
})

const docs = login({
  id: 'l3',
  name: 'Docs',
  username: 'sam',
  websites: ['https://docs.example.org'],
})

let fake: FakeChrome
/** The settings the fake background holds: a save applies the patch's top-level members and answers with the result. */
let held: UsernameSettings

function reset(
  over: Partial<UsernameSettings> = {},
  extra: Parameters<typeof background.set>[0] = {},
) {
  held = viewOf(over)
  background.reset({
    ...unlockedHandlers({ logins: [docs as LoginView] }),
    generate: (() => 'Xy7!made-password') as never,
    usernameSettings: (() => held) as never,
    saveUsernameSettings: ((args: { patch: Record<string, unknown> }) => {
      const { forwarders: changes, ...rest } = args.patch
      held = { ...held, ...(rest as Partial<UsernameSettings>) }
      for (const [id, one] of Object.entries(
        (changes ?? {}) as Record<string, { token?: string; baseUrl?: string; domain?: string }>,
      )) {
        const now = held.forwarders[id as ForwarderId]
        held.forwarders = {
          ...held.forwarders,
          [id]: {
            hasToken: one.token === undefined ? now.hasToken : one.token !== '',
            baseUrl: one.baseUrl ?? now.baseUrl,
            domain: one.domain ?? now.domain,
          },
        }
      }
      return held
    }) as never,
    generateUsername: (() => ({ value: 'jolly-otter' })) as never,
    rememberGenerated: (() => undefined) as never,
    recentPasswords: (() => []) as never,
    ...extra,
  })
}

beforeEach(() => {
  fake = installChrome()
  reset()
})
afterEach(() => unmountAll())

async function openUsername() {
  const root = await openPopup()
  await click(button(root, 'Generator'))
  await click(button(root, say('username_tabUsername')))
  return root
}

describe('the generator’s tabs', () => {
  it('open on the password, and keep it as it was', async () => {
    const root = await openPopup()
    await click(button(root, 'Generator'))
    expect(root.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe(
      say('username_tabPassword'),
    )
    expect(input(root, 'Length')?.value).toBe('20')
    expect(background.of('usernameSettings')).toHaveLength(0)
    expect(background.of('generateUsername')).toHaveLength(0)
  })

  it('switch to the username generator, which makes a word at once', async () => {
    const root = await openUsername()
    expect(root.querySelector('output')?.textContent).toBe('jolly-otter')
    expect(background.of('generateUsername')[0]?.args).toEqual({})
    // The popup’s own generator keeps nothing until the value is used
    expect(background.of('rememberGenerated')).toHaveLength(0)
  })
})

describe('a word, a plus address and a catch-all address', () => {
  it('copies the word, and keeps it under Recently generated once', async () => {
    const root = await openUsername()
    await click(button(root, 'Copy'))
    expect(background.of('copy')[0]?.args).toEqual({
      what: 'generatedUsername',
      id: 'username',
      value: 'jolly-otter',
    })
    expect(background.of('rememberGenerated')[0]?.args).toEqual({
      value: 'jolly-otter',
      what: 'username',
    })
    await click(button(root, 'Copy'))
    expect(background.of('rememberGenerated')).toHaveLength(1)
    expect(text(root)).toContain(say('username_copied'))
  })

  it('saves the switches at once', async () => {
    const root = await openUsername()
    await toggle(switchOf(root, say('username_capitalise')), true)
    expect(background.of('saveUsernameSettings')[0]?.args).toEqual({ patch: { capitalise: true } })
    await toggle(switchOf(root, say('username_addNumber')), true)
    expect(background.of('saveUsernameSettings')[1]?.args).toEqual({
      patch: { includeNumber: true },
    })
    // A new word follows each change
    expect(background.of('generateUsername').length).toBeGreaterThanOrEqual(3)
  })

  it('asks for the address of a plus address, and makes none until it is saved', async () => {
    reset(
      { type: 'plus' },
      { generateUsername: (() => ({ value: 'sam+k3j9x2ab@example.com' })) as never },
    )
    const root = await openUsername()
    expect(background.of('generateUsername')).toHaveLength(0)
    expect(root.querySelector('output')?.textContent).toBe(say('username_nothingYet'))
    await change(input(root, say('username_baseEmail')), ' sam@example.com ')
    await click(button(root, say('username_generate')))
    expect(background.of('saveUsernameSettings')[0]?.args).toEqual({
      patch: { baseEmail: 'sam@example.com' },
    })
    expect(root.querySelector('output')?.textContent).toBe('sam+k3j9x2ab@example.com')
  })

  it('changes the kind', async () => {
    const root = await openUsername()
    await click(root.querySelector('input[type="radio"][value="catchall"]'))
    expect(background.of('saveUsernameSettings')[0]?.args).toEqual({ patch: { type: 'catchall' } })
    expect(input(root, say('username_catchAllDomain'))).not.toBeNull()
  })

  it('says why in words when the core refuses', async () => {
    reset(
      { type: 'catchall', catchAllDomain: 'nope' },
      {
        generateUsername: (() => {
          throw new Error('username_badDomain')
        }) as never,
      },
    )
    const root = await openUsername()
    expect(text(root)).toContain(say('username_error_username_badDomain'))
  })
})

describe('an alias', () => {
  const alias = {
    type: 'forwarded' as const,
    forwarder: 'simplelogin' as const,
  }

  it('is made only from the button, after the service’s address is allowed and the settings are saved', async () => {
    reset(alias, {
      generateUsername: (() => ({
        value: 'quiet.otter@simplelogin.com',
        via: 'SimpleLogin',
      })) as never,
    })
    const root = await openUsername()
    expect(background.of('generateUsername')).toHaveLength(0)
    expect(text(root)).toContain(say('username_noteAlias'))

    await change(input(root, say('username_token')), '  sl-secret  ')
    await change(input(root, say('username_website')), 'https://docs.example.org/login')
    await click(button(root, say('username_createAlias')))

    expect(fake.permissionRequests).toEqual([{ origins: ['https://app.simplelogin.io/*'] }])
    expect(background.of('saveUsernameSettings')[0]?.args).toEqual({
      patch: { forwarders: { simplelogin: { token: 'sl-secret' } } },
    })
    expect(background.of('generateUsername')[0]?.args).toEqual({
      website: 'https://docs.example.org/login',
    })
    expect(root.querySelector('output')?.textContent).toBe('quiet.otter@simplelogin.com')
    expect(text(root)).toContain(say('username_via', ['SimpleLogin']))
    // The token is gone from the field and the page, and the view says only that one is saved
    expect(input(root, say('username_token'))?.value).toBe('')
    expect(text(root)).toContain(say('username_tokenSaved'))
    expect(root.innerHTML).not.toContain('sl-secret')

    // The core kept the alias when the service made it, so copying keeps nothing more
    await click(button(root, 'Copy'))
    expect(background.of('rememberGenerated')).toHaveLength(0)
  })

  it('is not asked for when the browser’s permission is refused', async () => {
    fake.grant = false
    reset(alias)
    const root = await openUsername()
    await change(input(root, say('username_token')), 'sl-secret')
    await click(button(root, say('username_createAlias')))
    expect(text(root)).toContain(say('username_accessRefused', ['SimpleLogin']))
    expect(background.of('generateUsername')).toHaveLength(0)
  })

  it('goes to the server a person hosts, and asks the browser for that one', async () => {
    reset(alias)
    const root = await openUsername()
    await change(input(root, say('username_token')), 'sl-secret')
    await change(input(root, say('username_baseUrl')), 'https://sl.example.net/api')
    await click(button(root, say('username_createAlias')))
    expect(fake.permissionRequests).toEqual([{ origins: ['https://sl.example.net/*'] }])
    expect(background.of('saveUsernameSettings')[0]?.args).toEqual({
      patch: {
        forwarders: { simplelogin: { token: 'sl-secret', baseUrl: 'https://sl.example.net/api' } },
      },
    })
  })

  it('shows the service’s own fields, and the word for a failure', async () => {
    reset(
      { type: 'forwarded', forwarder: 'addy' },
      {
        generateUsername: (() => {
          throw new Error('forwarder_invalidToken')
        }) as never,
      },
    )
    const root = await openUsername()
    expect(input(root, say('username_domain'))?.placeholder).toBe('anonaddy.me')
    expect(input(root, say('username_baseUrl'))).not.toBeNull()
    await change(input(root, say('username_token')), 'bad')
    await click(button(root, say('username_createAlias')))
    expect(text(root)).toContain(say('username_error_forwarder_invalidToken'))
    await choose(selectOf(root, say('username_service')), 'relay')
    expect(background.of('saveUsernameSettings').at(-1)?.args).toEqual({
      patch: { forwarder: 'relay' },
    })
    // Firefox Relay has one address and no domain to choose
    expect(input(root, say('username_baseUrl'))).toBeNull()
    expect(input(root, say('username_domain'))).toBeNull()
  })

  it('removes a saved token on request', async () => {
    reset({
      ...alias,
      forwarders: {
        ...viewOf().forwarders,
        simplelogin: { hasToken: true, baseUrl: '', domain: '' },
      },
    })
    const root = await openUsername()
    await click(button(root, say('username_tokenRemove')))
    expect(background.of('saveUsernameSettings')[0]?.args).toEqual({
      patch: { forwarders: { simplelogin: { token: '' } } },
    })
    expect(button(root, say('username_tokenRemove'))).toBeNull()
  })

  it('saves the settings without making an alias', async () => {
    reset(alias)
    const root = await openUsername()
    await change(input(root, say('username_token')), 'sl-secret')
    await click(button(root, say('username_save')))
    expect(background.of('saveUsernameSettings')).toHaveLength(1)
    expect(background.of('generateUsername')).toHaveLength(0)
    expect(text(root)).toContain(say('username_saved'))
  })
})

describe('Recently generated usernames', () => {
  const at = Date.parse('2026-11-20T09:30:00Z')

  it('are shown, copied, and not offered as a login', async () => {
    reset(
      {},
      {
        recentPasswords: (() => [
          { value: 'pw-recent-1', at: at - 1000, site: 'https://id.example.com' },
          {
            value: 'quiet@simplelogin.com',
            at,
            kind: 'username',
            via: 'SimpleLogin',
            site: 'https://docs.example.org',
          },
        ]) as never,
      },
    )
    const root = await openPopup()
    await click(button(root, 'Generator'))
    await click(button(root, 'Recently generated'))
    // A username isn’t a secret, and is shown; a password still is hidden
    expect(text(root)).toContain('quiet@simplelogin.com')
    expect(text(root)).not.toContain('pw-recent-1')
    expect(text(root)).toContain(say('username_via', ['SimpleLogin']))
    expect(button(root, say('popup_saveAsLoginOf', ['docs.example.org']))).toBeNull()
    expect(button(root, say('popup_saveAsLoginOf', ['id.example.com']))).not.toBeNull()

    await click(button(root, say('username_copyOf', ['docs.example.org'])))
    expect(background.of('copy')[0]?.args).toEqual({
      what: 'generatedUsername',
      id: String(at),
      value: 'quiet@simplelogin.com',
    })
  })
})

describe('a login’s username field', () => {
  it('has a button that fills it with a generated username', async () => {
    const root = await openPopup()
    await click(button(root, 'Logins 1'))
    await click(button(root, 'Open Docs'))
    await click(button(root, 'Edit'))
    await click(button(root, say('username_generateFor')))
    expect(input(root, 'Username or email')?.value).toBe('jolly-otter')
    expect(background.of('generateUsername')[0]?.args).toEqual({ website: 'docs.example.org' })
    expect(fake.permissionRequests).toEqual([])
  })

  it('asks the browser for a service’s address first, and says when it is refused', async () => {
    reset({ type: 'forwarded', forwarder: 'relay' })
    fake.grant = false
    const root = await openPopup()
    await click(button(root, 'Logins 1'))
    await click(button(root, 'Open Docs'))
    await click(button(root, 'Edit'))
    // An alias is made by a service: the button says so, and nothing is asked of the browser or the service before the person agrees
    expect(button(root, say('username_generateFor'))).toBeNull()
    await click(button(root, say('username_createAlias')))
    expect(text(root)).toContain(say('username_aliasConfirmTitle'))
    expect(fake.permissionRequests).toEqual([])
    await click(button(root, say('username_aliasConfirmYes')))
    expect(fake.permissionRequests).toEqual([{ origins: ['https://relay.firefox.com/*'] }])
    expect(text(root)).toContain(say('username_accessRefused', ['Firefox Relay']))
    expect(input(root, 'Username or email')?.value).toBe('sam')
    expect(background.of('generateUsername')).toHaveLength(0)
  })

  it('makes no alias when the person says no to the question', async () => {
    reset({ type: 'forwarded', forwarder: 'relay' })
    const root = await openPopup()
    await click(button(root, 'Logins 1'))
    await click(button(root, 'Open Docs'))
    await click(button(root, 'Edit'))
    await click(button(root, say('username_createAlias')))
    await click(button(root, say('popup_cancel')))
    expect(text(root)).not.toContain(say('username_aliasConfirmTitle'))
    expect(fake.permissionRequests).toEqual([])
    expect(background.of('generateUsername')).toHaveLength(0)
  })
})

describe('the services’ addresses', () => {
  it('are https origins, the official ones or the server a person hosts', () => {
    expect(originPatternOf('https://sl.example.net/api/v2')).toBe('https://sl.example.net/*')
    expect(originPatternOf('sl.example.net:8443')).toBe('https://sl.example.net:8443/*')
    expect(originPatternOf('http://sl.example.net')).toBeNull()
    expect(originPatternOf('not a url')).toBeNull()
    const simplelogin = forwarders.find((info) => info.id === 'simplelogin')!
    expect(originsOf(simplelogin, '')).toEqual(['https://app.simplelogin.io/*'])
    expect(originsOf(simplelogin, 'https://sl.example.net')).toEqual(['https://sl.example.net/*'])
    expect(originsOf(simplelogin, 'http://sl.example.net')).toEqual([])
    // Firefox Relay can’t be self-hosted: a base URL doesn’t move it
    const relay = forwarders.find((info) => info.id === 'relay')!
    expect(originsOf(relay, 'https://elsewhere.example')).toEqual(['https://relay.firefox.com/*'])
  })

  it('are the ones the manifest allows, and no others', () => {
    const manifest = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../manifests/base.json', import.meta.url)), 'utf8'),
    ) as { optional_host_permissions: string[] }
    const official = forwarders.flatMap((info) => info.origins).sort()
    expect(
      manifest.optional_host_permissions.filter((origin) => origin !== '<all_urls>').sort(),
    ).toEqual(official)
    for (const origin of official) expect(origin).toMatch(/^https:\/\/[a-z.]+\/\*$/)
  })

  it('make a patch of what was typed: a token only when there is one', () => {
    const settings = viewOf({ forwarder: 'addy' })
    expect(patchOf(settings, { website: 'x' })).toEqual({})
    expect(patchOf(settings, { website: '', token: '  ', domain: ' me.example ' })).toEqual({
      forwarders: { addy: { domain: 'me.example' } },
    })
    expect(patchOf(settings, { website: '', token: ' t ', baseEmail: ' a@b.c ' })).toEqual({
      baseEmail: 'a@b.c',
      forwarders: { addy: { token: 't' } },
    })
  })
})
