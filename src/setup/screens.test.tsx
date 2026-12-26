// @vitest-environment jsdom
// The setup tab rendered over a mocked `ask`: the steps of the specs, as a person goes through them.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { ask } from './send'
import { flushFrames, frameStubs, makeGetMessage } from './testkit'

vi.mock('./send', () => ({ ask: vi.fn() }))

const root = join(import.meta.dirname, '..', '..')
const read = (file: string): Record<string, string> =>
  JSON.parse(readFileSync(join(root, file), 'utf8')) as Record<string, string>
const messages = {
  // The account's own screens are the setup tab's too
  ...read('locales/parts/account.en.json'),
  ...read('locales/parts/setup.en.json'),
  ...read('locales/parts/signin.en.json'),
  ...read('locales/parts/safari.en.json'),
  ...read('locales/app/en.json'),
}

type Handler = (args: Record<string, unknown>) => unknown
let handlers: Record<string, Handler>
let container: HTMLElement
let request: ReturnType<typeof vi.fn>
let createTab: ReturnType<typeof vi.fn>

const existing = { exists: true, unlocked: true, wrongPasswords: 0 }

/** The estimator's answer, by length alone: enough for the screens to tell a weak password from a strong one. */
const scoreOf = (password: string): number =>
  password === ''
    ? 0
    : password.length < 6
      ? 1
      : password.length < 10
        ? 2
        : password.length < 12
          ? 3
          : 4

beforeEach(() => {
  handlers = {
    popup: () => ({ state: existing }),
    allSitesGranted: () => false,
    passwordStrength: (args) => ({ score: scoreOf(String(args.password)), guessesLog10: 3 }),
  }
  vi.mocked(ask).mockReset()
  vi.mocked(ask).mockImplementation(((kind: string, args?: Record<string, unknown>) => {
    const handler = handlers[kind]
    if (handler === undefined) throw new Error(`unexpected ask ${kind}`)
    // As `ask` is: a refusal is a rejected promise, never a throw of the call
    try {
      return Promise.resolve(handler(args ?? {}))
    } catch (error) {
      return Promise.reject(error)
    }
  }) as never)
  request = vi.fn(() => Promise.resolve(true))
  createTab = vi.fn()
  vi.stubGlobal('chrome', {
    i18n: { getMessage: makeGetMessage(messages), getUILanguage: () => 'en' },
    permissions: { request },
    tabs: { create: createTab },
    action: { openPopup: vi.fn(() => Promise.resolve()) },
    // The browser's sign-in window, which SSO and a passkey go through (Safari has none: see the Safari test below)
    identity: {
      launchWebAuthFlow: vi.fn(),
      getRedirectURL: () => 'https://kemlockid.chromiumapp.org/',
    },
  })
  for (const [name, value] of Object.entries(frameStubs())) vi.stubGlobal(name, value)
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(async () => {
  vi.useRealTimers()
  // Unmounted inside act so the effects' cleanups run now, then the pending frames are waited out: no timer outlives the test
  await act(() => {
    render(null, container)
  })
  await flushFrames()
  container.remove()
  window.history.replaceState(null, '', '#')
  vi.unstubAllGlobals()
})

const settle = () =>
  act(async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve()
  })

const open = async () => {
  // Rendered inside act so Preact's effects (App's boot, the heading's focus) run now, not on the
  // next animation frame or its 100 ms fallback timer
  await act(() => {
    render(<App />, container)
  })
  await settle()
}

const heading = () => container.querySelector('h1')?.textContent
const text = () => container.textContent ?? ''

const button = (label: string): HTMLButtonElement => {
  const found = [...container.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').trim().startsWith(label),
  )
  if (found === undefined) throw new Error(`no button "${label}" in: ${text()}`)
  return found
}

const field = (label: string): HTMLInputElement => {
  const found = [...container.querySelectorAll('label')].find(
    (l) => l.htmlFor !== '' && l.textContent === label,
  )
  const input = found === undefined ? null : document.getElementById(found.htmlFor)
  if (input === null) throw new Error(`no field "${label}" in: ${text()}`)
  return input as HTMLInputElement
}

const radio = (label: string): HTMLInputElement => {
  const found = [...container.querySelectorAll('label.radio')].find((l) =>
    (l.textContent ?? '').includes(label),
  )
  const input = found?.querySelector('input')
  if (input === null || input === undefined) throw new Error(`no choice "${label}" in: ${text()}`)
  return input
}

const type = async (label: string, value: string) => {
  const input = field(label)
  await act(() => {
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  // The score of what was typed comes from the core, through the background
  await settle()
}

const click = async (label: string) => {
  const target = button(label)
  await act(() => {
    target.click()
  })
  await settle()
}

const pick = async (label: string) => {
  const target = radio(label)
  await act(() => {
    target.click()
  })
  await settle()
}

/** From the place step to the sign-in form of `place`, at the address typed. */
const toForm = async (place: 'Klavidor Server' | 'WebDAV folder', address: string) => {
  handlers.checkServer = () => ({ ok: true })
  await click(place)
  await type(place === 'WebDAV folder' ? 'Folder address' : 'Server address', address)
  await click('Continue')
  await click('Allow access to')
}

const second = (methods: string[], unsupported: string[] = []) => ({
  step: 'second',
  methods,
  unsupported,
})

describe('first run', () => {
  it('asks for the browser password twice, then offers the places, Klavidor Server first', async () => {
    handlers.popup = () => ({ state: { exists: false, unlocked: false, wrongPasswords: 0 } })
    handlers.createVault = () => undefined
    await open()
    expect(heading()).toBe('A password for this browser')
    expect(document.activeElement).toBe(container.querySelector('h1'))
    expect(text()).toContain('Step 1 of 4')

    await type('Browser password', 'Abcdefghijk1')
    await type('Type it again', 'Abcdefghijk2')
    expect(text()).toContain("The passwords don't match")
    expect(button('Create the vault').disabled).toBe(true)

    await type('Type it again', 'Abcdefghijk1')
    expect(text()).toContain('The passwords match')
    expect(button('Create the vault').disabled).toBe(false)

    await click('Create the vault')
    expect(vi.mocked(ask)).toHaveBeenCalledWith('createVault', { password: 'Abcdefghijk1' })
    expect(heading()).toBe('Where does your phone sync?')
    const choices = [...container.querySelectorAll('.choice-title')].map((e) => e.textContent)
    expect(choices).toEqual(['Klavidor Server', 'WebDAV folder'])
    expect(text()).toContain('Settings › Sync')
  })

  it('does not make a vault from a weak password', async () => {
    handlers.popup = () => ({ state: { exists: false, unlocked: false, wrongPasswords: 0 } })
    await open()
    await type('Browser password', 'abc')
    await type('Type it again', 'abc')
    expect(button('Create the vault').disabled).toBe(true)
    expect(container.querySelector('.level-name')?.textContent).toBe('Weak')
  })
})

describe('the address and the access step', () => {
  it('refuses http, says only https, and asks for nothing', async () => {
    await open()
    await click('Klavidor Server')
    await type('Server address', 'http://vault.example')
    await click('Continue')
    expect(heading()).toBe('Address of Klavidor Server')
    expect(text()).toContain('Use an https:// address.')
    expect(request).not.toHaveBeenCalled()
  })

  it('asks the browser for the address before checking the server, and stays when refused', async () => {
    handlers.checkServer = () => ({ ok: true })
    request.mockResolvedValue(false)
    await open()
    await click('Klavidor Server')
    await type('Server address', 'https://vault.riverstudio.co')
    await click('Continue')
    expect(heading()).toBe('Allow access to vault.riverstudio.co')

    await click('Allow access to')
    expect(request).toHaveBeenCalledWith({ origins: ['https://vault.riverstudio.co/*'] })
    expect(heading()).toBe('Allow access to vault.riverstudio.co')
    expect(text()).toContain('Sync needs access to vault.riverstudio.co')
    expect(vi.mocked(ask)).not.toHaveBeenCalledWith('checkServer', expect.anything())

    request.mockResolvedValue(true)
    await click('Ask again')
    expect(heading()).toBe('Sign in to Klavidor Server')
    expect(vi.mocked(ask)).toHaveBeenCalledWith('checkServer', {
      server: 'https://vault.riverstudio.co',
    })
    expect(request.mock.invocationCallOrder[1]).toBeLessThan(
      vi.mocked(ask).mock.invocationCallOrder.at(-1)!,
    )
  })

  it('stops at the address when the server is not a Klavidor Server, before any password', async () => {
    handlers.checkServer = () => ({ ok: false, problem: 'kemlockAddress' })
    await open()
    await click('Klavidor Server')
    await type('Server address', 'https://other.example')
    await click('Continue')
    await click('Allow access to')
    expect(heading()).toBe('Address of Klavidor Server')
    expect(text()).toContain('No Klavidor Server answers at that address.')
    expect(container.querySelector('input[type=password]')).toBeNull()
  })
})

describe('WebDAV', () => {
  it('joins with the passphrase typed on the form, and asks it again when it is wrong', async () => {
    await open()
    await toForm('WebDAV folder', 'https://dav.example/kemlock')
    expect(vi.mocked(ask)).not.toHaveBeenCalledWith('checkServer', expect.anything())
    expect(heading()).toBe('Sign in to the folder')

    handlers.signInWebdav = () => ({ step: 'passphrase' })
    handlers.answerStep = () => ({ step: 'error', problem: 'key' })
    await type('Username', 'me')
    await type('Password (or app password)', 'pw')
    await type('Sync passphrase', 'secret')
    await click('Sign in')
    expect(vi.mocked(ask)).toHaveBeenCalledWith('signInWebdav', {
      folder: 'https://dav.example/kemlock',
      username: 'me',
      password: 'pw',
    })
    expect(vi.mocked(ask)).toHaveBeenCalledWith('answerStep', {
      answer: { step: 'passphrase', passphrase: 'secret' },
    })
    expect(heading()).toBe("The folder's sync passphrase")
    expect(text()).toContain('That passphrase doesn’t open the sync file in this folder.')
    expect(text()).toContain('Nothing was stored.')

    handlers.answerStep = () => ({ step: 'firstSync', adds: 9, removes: 0 })
    await type('Sync passphrase', 'right')
    await click('Continue')
    expect(heading()).toBe('The first sync')
    expect(text()).toContain('items come to this browser')
    expect(text()).not.toContain('Logins aren')

    handlers.answerStep = () => ({
      step: 'done',
      status: { place: 'webdav', server: 'https://dav.example/kemlock', running: false },
    })
    await click('Start syncing')
    expect(heading()).toBe('Klavidor is ready')
    expect(text()).toContain('Pin Klavidor')
  })
})

describe('Klavidor Server', () => {
  it('keeps nothing of an approval until every hidden group of the fingerprint is typed', async () => {
    await open()
    await toForm('Klavidor Server', 'https://km.example')
    handlers.signInKemlock = () => ({
      step: 'compare',
      fingerprint: '11111 ..... 33333 ..... 55555 66666 77777 88888 ..... 00000 ..... 67890',
      asked: [2, 4, 9, 11],
    })
    await type('Email', 'me@km.example')
    await type('Master password', 'pw')
    await click('Sign in')
    expect(heading()).toBe('Compare the fingerprint')
    expect(container.textContent).toContain('33333 ..... 55555')
    expect(container.textContent).toContain(
      'Type these groups from your other device: 2, 4, 9, 11.',
    )

    handlers.answerStep = () => ({ step: 'firstSync', adds: 4, removes: 0 })
    await type('Group 2', '22222')
    await type('Group 4', '44444')
    await type('Group 9', '99999')
    await type('Group 11', '12345')
    await click('They match')
    expect(vi.mocked(ask)).toHaveBeenCalledWith('answerStep', {
      answer: { step: 'compare', groups: ['22222', '44444', '99999', '12345'] },
    })
  })

  it('says what stopped a password sign-in, in words about this server', async () => {
    await open()
    await toForm('Klavidor Server', 'https://km.example')
    await type('Email', 'me@km.example')
    const said = async (problem: string) => {
      handlers.signInKemlock = () => ({ step: 'error', problem })
      await type('Master password', 'pw')
      await click('Sign in')
      return container.querySelector('.problem')?.textContent
    }
    expect(await said('wrongPassword')).toBe('The email or password is wrong.')
    expect(await said('accountDisabled')).toContain('This account is disabled.')
    // The app's words for it speak of Vaultwarden
    expect(await said('unsupported')).toContain("This server doesn't support this step yet.")
  })

  it('accepts a server’s new identity only on a second press', async () => {
    await open()
    await toForm('Klavidor Server', 'https://km.example')
    handlers.signInKemlock = () => ({ step: 'error', problem: 'serverIdentity' })
    handlers.forgetServerIdentity = () => undefined
    await type('Email', 'me@km.example')
    await type('Master password', 'pw')
    await click('Sign in')
    expect(text()).toContain('shows another identity')

    await click('Accept the new identity…')
    expect(vi.mocked(ask)).not.toHaveBeenCalledWith('forgetServerIdentity', expect.anything())
    await click('Yes, the server was set up again')
    expect(vi.mocked(ask)).toHaveBeenCalledWith('forgetServerIdentity', {
      server: 'https://km.example',
    })
    expect(text()).toContain('Sign in again')
    expect(text()).not.toContain('shows another identity')
  })

  it('asks what becomes of shared items never sent before leaving the account', async () => {
    await open()
    await toForm('Klavidor Server', 'https://km.example')
    handlers.signInKemlock = () => ({
      step: 'unsent',
      spaces: [{ id: 's1', name: 'Team', count: 2, cannotKeep: 1 }],
    })
    await type('Email', 'me@km.example')
    await type('Master password', 'pw')
    await click('Sign in')
    expect(heading()).toBe("Some shared items haven't been sent")
    expect(text()).toContain('Team')
    expect(text()).toContain('2 items')
    expect(text()).toContain("1 of them can't be kept")

    handlers.answerStep = () => ({
      step: 'done',
      status: { place: 'kemlock', server: 'https://km.example', running: false },
    })
    await click('Keep them in my vault and go on')
    expect(vi.mocked(ask)).toHaveBeenCalledWith('answerStep', {
      answer: { step: 'unsent', choice: 'keep' },
    })
    expect(heading()).toBe('Klavidor is ready')
  })

  it('shows the five words and polls the approval every two seconds until it is approved', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    await open()
    await toForm('Klavidor Server', 'https://km.example')
    expect(heading()).toBe('Sign in to Klavidor Server')

    const approval = {
      step: 'approval',
      phrase: ['maple', 'river', 'stone', 'quiet', 'ember'],
      requestId: 'r1',
    }
    handlers.signInKemlock = () => approval
    await type('Email', 'me@km.example')
    await type('Master password', 'pw')
    await click('Sign in')
    expect(vi.mocked(ask)).toHaveBeenCalledWith('signInKemlock', {
      server: 'https://km.example',
      email: 'me@km.example',
      password: 'pw',
    })
    expect(heading()).toBe('Approve this browser')
    expect([...container.querySelectorAll('.words .word')].map((e) => e.textContent)).toEqual([
      'maple',
      'river',
      'stone',
      'quiet',
      'ember',
    ])
    expect(vi.mocked(ask)).not.toHaveBeenCalledWith('answerStep', expect.anything())

    let polls = 0
    handlers.answerStep = () =>
      ++polls < 2 ? approval : { step: 'firstSync', adds: 4, removes: 0 }
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })
    await settle()
    expect(vi.mocked(ask)).toHaveBeenCalledWith('answerStep', {
      answer: { step: 'approval', requestId: 'r1' },
    })
    expect(polls).toBe(1)
    expect(heading()).toBe('Approve this browser')

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })
    await settle()
    expect(polls).toBe(2)
    expect(heading()).toBe('The first sync')

    // Going on from a waiting step to another leaves nothing to cancel
    expect(vi.mocked(ask)).not.toHaveBeenCalledWith('cancelSignIn')

    // Leaving the step stops the polling
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10000)
    })
    expect(polls).toBe(2)
  })

  it('asks the master password when no device can approve', async () => {
    await open()
    await toForm('Klavidor Server', 'https://km.example')
    handlers.signInKemlock = () => ({ step: 'masterPassword' })
    await type('Email', 'me@km.example')
    await type('Master password', 'pw')
    await click('Sign in')
    expect(heading()).toBe("Open your account's key")
    handlers.answerStep = () => ({ step: 'firstSync', adds: 1, removes: 0 })
    await type('Master password', 'pw2')
    await click('Continue')
    expect(vi.mocked(ask)).toHaveBeenCalledWith('answerStep', {
      answer: { step: 'masterPassword', password: 'pw2' },
    })
    expect(heading()).toBe('The first sync')
  })
})

describe('Klavidor Server, by SSO or a passkey', () => {
  const toKemlockForm = async () => {
    await open()
    await toForm('Klavidor Server', 'https://km.example')
  }

  it('offers both next to the email and master password, only for Klavidor Server', async () => {
    await toKemlockForm()
    expect(button('Sign in with SSO')).toBeTruthy()
    expect(button('Use a passkey or security key')).toBeTruthy()
    expect(button('Sign in')).toBeTruthy()
  })

  it('shows neither where the browser has no sign-in window (Safari), and says why', async () => {
    // Safari has no identity API: its sign-in window is what SSO and a passkey go through
    vi.stubGlobal('chrome', { ...(globalThis as { chrome: object }).chrome, identity: undefined })
    await toKemlockForm()
    expect(() => button('Sign in with SSO')).toThrow()
    expect(() => button('Use a passkey or security key')).toThrow()
    expect(button('Sign in')).toBeTruthy()
    expect(button('Create an account')).toBeTruthy()
    expect(text()).toContain("Single sign-on and passkeys aren't available in this browser.")
  })

  it('signs in with SSO and goes on to the steps after it', async () => {
    await toKemlockForm()
    handlers.signInKemlockSso = () => ({ step: 'masterPassword' })
    await click('Sign in with SSO')
    // The email is optional: nothing typed, none sent
    expect(vi.mocked(ask)).toHaveBeenCalledWith('signInKemlockSso', {
      server: 'https://km.example',
    })
    expect(vi.mocked(ask)).not.toHaveBeenCalledWith('signInKemlock', expect.anything())
    expect(heading()).toBe("Open your account's key")

    handlers.answerStep = () => ({ step: 'firstSync', adds: 3, removes: 0 })
    await type('Master password', 'pw')
    await click('Continue')
    expect(heading()).toBe('The first sync')
    handlers.answerStep = () => ({
      step: 'done',
      status: { place: 'kemlock', server: 'https://km.example', running: false },
    })
    await click('Start syncing')
    expect(heading()).toBe('Klavidor is ready')
  })

  it('sends the typed email with a passkey, and waits for the approval', async () => {
    await toKemlockForm()
    handlers.signInKemlockPasskey = () => ({
      step: 'approval',
      phrase: ['maple', 'river', 'stone', 'quiet', 'ember'],
      requestId: 'r9',
    })
    await type('Email', ' me@km.example ')
    await click('Use a passkey or security key')
    expect(vi.mocked(ask)).toHaveBeenCalledWith('signInKemlockPasskey', {
      server: 'https://km.example',
      email: 'me@km.example',
    })
    expect(heading()).toBe('Approve this browser')
  })

  it('ends the sign-in when the person goes back from a waiting step', async () => {
    await toKemlockForm()
    handlers.signInKemlockPasskey = () => ({
      step: 'approval',
      phrase: ['maple', 'river', 'stone', 'quiet', 'ember'],
      requestId: 'r9',
    })
    handlers.cancelSignIn = () => undefined
    await click('Use a passkey or security key')
    expect(vi.mocked(ask)).not.toHaveBeenCalledWith('cancelSignIn')
    await click('Cancel')
    expect(heading()).toBe('Sign in to Klavidor Server')
    expect(vi.mocked(ask)).toHaveBeenCalledWith('cancelSignIn')
  })

  it('says it is waiting for the window while it is open', async () => {
    await toKemlockForm()
    let finish: (step: unknown) => void = () => undefined
    handlers.signInKemlockSso = () => new Promise((resolve) => (finish = resolve))
    await click('Sign in with SSO')
    expect(text()).toContain('Finish signing in in the window that opened.')
    expect(button('Sign in with SSO').disabled).toBe(true)
    expect(button('Use a passkey or security key').disabled).toBe(true)
    await act(() => finish({ step: 'masterPassword' }))
    await settle()
    expect(heading()).toBe("Open your account's key")
  })

  it('names the id to add when the server does not list this extension', async () => {
    await toKemlockForm()
    handlers.signInKemlockSso = () => ({
      step: 'error',
      problem: 'ssoRedirect',
      message: 'abcdefgh',
    })
    await click('Sign in with SSO')
    expect(heading()).toBe('Sign in to Klavidor Server')
    expect(text()).toContain('KEMLOCK_BROWSER_EXTENSION_IDS')
    expect(text()).toContain('abcdefgh')
  })

  it('stays on the form with a word of its own when cancelled or it did not finish', async () => {
    await toKemlockForm()
    handlers.signInKemlockSso = () => ({ step: 'error', problem: 'cancelled' })
    await click('Sign in with SSO')
    expect(heading()).toBe('Sign in to Klavidor Server')
    expect(text()).toContain('The SSO sign-in was cancelled.')

    handlers.signInKemlockPasskey = () => ({ step: 'error', problem: 'cancelled' })
    await click('Use a passkey or security key')
    expect(text()).toContain('The passkey was not used.')

    handlers.signInKemlockPasskey = () => ({ step: 'error', problem: 'ssoFailed' })
    await click('Use a passkey or security key')
    expect(text()).toContain("The passkey page didn't give an answer.")

    handlers.signInKemlockSso = () => ({ step: 'error', problem: 'unsupported' })
    await click('Sign in with SSO')
    expect(text()).toContain("This server doesn't offer that way of signing in.")
  })

  it('shows the app words for the other problems, such as a session that ended', async () => {
    await toKemlockForm()
    handlers.signInKemlockSso = () => ({ step: 'error', problem: 'ssoRequired' })
    await click('Sign in with SSO')
    expect(heading()).toBe('Sign in to Klavidor Server')
    expect(container.querySelector('.problem')).not.toBeNull()
  })

  it('shows the failure when the background refuses', async () => {
    await toKemlockForm()
    handlers.signInKemlockPasskey = () => {
      throw new Error('boom')
    }
    await click('Use a passkey or security key')
    expect(text()).toContain('Something went wrong. Try again.')
  })
})

describe('a second step', () => {
  it('offers an email code by sending it, and remembers the browser by default', async () => {
    await open()
    await toForm('Klavidor Server', 'https://km.example')
    handlers.signInKemlock = () => second(['authenticator', 'email'], ['smartcard'])
    await type('Email', 'me@km.example')
    await type('Master password', 'pw')
    await click('Sign in')
    expect(heading()).toBe('Second step')
    expect(text()).toContain('Not available in the browser: smartcard.')

    handlers.answerStep = () => second(['authenticator', 'email'], ['smartcard'])
    await pick('Email code')
    expect(vi.mocked(ask)).toHaveBeenCalledWith('answerStep', {
      answer: { step: 'second', method: 'email', code: '', remember: true },
    })
    expect(text()).toContain('The code was sent')
    expect(button('Send it again')).toBeTruthy()

    handlers.answerStep = () => ({ step: 'masterPassword' })
    await type('Email code', '123456')
    await click('Continue')
    expect(vi.mocked(ask)).toHaveBeenCalledWith('answerStep', {
      answer: { step: 'second', method: 'email', code: '123456', remember: true },
    })
  })
})

describe('setting up again', () => {
  it('unlocks a locked vault first and counts the wrong passwords', async () => {
    handlers.popup = () => ({ state: { exists: true, unlocked: false, wrongPasswords: 2 } })
    let ok = false
    handlers.unlock = () => ({ ok, wrongPasswords: ok ? 0 : 3 })
    await open()
    expect(heading()).toBe("Unlock this browser's vault")
    expect(text()).toContain('2 wrong tries')
    await type('Browser password', 'bad')
    await click('Unlock')
    expect(text()).toContain('3 wrong tries')
    ok = true
    await type('Browser password', 'good')
    await click('Unlock')
    expect(heading()).toBe('Where does your phone sync?')
    expect(text()).toContain('Step 1 of 3')
  })

  it('asks for the password when the vault locked while the page was open, then goes on', async () => {
    let locked = true
    handlers.popup = () => ({ state: existing })
    handlers.unlock = () => {
      locked = false
      return { ok: true, wrongPasswords: 0 }
    }
    const refuse = () => {
      if (locked) throw Object.assign(new Error('locked'), { code: 'locked' })
    }
    await open()
    await click('Klavidor Server')
    await type('Server address', 'vault.example')
    await click('Continue')
    handlers.checkServer = () => {
      refuse()
      return { ok: true }
    }
    await click('Allow access to')
    expect(heading()).toBe("Unlock this browser's vault")
    expect(text()).not.toContain('Something went wrong')

    await type('Browser password', 'good')
    await click('Unlock')
    expect(heading()).toBe('Allow access to vault.example')
    await click('Allow access to')
    expect(heading()).toBe('Sign in to Klavidor Server')

    // The same at the sign-in itself
    locked = true
    handlers.signInKemlockPasskey = () => {
      refuse()
      return { step: 'error', problem: 'cancelled' }
    }
    await click('Use a passkey')
    expect(heading()).toBe("Unlock this browser's vault")
    await type('Browser password', 'good')
    await click('Unlock')
    expect(heading()).toBe('Sign in to Klavidor Server')
  })

  it('removes Klavidor from the browser after a confirmation, then offers setup again', async () => {
    window.history.replaceState(null, '', '#remove')
    handlers.removeVault = () => undefined
    await open()
    expect(heading()).toBe('Remove Klavidor from this browser?')
    expect(vi.mocked(ask)).not.toHaveBeenCalled()
    expect(text()).toContain("Your phone and your sync place aren't touched")

    await click('Remove Klavidor from this browser')
    expect(vi.mocked(ask)).toHaveBeenCalledWith('removeVault')
    expect(heading()).toBe('Klavidor was removed from this browser')
    await click('Set up again')
    expect(heading()).toBe('A password for this browser')
  })
})

describe('the last step and access to all sites', () => {
  /** From the place step, for a vault that exists, to the end of setup with no sync. */
  const toEnd = async () => {
    await open()
    await click('Not now')
    expect(heading()).toBe('Klavidor is ready')
  }

  it('asks for all sites from the button’s own click, and says when it was given', async () => {
    await toEnd()
    expect(text()).toContain('Fill on every site')
    expect(request).not.toHaveBeenCalled()
    await click('Allow on all sites')
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith({ origins: ['<all_urls>'] })
    expect(text()).toContain('Klavidor can now offer your logins on every site.')
    expect(text()).not.toContain('Allow on all sites')
    // The background is told, to register the script where the browser doesn't say
    expect(vi.mocked(ask).mock.calls.filter(([kind]) => kind === 'allSitesGranted')).toHaveLength(2)
    expect(button('Open Klavidor')).toBeDefined()
  })

  it('finishes all the same when access is refused, and can be asked again', async () => {
    await toEnd()
    request.mockImplementation(() => Promise.resolve(false))
    await click('Allow on all sites')
    expect(text()).toContain('Access to all sites wasn’t given.')
    expect(button('Open Klavidor')).toBeDefined()
    expect(button('Close this tab')).toBeDefined()
    request.mockImplementation(() => Promise.resolve(true))
    await click('Allow on all sites')
    expect(text()).toContain('Klavidor can now offer your logins on every site.')
  })

  it('treats a prompt that fails as a refusal', async () => {
    await toEnd()
    request.mockImplementation(() => Promise.reject(new Error('no gesture')))
    await click('Allow on all sites')
    expect(text()).toContain('Access to all sites wasn’t given.')
  })

  it('can be left for later, and asks nothing', async () => {
    await toEnd()
    await click('Not now')
    expect(text()).not.toContain('Fill on every site')
    expect(request).not.toHaveBeenCalled()
    expect(button('Open Klavidor')).toBeDefined()
  })

  it('does not ask for what the browser already gave', async () => {
    handlers.allSitesGranted = () => true
    await toEnd()
    expect(text()).not.toContain('Fill on every site')
    expect(text()).not.toContain('Allow on all sites')
  })

  it('asks when the background cannot say what is held', async () => {
    handlers.allSitesGranted = () => {
      throw new Error('unsupported')
    }
    await toEnd()
    expect(text()).toContain('Allow on all sites')
  })
})

describe('a sign-in the background forgot', () => {
  const forgotten = () => {
    throw Object.assign(new Error('invalid'), { code: 'invalid' })
  }
  const toMasterPassword = async () => {
    await open()
    await toForm('Klavidor Server', 'https://km.example')
    handlers.signInKemlock = () => ({ step: 'masterPassword' })
    await type('Email', 'me@km.example')
    await type('Master password', 'pw')
    await click('Sign in')
  }

  it('goes back to the form and says to sign in again', async () => {
    await toMasterPassword()
    handlers.answerStep = forgotten
    await type('Master password', 'pw')
    await click('Continue')
    expect(heading()).toBe('Sign in to Klavidor Server')
    expect(text()).toContain('The sign-in was interrupted. Sign in again.')
  })

  it('still cancels the first sync', async () => {
    await toMasterPassword()
    handlers.answerStep = () => ({ step: 'firstSync', adds: 1, removes: 0 })
    await type('Master password', 'pw')
    await click('Continue')
    handlers.answerStep = forgotten
    await click('Not now')
    expect(heading()).toBe('Where does your phone sync?')
  })
})
