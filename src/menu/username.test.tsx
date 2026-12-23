// @vitest-environment jsdom
// Needs the Preact JSX transform in vitest.config.ts (`oxc: { jsx: { runtime: 'automatic', importSource: 'preact' } }`).
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { MenuView } from '../shared/api'
import { forwarderIds, type UsernameSettings } from '../shared/username-api'
import { App } from './App'
import type { Channel, Init } from './channel'
import type { Verdict } from './gate'
import contentEn from '../../locales/parts/content.en.json'
import usernameEn from '../../locales/parts/username.en.json'

const en: Record<string, string> = { ...contentEn, ...usernameEn }

/** The browser's getMessage: placeholders filled in the order they first appear. */
function message(name: string, substitutions: string[] = []): string {
  const text = en[name]
  if (text === undefined) return ''
  const order: string[] = []
  return text.replace(/\{(\w+)\}/g, (_match, key: string) => {
    if (!order.includes(key)) order.push(key)
    return substitutions[order.indexOf(key)] ?? ''
  })
}

const settingsOf = (over: Partial<UsernameSettings> = {}): UsernameSettings => ({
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

const view = (over: Partial<MenuView> = {}): MenuView => ({
  state: { exists: true, unlocked: true, wrongPasswords: 0, fileSync: 'readOnly' },
  match: { site: 'orbit-cloud.com', logins: [], codes: [] },
  logins: [],
  codes: [],
  field: { kind: 'username' },
  ...over,
})

const init: Init = { mode: 'menu', tabId: 4, frameId: 2, fieldId: 'f1', token: 'tok' }

type Handler = (args: Record<string, unknown>) => unknown
let handlers: Record<string, Handler>
let sendMessage: ReturnType<typeof vi.fn>
let contains: Mock<(query: { origins: string[] }) => Promise<boolean>>
let channel: {
  permit: Mock<Channel['permit']>
  size: Mock<Channel['size']>
  close: Mock<Channel['close']>
  tracked: boolean
}

const sent = (kind: string) =>
  sendMessage.mock.calls.map(([m]) => m as Record<string, unknown>).filter((m) => m.kind === kind)
const shown = () => document.body.textContent ?? ''
const buttonWith = (label: string) =>
  Array.from(document.querySelectorAll('button')).find((b) => b.textContent?.includes(label))!
const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[data-row]'))
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  handlers = { menu: () => view(), usernameSettings: () => settingsOf() }
  sendMessage = vi.fn(async (request: { kind: string }) => {
    const handler = handlers[request.kind]
    if (handler === undefined) return { ok: false, error: 'unsupported' }
    try {
      return { ok: true, value: handler(request) }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
  channel = {
    tracked: true,
    permit: vi.fn<Channel['permit']>(async (): Promise<Verdict> => ({ ok: true })),
    size: vi.fn<Channel['size']>(),
    close: vi.fn<Channel['close']>(),
  }
  contains = vi.fn(async () => true)
  vi.stubGlobal('chrome', {
    i18n: { getMessage: message },
    runtime: { sendMessage },
    permissions: { contains },
  })
  document.body.innerHTML = ''
})

afterEach(() => {
  // Inside act, so the effects' cleanups run while the document is still there
  void act(() => {
    render(null, document.body)
  })
  vi.unstubAllGlobals()
})

const mount = () => render(<App channel={channel} init={init} />, document.body)

async function openScreen() {
  mount()
  await vi.waitFor(() => expect(buttonWith(message('username_menuHeading'))).toBeDefined())
  buttonWith(message('username_menuHeading')).click()
}

describe('the link on a username field', () => {
  it('is offered on a username field', async () => {
    mount()
    await vi.waitFor(() => expect(shown()).toContain(message('username_menuHeading')))
  })

  it('is not offered on a password or a code field', async () => {
    for (const kind of ['password', 'code'] as const) {
      handlers.menu = () => view({ field: { kind } })
      render(null, document.body)
      sendMessage.mockClear()
      mount()
      await vi.waitFor(() => expect(sent('menu').length).toBeGreaterThan(0))
      await flush()
      expect(shown(), kind).not.toContain(message('username_menuHeading'))
    }
  })
})

describe('a word, a plus address or a catch-all address', () => {
  it('is made at once for the field the menu was opened on, and filled by a click', async () => {
    handlers.generateUsername = () => ({ value: 'jolly-otter' })
    await openScreen()
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]!.textContent).toContain(message('username_menuUse', ['jolly-otter']))
    expect(sent('usernameSettings')[0]).toMatchObject({ token: 'tok' })
    expect(sent('generateUsername')[0]).toEqual({
      kind: 'generateUsername',
      token: 'tok',
      tabId: 4,
      frameId: 2,
      fieldId: 'f1',
    })
    // No website goes with it: the background takes it from the frame
    expect(sent('generateUsername')[0]).not.toHaveProperty('website')

    handlers.fill = () => undefined
    rows()[0]!.click()
    await vi.waitFor(() => expect(sent('fill')).toHaveLength(1))
    expect(sent('fill')[0]).toMatchObject({
      tabId: 4,
      frameId: 2,
      fieldId: 'f1',
      token: 'tok',
      newUsername: 'jolly-otter',
    })
    expect(channel.permit).toHaveBeenCalled()
    await vi.waitFor(() => expect(channel.close).toHaveBeenCalledWith(true))
  })

  it('is made again from "Make another"', async () => {
    let n = 0
    handlers.generateUsername = () => ({ value: `word-${(n += 1)}` })
    await openScreen()
    await vi.waitFor(() => expect(rows()[0]?.textContent).toContain('word-1'))
    buttonWith(message('username_menuAgain')).click()
    await vi.waitFor(() => expect(rows()[0]?.textContent).toContain('word-2'))
    expect(sent('fill')).toHaveLength(0)
  })

  it('says why in words when it cannot be made', async () => {
    handlers.usernameSettings = () => settingsOf({ type: 'plus' })
    handlers.generateUsername = () => {
      throw new Error('username_noBaseAddress')
    }
    await openScreen()
    await vi.waitFor(() =>
      expect(shown()).toContain(message('username_error_username_noBaseAddress')),
    )
    expect(rows()).toHaveLength(0)
  })

  it('does not fill when the click gate says the click was not the person’s', async () => {
    handlers.generateUsername = () => ({ value: 'jolly-otter' })
    channel.permit.mockResolvedValue({ ok: false, why: 'covered' })
    await openScreen()
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    rows()[0]!.click()
    await vi.waitFor(() => expect(shown()).toContain(message('menu_gate_covered')))
    expect(sent('fill')).toHaveLength(0)
    expect(channel.close).not.toHaveBeenCalled()
  })
})

describe('an alias', () => {
  const alias = () => settingsOf({ type: 'forwarded', forwarder: 'simplelogin' })

  it('is made only by a click the gate lets count, and shows its service', async () => {
    handlers.usernameSettings = alias
    handlers.generateUsername = () => ({ value: 'quiet@simplelogin.com', via: 'SimpleLogin' })
    await openScreen()
    await vi.waitFor(() =>
      expect(buttonWith(message('username_menuCreate', ['SimpleLogin']))).toBeDefined(),
    )
    await flush()
    // Opening the screen makes none: each one is an alias at the service
    expect(sent('generateUsername')).toHaveLength(0)

    channel.permit.mockResolvedValueOnce({ ok: false, why: 'wait' })
    buttonWith(message('username_menuCreate', ['SimpleLogin'])).click()
    await vi.waitFor(() => expect(shown()).toContain(message('menu_gate_wait')))
    expect(sent('generateUsername')).toHaveLength(0)

    buttonWith(message('username_menuCreate', ['SimpleLogin'])).click()
    await vi.waitFor(() => expect(rows()).toHaveLength(1))
    expect(rows()[0]!.textContent).toContain('quiet@simplelogin.com')
    expect(rows()[0]!.textContent).toContain(message('username_via', ['SimpleLogin']))
    expect(contains).toHaveBeenCalledWith({ origins: ['https://app.simplelogin.io/*'] })
  })

  it('is not asked for before the browser allows the service’s address', async () => {
    handlers.usernameSettings = alias
    handlers.generateUsername = () => ({ value: 'never@simplelogin.com' })
    contains.mockResolvedValue(false)
    await openScreen()
    await vi.waitFor(() =>
      expect(buttonWith(message('username_menuCreate', ['SimpleLogin']))).toBeDefined(),
    )
    buttonWith(message('username_menuCreate', ['SimpleLogin'])).click()
    await vi.waitFor(() =>
      expect(shown()).toContain(message('username_menuNeedsAccess', ['SimpleLogin'])),
    )
    expect(sent('generateUsername')).toHaveLength(0)
  })

  it('words the service’s refusal', async () => {
    handlers.usernameSettings = () => settingsOf({ type: 'forwarded', forwarder: 'relay' })
    handlers.generateUsername = () => {
      throw new Error('forwarder_rateLimited')
    }
    await openScreen()
    await vi.waitFor(() =>
      expect(buttonWith(message('username_menuCreate', ['Firefox Relay']))).toBeDefined(),
    )
    buttonWith(message('username_menuCreate', ['Firefox Relay'])).click()
    await vi.waitFor(() =>
      expect(shown()).toContain(message('username_error_forwarder_rateLimited')),
    )
  })

  it('shows the menu’s own words for a failure it does not know', async () => {
    handlers.usernameSettings = () => {
      throw new Error('locked')
    }
    await openScreen()
    await vi.waitFor(() => expect(shown()).toContain(message('menu_fill_failed')))
  })
})
