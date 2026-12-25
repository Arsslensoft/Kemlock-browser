// @vitest-environment jsdom
import { h } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from './send'
import { ToastProvider } from '../shared/ui/components'
import { App } from './app'
import {
  background,
  backup,
  button,
  change,
  click,
  code,
  input,
  installChrome,
  login,
  message,
  mount,
  reportSettings,
  settle,
  syncStatus,
  text,
  unlockedHandlers,
  unmountAll,
  vaultState,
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

/** The popup on its MFA codes list; it opens on Logins. */
const openCodes = async () => {
  const root = await openPopup()
  await click(button(root, 'MFA codes 3'))
  return root
}

const proton = code({
  id: 'c2',
  issuer: 'Proton',
  account: 'sam',
  order: 0,
  onSecurityKey: true,
  websites: [],
})
const orbit = code({ id: 'c1', order: 1, tags: ['Work'], backupCodesLeft: 8 })
const counter = code({
  id: 'c3',
  issuer: 'Ledger',
  account: 'sam',
  type: 'hotp',
  order: 2,
  websites: [],
})

const orbitLogin = login({
  id: 'l1',
  order: 0,
  tags: ['Work'],
  codeId: 'c1',
  health: { reused: true, weak: false, withoutItsCode: false, ignored: false },
})
const linear = login({
  id: 'l2',
  name: 'Linear',
  username: 'sam@linear.example',
  websites: ['https://linear.app'],
  order: 1,
  health: { reused: true, weak: false, withoutItsCode: false, ignored: false },
})
const docs = login({
  id: 'l3',
  name: 'Docs',
  username: 'sam',
  websites: ['https://docs.example.org'],
  order: 2,
  health: { reused: false, weak: false, withoutItsCode: true, ignored: false },
})

const world = (over: Partial<World> = {}): World => ({
  codes: [orbit, counter, proton],
  logins: [docs, linear, orbitLogin],
  ...over,
})

const names = (root: HTMLElement) =>
  [...root.querySelectorAll('.list .item .name')].map((element) => element.textContent)

beforeEach(() => {
  installChrome()
  background.reset()
})

afterEach(() => {
  unmountAll()
})

describe('a long list', () => {
  it('draws the first hundred logins, and the rest on Show more', async () => {
    const logins = Array.from({ length: 130 }, (_, i) =>
      login({ id: `x${i}`, name: `Login ${i}`, order: i }),
    )
    background.reset(unlockedHandlers(world({ logins })))
    const root = await openPopup()
    expect(names(root)).toHaveLength(100)
    await click(button(root, 'Show more (30 left)'))
    expect(names(root)).toHaveLength(130)
  })
})

describe('the Codes list', () => {
  it('follows the vault order, and names a code kept on a security key without computing it', async () => {
    background.reset(unlockedHandlers(world()))
    const root = await openCodes()
    expect(names(root)).toEqual(['Proton', 'Orbit Cloud', 'Ledger'])
    expect(text(root)).toContain('123 456')
    expect(text(root)).toContain(message('en', 'popup_onSecurityKey'))
    const row = [...root.querySelectorAll('li.item')].find((item) =>
      item.textContent?.includes('Proton'),
    )!
    // Nothing to copy, and no way to compute it; its name and websites can still be edited
    expect(row.querySelector('button.item-main')).toBeNull()
    expect(row.querySelectorAll('button')).toHaveLength(1)
    const asked = background.of('liveCodes').flatMap((call) => call.args.ids as string[])
    expect(asked).toContain('c1')
    expect(asked).not.toContain('c2')
  })

  it('shows the tags as filters and the backup codes as a page of their own', async () => {
    background.reset(unlockedHandlers(world({ backups: [backup()] })))
    const root = await openCodes()
    expect(text(root)).toContain('Work')
    const link = root.querySelector('button.link-card')
    expect(link?.textContent).toContain('8 of 10 left · Orbit Cloud')
    await click(link)
    expect(root.querySelector('article[aria-label="Orbit Cloud"]')).not.toBeNull()
    expect(text(root)).toContain(message('en', 'popup_backupCount', ['8', '10']))
    // The list itself changes nothing: its tools are on pages of their own
    expect(root.querySelectorAll('[draggable="true"]')).toHaveLength(0)
    expect(root.querySelectorAll('input[type="text"], textarea')).toHaveLength(0)
  })

  it('asks for live codes again every second and turns warning in the last five seconds', async () => {
    let remaining = 20_000
    background.reset(
      unlockedHandlers(
        world({
          live: (id) => ({ id, code: '123456', expiresAt: Date.now() + remaining }),
        }),
      ),
    )
    const root = await openCodes()
    expect(root.querySelector('.code.warn')).toBeNull()
    expect(text(root)).not.toContain('next 654 321')
    const before = background.of('liveCodes').length

    remaining = 4_000
    await new Promise<void>((resolve) => setTimeout(resolve, 1_150))
    await settle()

    expect(background.of('liveCodes').length).toBeGreaterThan(before)
    expect(root.querySelector('.code.warn')).not.toBeNull()
    expect(text(root)).toContain('next 654 321')
    expect(background.of('nextCodes').flatMap((call) => call.args.ids as string[])).toContain('c1')
  })

  it('shows the next HOTP code when its button is clicked', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      nextHotp: ((args: { id: string }) => ({ id: args.id, code: '999999' })) as never,
    })
    const root = await openCodes()
    await click(button(root, 'Next MFA code for Ledger'))
    expect(background.of('nextHotp')[0]?.args).toEqual({ id: 'c3' })
    expect(text(root)).toContain('999 999')
  })

  it('copies a code through the background', async () => {
    background.reset(unlockedHandlers(world()))
    const root = await openCodes()
    await click(button(root, 'Copy the MFA code of Orbit Cloud'))
    expect(background.of('copy')[0]?.args).toEqual({ what: 'code', id: 'c1' })
    expect(text(root)).toContain(message('en', 'popup_copiedCode'))
  })

  it('filters by the vault’s tags', async () => {
    background.reset(unlockedHandlers(world()))
    const root = await openCodes()
    await click(button(root, 'Work'))
    expect(names(root)).toEqual(['Orbit Cloud'])
    await click(button(root, 'Logins 3'))
    expect(names(root)).toEqual(['Orbit Cloud'])
    await click(button(root, 'All'))
    expect(names(root)).toEqual(['Orbit Cloud', 'Linear', 'Docs'])
  })
})

describe('the Security row', () => {
  /** The row's words and its mark: a triangle, a green check, or a plain shield. */
  const row = async (over: Partial<World>, answers: Record<string, unknown>) => {
    background.reset({ ...unlockedHandlers(world(over)), ...(answers as object) })
    const root = await openPopup()
    await settle()
    const card = [...root.querySelectorAll<HTMLElement>('.link-card')].find((element) =>
      element.textContent.includes('Security'),
    )
    const mark = ['warn', 'good', 'open'].find((name) => card?.querySelector(`.${name}-icon`))
    return { mark, words: card?.textContent }
  }
  const clean = [login({ id: 'l1' })]

  it('is a green check when the whole report asks for nothing', async () => {
    expect(
      await row({ logins: clean }, { openFindings: () => 0, keys: () => [], contacts: () => [] }),
    ).toEqual({ mark: 'good', words: 'SecurityNo warnings' })
  })

  it('warns of what the logins do not say: a finding elsewhere in the vault', async () => {
    const { mark, words } = await row(
      { logins: clean },
      { openFindings: () => 2, keys: () => [], contacts: () => [] },
    )
    expect(mark).toBe('warn')
    expect(words).toBe(`Security${message('en', 'popup_healthOpen', ['2'])}`)
  })

  it('warns of a weak key, and not of one that is only not quantum-safe', async () => {
    const key = (severity: string) => () => [
      { id: 'k1', name: 'Old key', line: 'RSA 2048', warnings: [{ severity, kind: severity }] },
    ]
    const answers = { openFindings: () => 0, contacts: () => [] }
    expect(await row({ logins: clean }, { ...answers, keys: key('weak') })).toMatchObject({
      mark: 'warn',
    })
    expect(await row({ logins: clean }, { ...answers, keys: key('notPostQuantum') })).toMatchObject(
      { mark: 'good' },
    )
  })

  it('says neither while the report has no answer', async () => {
    const refuse = () => {
      throw new Error('locked')
    }
    expect(
      await row({ logins: clean }, { openFindings: refuse, keys: () => [], contacts: () => [] }),
    ).toEqual({ mark: 'open', words: 'Security' })
  })
})

describe('the Logins list', () => {
  it('shows health tags and the counts row, and a click copies the password', async () => {
    background.reset(unlockedHandlers(world()))
    const root = await openPopup()
    await click(button(root, 'Logins 3'))
    expect(names(root)).toEqual(['Orbit Cloud', 'Linear', 'Docs'])
    expect(text(root)).toContain('Security')
    expect(text(root)).toContain('2 reused · 1 without its MFA code')
    expect(root.querySelectorAll('.item .sub.warn-text')).toHaveLength(3)
    expect(text(root)).toContain('Without its MFA code')

    await click(button(root, 'Copy the password of Linear'))
    expect(background.of('copy')[0]?.args).toEqual({ what: 'password', id: 'l2' })
    expect(background.of('showPassword')).toHaveLength(0)
  })

  it('makes a new login with logins already listed, as notes, cards and identities do', async () => {
    background.reset(unlockedHandlers(world()))
    const root = await openPopup()
    await click(button(root, 'Logins 3'))
    await click(button(root, 'New login'))
    expect(input(root, 'Name')).not.toBeNull()
    expect(input(root, 'Name')?.value).toBe('')
  })

  it('shows what the report found of a login: breached, compromised and not secure', async () => {
    const flagged = login({
      id: 'l4',
      name: 'Old',
      health: {
        reused: false,
        weak: false,
        withoutItsCode: false,
        ignored: false,
        breached: true,
        compromised: true,
        unsecured: true,
      },
    })
    background.reset(unlockedHandlers(world({ logins: [flagged] })))
    const root = await openPopup()
    await click(button(root, 'Logins 1'))
    // The row says the worst one; the card counts them all
    expect(text(root)).toContain('Breached')
    expect(text(root)).toContain('1 breached · 1 on breached sites · 1 not secure')
  })

  it('shows no password-check word for a login the check did not name', async () => {
    background.reset(unlockedHandlers(world({ logins: [login({ id: 'l4', name: 'Old' })] })))
    const root = await openPopup()
    await click(button(root, 'Logins 1'))
    expect(text(root)).not.toContain('Breached')
  })

  it('asks this device about a check turned on elsewhere, on the Logins list', async () => {
    background.reset({
      ...unlockedHandlers(
        world({ logins: [login()], reports: reportSettings({ leakCheck: true }) }),
      ),
      decideLeakCheck: (() =>
        reportSettings({ leakCheck: true, leakDevice: 'confirmed' })) as never,
    })
    const root = await openPopup()
    await click(button(root, 'Logins 1'))
    expect(text(root)).toContain(message('en', 'reports_bannerTitle'))
    await click(button(root, message('en', 'reports_turnOnHere')))
    expect(background.of('decideLeakCheck')[0]?.args).toEqual({ confirmed: true })
  })
})

describe('search', () => {
  it('matches names, usernames, accounts and websites in both lists, whatever the case', async () => {
    background.reset(unlockedHandlers(world()))
    const root = await openPopup()
    const search = input(root, 'Search MFA codes and logins')

    await change(search, 'ORBIT')
    expect(names(root)).toEqual(['Orbit Cloud', 'Orbit Cloud'])
    expect(root.querySelectorAll('.list-title')).toHaveLength(2)

    await change(search, 'linear.app')
    expect(names(root)).toEqual(['Linear'])

    await change(search, 'sam@linear')
    expect(names(root)).toEqual(['Linear'])

    await change(search, 'zzz')
    expect(names(root)).toEqual([])
    expect(text(root)).toContain(message('en', 'popup_nothingMatches', ['zzz']))
  })
})

describe('the site in front', () => {
  const tab = {
    tabId: 7,
    address: 'https://orbit-cloud.com/login',
    match: { site: 'orbit-cloud.com', logins: ['l1'], codes: ['c1'] },
  }

  it('opens on a card with the login and its code, and Fill acts on the tab', async () => {
    background.reset({
      ...unlockedHandlers(world({ tab })),
      showPassword: (() => 'hunter2') as never,
    })
    const root = await openPopup()
    const card = root.querySelector<HTMLElement>('article.card')!
    expect(card).not.toBeNull()
    expect(text(card)).toContain('Orbit Cloud')
    expect(text(card)).toContain('sam@example.com')
    expect(text(card)).toContain('123 456')
    expect(text(card)).not.toContain('hunter2')

    await click(button(card, 'Fill login'))
    expect(background.of('fill')[0]?.args).toEqual({ tabId: 7, loginId: 'l1' })
    await click(button(card, 'Fill MFA code'))
    expect(background.of('fill')[1]?.args).toEqual({ tabId: 7, codeId: 'c1' })

    await click(button(card, 'Show the password of Orbit Cloud'))
    expect(background.of('showPassword')[0]?.args).toEqual({ id: 'l1' })
    expect(text(card)).toContain('hunter2')
    await click(button(card, 'Hide the password of Orbit Cloud'))
    expect(text(card)).not.toContain('hunter2')

    await click(button(card, 'Copy the password of Orbit Cloud'))
    expect(background.of('copy').at(-1)?.args).toEqual({ what: 'password', id: 'l1' })
  })

  it('gives every match its own card', async () => {
    const second = login({ id: 'l9', name: 'Orbit Admin', websites: ['https://orbit-cloud.com'] })
    background.reset(
      unlockedHandlers(
        world({
          logins: [orbitLogin, second],
          tab: { ...tab, match: { ...tab.match, logins: ['l1', 'l9'] } },
        }),
      ),
    )
    const root = await openPopup()
    expect(root.querySelectorAll('article.card')).toHaveLength(2)
  })

  it('warns when the address looks like a known site', async () => {
    background.reset(
      unlockedHandlers(
        world({
          tab: {
            tabId: 7,
            address: 'https://orbit-c1oud.com',
            match: {
              site: 'orbit-c1oud.com',
              logins: [],
              codes: [],
              lookAlikeOf: 'orbit-cloud.com',
            },
          },
        }),
      ),
    )
    const root = await openPopup()
    const alert = root.querySelector('[role="alert"]')!
    expect(alert.textContent).toContain(message('en', 'popup_lookAlikeTitle', ['orbit-cloud.com']))
    expect(root.querySelectorAll('article.card')).toHaveLength(0)
  })

  it('hints at the picker on a site the vault knows nothing of', async () => {
    background.reset(
      unlockedHandlers(
        world({
          tab: {
            tabId: 7,
            address: 'https://example.org',
            match: { site: 'example.org', logins: [], codes: [] },
          },
        }),
      ),
    )
    const root = await openPopup()
    expect(text(root)).toContain(message('en', 'popup_unknownSite', ['example.org']))
  })

  it('opens on the lists, without a card, when nothing matches', async () => {
    background.reset(
      unlockedHandlers(
        world({
          tab: { tabId: 7, address: 'about:blank', match: { site: '', logins: [], codes: [] } },
        }),
      ),
    )
    const root = await openPopup()
    expect(root.querySelectorAll('article.card')).toHaveLength(0)
    expect(names(root)).toContain('Orbit Cloud')
  })
})

describe('locking now', () => {
  it('locks and shows the lock screen', async () => {
    let unlocked = true
    background.reset({
      ...unlockedHandlers(world()),
      popup: () => ({ state: vaultState({ unlocked }) }),
      lock: (() => {
        unlocked = false
      }) as never,
    })
    const root = await openPopup()
    await click(button(root, 'Lock now'))
    expect(background.of('lock')).toHaveLength(1)
    expect(root.querySelector('input[type="password"]')).not.toBeNull()
    expect(text(root)).not.toContain('Orbit Cloud')
  })
})

describe('the lists strip', () => {
  const tabs = (root: HTMLElement) => [
    ...root.querySelectorAll<HTMLButtonElement>('[role="tablist"].many [role="tab"]'),
  ]
  // The five lists every vault has, and Files where the vault holds one or can keep them
  const lists = [
    message('en', 'popup_logins'),
    message('en', 'popup_codes'),
    message('en', 'items_notes'),
    message('en', 'items_cards'),
    message('en', 'items_identities'),
  ]
  const labelsOf = (root: HTMLElement) =>
    tabs(root).map(
      (tab) => (tab.querySelector('.tab-label, .visually-hidden') as Element).textContent,
    )
  const expectLists = (root: HTMLElement) => {
    const labels = labelsOf(root)
    expect(labels.slice(0, lists.length)).toEqual(lists)
    expect(labels.slice(lists.length)).toSatisfy(
      (more: (string | null)[]) =>
        more.length === 0 || (more.length === 1 && more[0] === message('en', 'files_tab')),
    )
  }

  // jsdom has no layout: this is a strip `stripWidth` px wide whose tabs each need 82px (40 of words and 40 of count, and a pixel of leeway for each), and a
  // ResizeObserver the test can fire
  let stripWidth = 1000
  const watchers: (() => void)[] = []
  const resize = async (width: number) => {
    stripWidth = width
    await act(() => watchers.forEach((watch) => watch()))
  }
  beforeEach(() => {
    stripWidth = 1000
    watchers.length = 0
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(watch: () => void) {
          watchers.push(watch)
        }
        observe() {}
        disconnect() {}
      },
    )
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('tabs') ? stripWidth : 0
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
      configurable: true,
      get: () => 40,
    })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth
    delete (HTMLElement.prototype as { scrollWidth?: number }).scrollWidth
  })

  it('shows each list’s words and count while they fit the row', async () => {
    background.reset(unlockedHandlers(world()))
    const root = await openPopup()
    expectLists(root)
    for (const tab of tabs(root)) {
      expect(tab.querySelector('svg.icon')).toBeNull()
      expect(tab.querySelector('.visually-hidden')).toBeNull()
      expect(tab.querySelector('.tab-count')?.textContent?.trim()).toMatch(/^\d+$/)
      expect(tab.hasAttribute('title')).toBe(false)
    }
    expect(root.querySelector('.tabs.many.compact')).toBeNull()
    expect(button(root, 'MFA codes 3')).not.toBeNull()
    expect(button(root, 'Logins 3')).not.toBeNull()
  })

  it('shows an icon and the count for each list, with the label as its name and tooltip, when they do not', async () => {
    background.reset(unlockedHandlers(world()))
    stripWidth = 100
    const root = await openPopup()
    expect(root.querySelector('.tabs.many.compact')).not.toBeNull()
    expectLists(root)
    for (const tab of tabs(root)) {
      expect(tab.querySelector('svg.icon')).not.toBeNull()
      expect(tab.querySelector('.tab-label')).toBeNull()
      expect(tab.title).toBe(tab.querySelector('.visually-hidden')?.textContent)
      expect(tab.querySelector('.tab-count')?.textContent?.trim()).toMatch(/^\d+$/)
    }
    // The name stays the label, and the count is found beside it, as in the words' form
    expect(button(root, 'MFA codes 3')).not.toBeNull()
    expect(button(root, 'Logins 3')).not.toBeNull()
  })

  it('goes to icons when the row narrows, and back to words once it has the room they needed', async () => {
    background.reset(unlockedHandlers(world()))
    const root = await openPopup()
    const needed = tabs(root).length * 82
    expect(root.querySelector('.tabs.many.compact')).toBeNull()
    await resize(needed - 1)
    expect(root.querySelector('.tabs.many.compact')).not.toBeNull()
    // Nearly enough is not enough: the words come back only when the width they needed is there again
    await resize(needed - 1)
    expect(root.querySelector('.tabs.many.compact')).not.toBeNull()
    await resize(needed)
    expect(root.querySelector('.tabs.many.compact')).toBeNull()
    expect(root.querySelector('.tab-label')).not.toBeNull()
  })

  it('selects a list by its tab, in either form', async () => {
    background.reset(unlockedHandlers(world()))
    const root = await openPopup()
    // The popup opens on the passwords, as the app does
    expect(button(root, 'Logins 3')?.getAttribute('aria-selected')).toBe('true')
    await click(button(root, 'MFA codes 3'))
    expect(button(root, 'MFA codes 3')?.getAttribute('aria-selected')).toBe('true')
    await click(button(root, 'Logins 3'))
    expect(button(root, 'Logins 3')?.getAttribute('aria-selected')).toBe('true')
    expect(button(root, 'Logins 3')?.classList.contains('on')).toBe(true)
    expect(button(root, 'MFA codes 3')?.getAttribute('aria-selected')).toBe('false')
    expect(names(root)).toContain('Linear')
    await resize(100)
    await click(button(root, 'MFA codes 3'))
    expect(button(root, 'MFA codes 3')?.getAttribute('aria-selected')).toBe('true')
    expect(names(root)).toContain('Proton')
  })
})

describe('the top bar’s New item menu', () => {
  let fake: ReturnType<typeof installChrome>
  beforeEach(() => {
    fake = installChrome()
  })

  const handlers = (over: Record<string, unknown> = {}) => ({
    ...unlockedHandlers(world()),
    keys: () => [],
    contacts: () => [],
    ...over,
  })
  const plus = (root: HTMLElement) => button(root, 'New item')!
  const menu = (root: HTMLElement) => root.querySelector('[role="menu"]')
  const entries = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((item) => item.textContent)
  const press = (element: Element, key: string) =>
    act(() => {
      element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    })

  // The kinds the extension has a page for, in the web vault's order
  const everything = [
    message('en', 'extras_kind_login'),
    message('en', 'extras_kind_note'),
    message('en', 'extras_kind_file'),
    message('en', 'extras_kind_otp'),
    message('en', 'extras_kind_backup_codes'),
    message('en', 'extras_kind_card'),
    message('en', 'extras_kind_identity'),
    message('en', 'extras_kind_contact'),
    message('en', 'extras_kind_key'),
  ]

  it('is a button that opens a menu of every kind of item to add, in the web vault’s order', async () => {
    background.reset(handlers())
    const root = await openPopup()
    expect(plus(root).getAttribute('aria-haspopup')).toBe('menu')
    expect(plus(root).getAttribute('aria-expanded')).toBe('false')
    expect(menu(root)).toBeNull()
    await click(plus(root))
    expect(plus(root).getAttribute('aria-expanded')).toBe('true')
    expect(menu(root)).not.toBeNull()
    expect(entries(root)).toEqual(everything)
  })

  it('leaves out File where files cannot be added', async () => {
    background.reset(handlers({ syncStatus: () => syncStatus({ fileSync: 'readOnly' }) }))
    const root = await openPopup()
    await click(plus(root))
    expect(entries(root)).toEqual(
      everything.filter((name) => name !== message('en', 'extras_kind_file')),
    )
  })

  it('opens on the kind of the list on show, so Enter adds what is in view', async () => {
    background.reset(handlers())
    const root = await openPopup()
    const starts: [string, string][] = [
      ['MFA codes 3', message('en', 'extras_kind_otp')],
      ['Logins 3', message('en', 'extras_kind_login')],
      ['Notes 0', message('en', 'extras_kind_note')],
      ['Cards 0', message('en', 'extras_kind_card')],
      ['Identities 0', message('en', 'extras_kind_identity')],
    ]
    for (const [tab, entry] of starts) {
      await click(button(root, tab))
      await click(plus(root))
      expect((document.activeElement as HTMLElement).textContent).toBe(entry)
      await press(menu(root)!, 'Escape')
      expect(menu(root)).toBeNull()
    }
  })

  it('opens on the kind of the list on show while searching, too', async () => {
    background.reset(handlers())
    const root = await openPopup()
    await click(button(root, 'Cards 0'))
    await change(input(root, message('en', 'popup_searchLabel')), 'Orbit')
    expect(root.querySelector('[role="tablist"]')).toBeNull()
    await click(plus(root))
    expect((document.activeElement as HTMLElement).textContent).toBe(
      message('en', 'extras_kind_card'),
    )
  })

  it('opens each kind’s own page to add it', async () => {
    const opens: [string, string][] = [
      [message('en', 'extras_kind_login'), message('en', 'popup_newLogin')],
      [message('en', 'extras_kind_note'), message('en', 'items_newNote')],
      [message('en', 'extras_kind_otp'), message('en', 'popup_addCode')],
      [message('en', 'extras_kind_backup_codes'), message('en', 'tools_addBackupTitle')],
      [message('en', 'extras_kind_card'), message('en', 'items_newCard')],
      [message('en', 'extras_kind_identity'), message('en', 'items_newIdentity')],
      [message('en', 'extras_kind_contact'), message('en', 'keys_addContact')],
      [message('en', 'extras_kind_key'), message('en', 'keys_addKey')],
    ]
    for (const [entry, title] of opens) {
      background.reset(handlers())
      const root = await openPopup()
      await click(plus(root))
      await click(button(root, entry))
      expect(menu(root)).toBeNull()
      expect(root.querySelector('header h1')?.textContent).toBe(title)
      unmountAll()
    }
  })

  it('opens the files tab to add a file', async () => {
    background.reset(handlers())
    const root = await openPopup()
    await click(plus(root))
    await click(button(root, message('en', 'extras_kind_file')))
    expect(fake.tabsCreated).toEqual(['chrome-extension://kemlock/src/files/index.html#newFile'])
  })

  it('moves with the arrow keys, Home and End, and wraps', async () => {
    background.reset(handlers())
    const root = await openPopup()
    await click(button(root, message('en', 'popup_codes') + ' 3') ?? button(root, 'MFA codes 0'))
    await click(plus(root))
    const focused = () => (document.activeElement as HTMLElement).textContent
    // It opened on the MFA code, the kind of the list on show
    expect(focused()).toBe(message('en', 'extras_kind_otp'))
    await press(menu(root)!, 'ArrowDown')
    expect(focused()).toBe(message('en', 'extras_kind_backup_codes'))
    await press(menu(root)!, 'Home')
    expect(focused()).toBe(everything[0])
    await press(menu(root)!, 'ArrowUp')
    expect(focused()).toBe(everything[everything.length - 1])
    await press(menu(root)!, 'ArrowDown')
    expect(focused()).toBe(everything[0])
    await press(menu(root)!, 'End')
    expect(focused()).toBe(everything[everything.length - 1])
  })

  it('closes on Escape with the focus back on the button, and on a click outside', async () => {
    background.reset(handlers())
    const root = await openPopup()
    await click(plus(root))
    await press(menu(root)!, 'Escape')
    expect(menu(root)).toBeNull()
    expect(document.activeElement).toBe(plus(root))
    await click(plus(root))
    expect(menu(root)).not.toBeNull()
    await click(root.querySelector('.search-wrap'))
    expect(menu(root)).toBeNull()
    // The button toggles it
    await click(plus(root))
    await click(plus(root))
    expect(menu(root)).toBeNull()
  })
})
