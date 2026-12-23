// @vitest-environment jsdom
// The popup's side of the autofill gaps: Settings (excluded sites, shortcuts, fill on page load), the question before a fill into a frame or
// an http page, the cards and identities of "On this site", and the code an image's menu read.
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from './send'
import type { ExcludedSites } from '../shared/fill-api'
import type { Settings } from '../shared/api'
import { ToastProvider } from '../shared/ui/components'
import { App } from './app'
import {
  background,
  button,
  card,
  change,
  choose,
  click,
  identity,
  input,
  installChrome,
  login,
  message,
  mount,
  selectOf,
  settings,
  submit,
  switchOf,
  text,
  toggle,
  unlockedHandlers,
  unmountAll,
  type FakeChrome,
  type World,
} from './testing'

vi.mock('./send', async (importActual) => {
  const actual = await importActual<typeof Send>()
  const { background } = await import('./testing')
  return {
    ...actual,
    ask: (...args: [string, Record<string, unknown>?]) => background.ask(...args),
  }
})

const openPopup = () => mount(h(ToastProvider, null, h(App, null)))
const en = (name: string, subs: string[] = []) => message('en', name, subs)

let fake: FakeChrome
beforeEach(() => {
  fake = installChrome()
})
afterEach(() => {
  unmountAll()
  vi.restoreAllMocks()
})

async function openSettings() {
  const root = await openPopup()
  await click(button(root, en('popup_settings')))
  return root
}

describe('Settings › Excluded sites', () => {
  let held: ExcludedSites
  let current: Settings
  const setUp = (excluded: ExcludedSites) => {
    held = excluded
    current = settings()
    background.reset({
      ...unlockedHandlers(),
      settings: (() => current) as never,
      saveSettings: ((args: { settings: Partial<Settings> }) => {
        current = { ...current, ...args.settings }
        return current
      }) as never,
      excludedSites: (() => held) as never,
      excludeSite: ((args: { host: string; what: 'save' | 'button' | 'passkeys' }) => {
        if (args.host.includes(' ')) throw new Error('badRequest')
        const host = args.host.replace(/^https?:\/\//, '').replace(/^www\./, '')
        const known = held.sites.find((site) => site.host === host)
        held = {
          ...held,
          sites: known
            ? held.sites.map((site) =>
                site === known ? { ...site, kinds: [...site.kinds, args.what] } : site,
              )
            : [...held.sites, { host, kinds: [args.what] }],
        }
        return held
      }) as never,
      includeSite: ((args: { host: string; what: 'save' | 'button' | 'passkeys' }) => {
        held = {
          ...held,
          sites: held.sites
            .map((site) =>
              site.host === args.host
                ? { ...site, kinds: site.kinds.filter((kind) => kind !== args.what) }
                : site,
            )
            .filter((site) => site.kinds.length > 0),
        }
        return held
      }) as never,
      clearOlderExclusions: (() => {
        held = { ...held, older: 0 }
        return held
      }) as never,
    })
  }

  it('says no site is excluded', async () => {
    setUp({ sites: [], older: 0 })
    const root = await openSettings()
    expect(text(root)).toContain(en('fill_excluded_title'))
    expect(text(root)).toContain(en('fill_excluded_none'))
  })

  it('lists each site with what is left out there, and takes one kind back', async () => {
    setUp({ sites: [{ host: 'example.com', kinds: ['save', 'passkeys'] }], older: 0 })
    const root = await openSettings()
    // The list of sites: the form below it offers every kind, so only the list is read
    const listed = () =>
      [...root.querySelectorAll('.excluded-site')].map((site) => site.textContent ?? '').join(' ')
    expect(listed()).toContain('example.com')
    expect(listed()).toContain(en('fill_kind_save'))
    expect(listed()).toContain(en('fill_kind_passkeys'))
    await click(button(root, en('fill_excluded_remove', [en('fill_kind_save'), 'example.com'])))
    expect(background.of('includeSite')[0]?.args).toEqual({ host: 'example.com', what: 'save' })
    expect(listed()).not.toContain(en('fill_kind_save'))
    expect(listed()).toContain(en('fill_kind_passkeys'))
    await click(button(root, en('fill_excluded_remove', [en('fill_kind_passkeys'), 'example.com'])))
    expect(text(root)).toContain(en('fill_excluded_none'))
  })

  it('counts the older sites, which have no name, and clears them together', async () => {
    setUp({ sites: [], older: 3 })
    const root = await openSettings()
    expect(text(root)).toContain('3 older sites')
    expect(text(root)).not.toContain(en('fill_excluded_none'))
    await click(button(root, en('fill_excluded_clearAll')))
    expect(background.of('clearOlderExclusions')).toHaveLength(1)
    expect(text(root)).toContain(en('fill_excluded_none'))
  })

  it('says one older site in the singular', async () => {
    setUp({ sites: [], older: 1 })
    expect(text(await openSettings())).toContain('1 older site')
  })

  it('adds a site by its address, for the kind chosen', async () => {
    setUp({ sites: [], older: 0 })
    const root = await openSettings()
    const add = button(root, en('fill_excluded_add'))!
    expect(add.disabled).toBe(true)
    const field = [...root.querySelectorAll<HTMLInputElement>('input')].find(
      (element) => element.placeholder === 'example.com',
    )!
    await change(field, 'https://www.shop.example/login')
    await choose(selectOf(root, en('fill_excluded_kind')), 'button')
    await submit(add.closest('form'))
    expect(background.of('excludeSite')[0]?.args).toEqual({
      host: 'https://www.shop.example/login',
      what: 'button',
    })
    expect(text(root)).toContain('shop.example')
    expect(text(root)).toContain(en('fill_kind_button'))
    expect(field.value).toBe('')
  })

  it('says when the address is not one', async () => {
    setUp({ sites: [], older: 0 })
    const root = await openSettings()
    const field = [...root.querySelectorAll<HTMLInputElement>('input')].find(
      (element) => element.placeholder === 'example.com',
    )!
    await change(field, 'two words')
    await submit(button(root, en('fill_excluded_add'))!.closest('form'))
    expect(text(root)).toContain(en('fill_excluded_badAddress'))
    expect(field.value).toBe('two words')
  })

  it('has the three kinds to choose from, and nothing else', async () => {
    setUp({ sites: [], older: 0 })
    const root = await openSettings()
    expect(
      [...(selectOf(root, en('fill_excluded_kind'))?.options ?? [])].map((option) => option.value),
    ).toEqual(['save', 'button', 'passkeys'])
  })
})

describe('Settings › fill on page load', () => {
  it('is off by default, and saves the switch', async () => {
    let current = settings()
    background.reset({
      ...unlockedHandlers(),
      settings: (() => current) as never,
      saveSettings: ((args: { settings: Partial<Settings> }) => {
        current = { ...current, ...args.settings }
        return current
      }) as never,
    })
    const root = await openSettings()
    expect(switchOf(root, en('fill_onLoad'))?.checked).toBe(false)
    await toggle(switchOf(root, en('fill_onLoad')), true)
    expect(background.of('saveSettings')[0]?.args).toEqual({ settings: { fillOnLoad: true } })
    expect(switchOf(root, en('fill_onLoad'))?.checked).toBe(true)
  })

  it('shows as on when the vault has it on', async () => {
    background.reset(unlockedHandlers({ settings: settings({ fillOnLoad: true }) }))
    const root = await openSettings()
    expect(switchOf(root, en('fill_onLoad'))?.checked).toBe(true)
  })
})

describe('Settings › keyboard shortcuts', () => {
  const withCommands = (commands: unknown) => {
    Object.assign(globalThis.chrome, { commands })
    Object.assign(globalThis.chrome.runtime, {
      getURL: (path: string) => `chrome-extension://kemlockid/${path}`,
    })
  }

  it('lists what the browser bound, and what it did not', async () => {
    background.reset(unlockedHandlers())
    withCommands({
      getAll: async () => [
        { name: '_execute_action', shortcut: 'Ctrl+Shift+K' },
        { name: 'fill-login', shortcut: 'Ctrl+Shift+L' },
        { name: 'lock-vault', shortcut: '' },
        { name: 'something-else', shortcut: 'Ctrl+Q' },
      ],
    })
    const root = await openSettings()
    expect(text(root)).toContain(en('fill_shortcuts_title'))
    expect(text(root)).toContain(en('cmdPopup'))
    expect(text(root)).toContain('Ctrl+Shift+K')
    expect(text(root)).toContain(en('cmdFillLogin'))
    expect(text(root)).toContain('Ctrl+Shift+L')
    expect(text(root)).toContain(en('cmdLock'))
    expect(text(root)).toContain(en('fill_shortcuts_none'))
    expect(text(root)).not.toContain('Ctrl+Q')
  })

  it('opens the browser’s own page for them, where it has a call for that', async () => {
    background.reset(unlockedHandlers())
    const openShortcutSettings = vi.fn(async () => undefined)
    withCommands({
      getAll: async () => [{ name: 'fill-code', shortcut: 'Ctrl+Shift+7' }],
      openShortcutSettings,
    })
    const root = await openSettings()
    await click(button(root, en('fill_shortcuts_change')))
    expect(openShortcutSettings).toHaveBeenCalledTimes(1)
  })

  it('opens the extensions page in a tab where the browser has no such call', async () => {
    background.reset(unlockedHandlers())
    withCommands({ getAll: async () => [{ name: 'fill-code', shortcut: 'Ctrl+Shift+7' }] })
    const root = await openSettings()
    await click(button(root, en('fill_shortcuts_change')))
    expect(fake.tabsCreated).toEqual(['chrome://extensions/shortcuts'])
  })

  it('is left out where the browser has no shortcuts', async () => {
    background.reset(unlockedHandlers())
    const root = await openSettings()
    expect(text(root)).not.toContain(en('fill_shortcuts_title'))
  })

  it('is left out when the browser lists none of ours', async () => {
    background.reset(unlockedHandlers())
    withCommands({ getAll: async () => [] })
    expect(text(await openSettings())).not.toContain(en('fill_shortcuts_title'))
  })
})

describe('On this site', () => {
  const tab = {
    tabId: 7,
    address: 'https://orbit-cloud.com/login',
    match: { site: 'orbit-cloud.com', logins: ['l1'], codes: [] },
  }
  const world = (over: Partial<World> = {}): World => ({
    tab,
    logins: [login({ id: 'l1' })],
    cards: [card()],
    identities: [identity()],
    ...over,
  })
  const fillLogin = () => button(document.body, en('popup_fillLoginOf', ['Orbit Cloud']))

  it('fills with no question when the plan has none', async () => {
    background.reset(unlockedHandlers(world()))
    const root = await openPopup()
    await click(fillLogin())
    expect(background.of('fillPlan')[0]?.args).toEqual({ tabId: 7, loginId: 'l1' })
    expect(background.of('fill')[0]?.args).toEqual({ tabId: 7, loginId: 'l1' })
    expect(root.querySelector('.fill-confirm')).toBeNull()
  })

  it('asks first when the plan names a frame, and fills only that frame after the word', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      fillPlan: (() => ({
        confirm: { origin: 'http://orbit-cloud.com', frameId: 2, reason: 'insecure' },
      })) as never,
    })
    const root = await openPopup()
    await click(fillLogin())
    expect(background.of('fill')).toHaveLength(0)
    const asked = root.querySelector('.fill-confirm')!
    expect(asked.textContent).toContain(en('fill_confirm_insecure_title'))
    expect(asked.textContent).toContain(en('fill_confirm_insecure', ['http://orbit-cloud.com']))
    await click(button(asked, en('fill_confirm_yes')))
    expect(background.of('fill')[0]?.args).toEqual({
      tabId: 7,
      loginId: 'l1',
      frameId: 2,
      confirmed: true,
      shownOrigin: 'http://orbit-cloud.com',
    })
    expect(root.querySelector('.fill-confirm')).toBeNull()
  })

  it('fills nothing when the person says no', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      fillPlan: (() => ({
        confirm: {
          origin: 'https://orbit-c1oud.com',
          frameId: 3,
          reason: 'lookAlike',
          lookAlikeOf: 'orbit-cloud.com',
        },
      })) as never,
    })
    const root = await openPopup()
    await click(fillLogin())
    expect(root.querySelector('.fill-confirm')?.textContent).toContain(
      en('fill_confirm_lookAlike', ['https://orbit-c1oud.com', 'orbit-cloud.com']),
    )
    await click(button(root.querySelector('.fill-confirm')!, en('popup_cancel')))
    expect(background.of('fill')).toHaveLength(0)
    expect(root.querySelector('.fill-confirm')).toBeNull()
  })

  it.each([
    ['frame', 'fill_confirm_frame'],
    ['site', 'fill_confirm_site'],
  ] as const)('says why for a %s', async (reason, key) => {
    background.reset({
      ...unlockedHandlers(world()),
      fillPlan: (() => ({
        confirm: { origin: 'https://js.pay.example', frameId: 4, reason },
      })) as never,
    })
    const root = await openPopup()
    await click(fillLogin())
    expect(root.querySelector('.fill-confirm')?.textContent).toContain(
      en(key, ['https://js.pay.example']),
    )
    await click(button(root.querySelector('.fill-confirm')!, en('popup_cancel')))
  })

  it('goes on with a plain fill when the plan fails, since the background checks again', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      fillPlan: (() => {
        throw new Error('failed')
      }) as never,
    })
    await openPopup()
    await click(fillLogin())
    expect(background.of('fill')[0]?.args).toEqual({ tabId: 7, loginId: 'l1' })
  })

  it('does not list cards and identities until a frame has their fields', async () => {
    background.reset(unlockedHandlers(world()))
    const root = await openPopup()
    expect(button(root, en('items_fillCardOf', ['Everyday Visa']))).toBeNull()
    expect(button(root, en('items_fillIdentityOf', ['Me']))).toBeNull()
  })

  it('lists the cards when a frame has card fields, and fills one after the plan', async () => {
    background.reset(
      unlockedHandlers(world({ tab: { ...tab, forms: { card: true, identity: false } } })),
    )
    const root = await openPopup()
    expect(button(root, en('items_fillIdentityOf', ['Me']))).toBeNull()
    expect(text(root)).toContain('Everyday Visa')
    expect(text(root)).toContain('Visa •••• 1111')
    await click(button(root, en('items_fillCardOf', ['Everyday Visa'])))
    expect(background.of('fillPlan').at(-1)?.args).toEqual({ tabId: 7, cardId: 'k1' })
    expect(background.of('fill').at(-1)?.args).toEqual({ tabId: 7, cardId: 'k1' })
  })

  it('lists the identities when a frame has identity fields, even on a site it has nothing for', async () => {
    background.reset(
      unlockedHandlers(
        world({
          tab: {
            tabId: 7,
            address: 'https://shop.example/checkout',
            match: { site: 'shop.example', logins: [], codes: [] },
            forms: { card: false, identity: true },
          },
        }),
      ),
    )
    const root = await openPopup()
    expect(text(root)).not.toContain(en('popup_unknownSite', ['shop.example']))
    await click(button(root, en('items_fillIdentityOf', ['Me'])))
    expect(background.of('fill').at(-1)?.args).toEqual({ tabId: 7, identityId: 'i1' })
  })
})

describe('an image’s code', () => {
  const preview = {
    otpauth: 'otpauth://totp/Orbit:sam?secret=JBSWY3DPEHPK3PXP&issuer=Orbit',
    issuer: 'Orbit',
    account: 'sam',
    website: 'blog.example.com',
  }

  it('opens Add an MFA code with the code shown as found, and does not scan the page', async () => {
    background.reset({
      ...unlockedHandlers({
        tab: {
          tabId: 7,
          address: 'https://blog.example.com/',
          match: { site: 'blog.example.com', logins: [], codes: [] },
        },
      }),
      takeImageCode: (() => ({ kind: 'link', preview })) as never,
    })
    const root = await openPopup()
    expect(background.of('takeImageCode')[0]?.args).toEqual({ which: 'link' })
    expect(input(root, en('popup_codeName'))?.value).toBe('Orbit')
    expect(text(root)).toContain('sam')
    expect(text(root)).toContain('blog.example.com')
    expect(background.of('readCodeFromTab')).toHaveLength(0)
    await click(button(root, en('popup_add')))
    expect(background.of('addCodeFromLink')[0]?.args).toEqual({
      otpauth: preview.otpauth,
      website: 'blog.example.com',
    })
  })

  it('leaves Home as it is when there is no code waiting, or the call fails', async () => {
    background.reset(unlockedHandlers())
    expect(input(await openPopup(), en('popup_codeName'))).toBeNull()
    unmountAll()
    background.reset({
      ...unlockedHandlers(),
      takeImageCode: (() => {
        throw new Error('locked')
      }) as never,
    })
    expect(input(await openPopup(), en('popup_codeName'))).toBeNull()
  })
})
