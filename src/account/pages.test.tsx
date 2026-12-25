// @vitest-environment jsdom
// The account page's panels rendered over a mocked `account`: what a person sees and presses, and what the page then asks of the core.
import type * as SendModule from './send'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  FakeAccount,
  fakeFingerprint,
  fakePassword,
  fakeProof,
} from '../background/core/fake-account'
import type { AccountRequest } from '../shared/account'
import { ToastProvider } from '../shared/ui/components'
import { lockChannel, type LockChannel } from '../shared/vault-lock-testing'
import { flushFrames, frameStubs, makeGetMessage } from '../setup/testkit'
import { App } from './App'
import { account, AccountError } from './send'

vi.mock('./send', async (original) => ({
  ...(await original<typeof SendModule>()),
  account: vi.fn(),
}))

const root = join(import.meta.dirname, '..', '..')
const read = (file: string): Record<string, string> =>
  JSON.parse(readFileSync(join(root, file), 'utf8')) as Record<string, string>
const messages = { ...read('locales/parts/account.en.json'), ...read('locales/app/en.json') }

let fake: FakeAccount
let container: HTMLElement
let asked: AccountRequest[]
let failure: string | undefined
let profileGate: Promise<void> | undefined
let channel: LockChannel

beforeEach(() => {
  fake = new FakeAccount(() => Date.now())
  asked = []
  failure = undefined
  profileGate = undefined
  vi.mocked(account).mockReset()
  vi.mocked(account).mockImplementation(((op: string, args?: object) => {
    const request = { op, ...(args ?? {}) } as AccountRequest
    asked.push(request)
    if (failure !== undefined) return Promise.reject(new AccountError(failure))
    const gate = op === 'profile' ? profileGate : undefined
    return (gate ?? Promise.resolve())
      .then(() => fake.call(request))
      .catch((error: Error) => Promise.reject(new AccountError(error.message)))
  }) as never)
  channel = lockChannel('kemlockid')
  vi.stubGlobal('chrome', {
    i18n: { getMessage: makeGetMessage(messages), getUILanguage: () => 'en' },
    tabs: { create: vi.fn() },
    runtime: channel.runtime,
  })
  vi.stubGlobal('print', vi.fn())
  for (const [name, value] of Object.entries(frameStubs())) vi.stubGlobal(name, value)
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(async () => {
  vi.useRealTimers()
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

const open = async (hash = '') => {
  window.history.replaceState(null, '', `#${hash}`)
  await act(() => {
    render(
      <ToastProvider>
        <App />
      </ToastProvider>,
      container,
    )
  })
  await settle()
}

const text = () => container.textContent ?? ''

const button = (label: string): HTMLButtonElement => {
  const found = [...container.querySelectorAll('button')].find((b) =>
    (b.textContent ?? '').trim().startsWith(label),
  )
  if (found === undefined) throw new Error(`no button "${label}" in: ${text()}`)
  return found
}

const click = async (label: string) => {
  await act(() => {
    button(label).click()
  })
  await settle()
}

const type = async (label: string, value: string) => {
  const found = [...container.querySelectorAll('label')].find(
    (l) => l.htmlFor !== '' && (l.textContent ?? '').startsWith(label),
  )
  const input = found === undefined ? null : document.getElementById(found.htmlFor)
  if (input === null) throw new Error(`no field "${label}" in: ${text()}`)
  await act(() => {
    ;(input as HTMLInputElement).value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

/** Types into the last field whose label starts with [label]: the proof's, when the panel's own field has the same word. */
const typeLast = async (label: string, value: string) => {
  const found = [...container.querySelectorAll('label')].filter(
    (l) => l.htmlFor !== '' && (l.textContent ?? '').startsWith(label),
  )
  const last = found.at(-1)
  const input = last === undefined ? null : document.getElementById(last.htmlFor)
  if (input === null) throw new Error(`no field "${label}" in: ${text()}`)
  await act(() => {
    ;(input as HTMLInputElement).value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const sentOps = () => asked.map((request) => request.op)

/** Presses the last button that starts with [label]: the panel's own, when the row that opened it has the same word. */
const clickLast = async (label: string) => {
  const found = [...container.querySelectorAll('button')].filter((b) =>
    (b.textContent ?? '').trim().startsWith(label),
  )
  const last = found.at(-1)
  if (last === undefined) throw new Error(`no button "${label}" in: ${text()}`)
  await act(() => {
    last.click()
  })
  await settle()
}

/** Closes the page and opens it again, so what it loaded is read afresh. */
const reopen = async (hash = '') => {
  await act(() => {
    render(null, container)
  })
  await open(hash)
}

describe('the approvals', () => {
  it('say none are waiting', async () => {
    await open('approvals')
    expect(text()).toContain('No device is waiting')
  })

  it('show the five words and approve or deny the request', async () => {
    fake.addApproval({ id: 'r1', deviceName: 'Klavidor · Firefox' })
    await open('approvals')
    expect(text()).toContain('Klavidor · Firefox')
    for (const word of ['badge', 'fresh', 'jolly', 'moss', 'quartz']) expect(text()).toContain(word)
    await click('Approve')
    expect(asked.at(-2)).toEqual({ op: 'approve', id: 'r1' })
    expect(fake.state.approvals).toEqual([])
  })

  it('cannot approve a request whose words differ from the ones worked out here', async () => {
    fake.addApproval({ id: 'r1', agrees: false })
    await open('approvals')
    expect(text()).toContain("The server's words don't match")
    expect(button('Approve').disabled).toBe(true)
    await click('Deny')
    expect(asked.some((request) => request.op === 'deny')).toBe(true)
  })

  it('cannot approve a request that has no key', async () => {
    fake.addApproval({ id: 'r1', phrase: null, canApprove: false })
    await open('approvals')
    expect(text()).toContain('carries no key')
    expect(button('Approve').disabled).toBe(true)
  })
})

describe('the devices', () => {
  it('keep the name each signed in with, from before the rename or after it', async () => {
    fake.state.devices = fake.state.devices.map((d) =>
      d.current ? d : { ...d, name: 'Kemlock · Firefox' },
    )
    await open('devices')
    expect(text()).toContain('Klavidor · Chrome')
    expect(text()).toContain('Kemlock · Firefox')
  })

  it('are listed, and another one is signed out after a question', async () => {
    await open('devices')
    expect(text()).toContain('Klavidor · Chrome')
    expect(text()).toContain('This browser')
    expect(text()).toContain('Klavidor on Pixel 9')
    // This browser has no Sign out of its own
    expect(
      [...container.querySelectorAll('button')].filter((b) => b.textContent === 'Sign out'),
    ).toHaveLength(1)
    await click('Sign out')
    expect(text()).toContain('Sign out Klavidor on Pixel 9?')
    expect(sentOps()).not.toContain('signOutDevice')
    const confirm = [...container.querySelectorAll('.confirm button')].find(
      (b) => b.textContent === 'Sign out',
    ) as HTMLButtonElement
    await act(() => {
      confirm.click()
    })
    await settle()
    expect(asked).toContainEqual({ op: 'signOutDevice', deviceId: 'device-phone' })
    expect(container.querySelectorAll('.item')).toHaveLength(1)
  })
})

describe('emergency access', () => {
  it('names a contact, and confirms them only after the fingerprint is shown', async () => {
    await open('emergency')
    await click('Add a contact')
    await type('Their email', 'ada@example.com')
    await click('Send the invitation')
    expect(asked).toContainEqual({
      op: 'emergencyInvite',
      email: 'ada@example.com',
      kind: 'view',
      waitDays: 7,
    })
    expect(text()).toContain('ada@example.com')
    // The contact accepts (the fake is one account on both sides)
    const [grant] = fake.state.trusted
    await fake.call({ op: 'emergencyStep', id: grant!.grant.id, step: 'accept' })
    await reopen('emergency')
    expect(text()).toContain('Needs confirming')
    await click('Confirm')
    expect(text()).toContain(fakeFingerprint('ada@example.com'))
    expect(sentOps()).not.toContain('emergencyConfirm')
    await click('The numbers match')
    expect(asked).toContainEqual({
      op: 'emergencyConfirm',
      id: grant!.grant.id,
      fingerprint: fakeFingerprint('ada@example.com'),
    })
    expect(fake.state.trusted[0]!.grant.state).toBe('confirmed')
  })

  it('approves before the wait ends only after saying what it gives, with a fresh proof', async () => {
    const view = {
      grant: {
        id: 'g1',
        grantorId: 'me',
        granteeEmail: 'ada@example.com',
        granteeId: 'ada',
        kind: 'view' as const,
        waitDays: 7,
        state: 'recovery-initiated' as const,
        recoveryInitiatedAt: new Date().toISOString(),
        dueAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
        createdAt: new Date().toISOString(),
      },
      grantorEmail: null,
      hasKeys: true,
    }
    fake.state.trusted.push(view)
    await open('emergency')
    expect(text()).toContain('Asked for access')
    expect(text()).toContain('3 d left')
    await click('Approve')
    expect(text()).toContain('gets access to your vault at once')
    expect(sentOps()).not.toContain('emergencyStep')
    await type('Master password', fakePassword)
    await click('Approve now')
    expect(asked).toContainEqual({
      op: 'emergencyStep',
      id: 'g1',
      step: 'approve',
      password: fakePassword,
    })
    expect(fake.state.trusted[0]!.grant.state).toBe('approved')
  })

  it('tells a contact that an ended wait still needs a warning to reach the owner', async () => {
    const view = {
      grant: {
        id: 'g3',
        grantorId: 'ben',
        granteeEmail: 'me@example.com',
        granteeId: 'me',
        kind: 'view' as const,
        waitDays: 1,
        state: 'recovery-initiated' as const,
        recoveryInitiatedAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
        dueAt: new Date(Date.now() - 86_400_000).toISOString(),
        ownerTold: false,
        createdAt: new Date().toISOString(),
      },
      grantorEmail: 'ben@example.com',
      hasKeys: false,
    }
    fake.state.grantors.push(view)
    await open('emergency')
    expect(text()).toContain('Access opens a day after a warning has reached the owner.')
    view.grant.ownerTold = true
    await reopen('emergency')
    expect(text()).not.toContain('a day after a warning has reached')
    expect(text()).toContain('can be approved from')
  })

  it('lets a contact accept, ask, and fetch the key, and says whether it opens', async () => {
    fake.state.grantors.push({
      grant: {
        id: 'g2',
        grantorId: 'ben',
        granteeEmail: 'me@example.com',
        granteeId: 'me',
        kind: 'view',
        waitDays: 1,
        state: 'invited',
        recoveryInitiatedAt: null,
        dueAt: null,
        createdAt: new Date().toISOString(),
      },
      grantorEmail: 'ben@example.com',
      hasKeys: false,
    })
    await open('emergency')
    expect(text()).toContain('ben@example.com')
    await click('Accept')
    // A grant is confirmed by the grantor, who is the other account: the fake walks it on
    const grant = fake.state.grantors[0]!.grant
    grant.state = 'approved'
    await reopen('emergency')
    await click('Get the key')
    expect(asked).toContainEqual({ op: 'emergencyKey', id: 'g2' })
    expect(text()).toContain("ben@example.com's key was released")
    expect(text()).toContain('Open the web vault')
  })
})

describe('the account’s own fingerprint', () => {
  it('numbers the twelve groups, which the device being approved asks for by number', async () => {
    await open('approvals')
    const groups = [...container.querySelectorAll('.fingerprint.numbered li')]
    expect(groups).toHaveLength(12)
    expect(groups[11]?.textContent).toMatch(/^12 \d{5}$/)
  })
})

describe('emergency access without mail', () => {
  it('says where a contact is set up that only signed-in devices will tell of a request', async () => {
    await open('emergency')
    await click('Add a contact')
    expect(text()).not.toContain('sends no email')
    fake.state.mailConfigured = false
    await reopen('emergency')
    await click('Add a contact')
    expect(text()).toContain('Only your signed-in devices will tell you')
  })
})

describe('the Recovery Kit', () => {
  it('is made, shown once, and kept only after a piece is typed back', async () => {
    await open('recovery')
    expect(text()).toContain('no Recovery Kit')
    await click('Make a Recovery Kit')
    const pieces = [...container.querySelectorAll('.piece')].map((p) => p.textContent ?? '')
    expect(pieces).toHaveLength(3)
    expect(pieces[0]).toContain('BMCKIT1-')
    // A piece that isn't one of them is told apart before anything is sent
    await type('Type one piece back', 'BMCKIT1-NOPE')
    await click('Keep this kit')
    expect(sentOps()).not.toContain('kitKeep')
    expect(text()).toContain("isn't one of the pieces")
    await type('Type one piece back', pieces[1]!.toLowerCase())
    await click('Keep this kit')
    expect(sentOps()).toContain('kitKeep')
    expect(fake.state.kit?.current).toBe(true)
    expect(text()).toContain('Kit ')
  })

  it('is replaced only with a fresh code, which the old kit needs', async () => {
    fake.state.kit = {
      kitId: 'OLDKIT22',
      threshold: 2,
      shares: 3,
      keyVersion: 1,
      createdAt: new Date().toISOString(),
      current: true,
    }
    await open('recovery')
    await click('Make a new kit')
    const piece = (container.querySelector('.piece')?.textContent ?? '').trim()
    await type('Type one piece back', piece)
    expect(button('Keep this kit').disabled).toBe(true)
    await type('Code', 'wrong')
    await click('Keep this kit')
    expect(text()).toContain('server refused')
    await type('Code', fakeProof)
    await click('Keep this kit')
    expect(fake.state.kit?.kitId).not.toBe('OLDKIT22')
  })

  it('is printed from the tab', async () => {
    await open('recovery')
    await click('Make a Recovery Kit')
    await click('Print')
    expect(window.print).toHaveBeenCalled()
  })
})

describe('the second steps', () => {
  it('turn the authenticator app on with the secret, a code and the master password', async () => {
    await open('steps')
    await click('Set up')
    expect(text()).toContain('JBSW Y3DP EHPK 3PXP')
    await type('Code', '123456')
    // No second step is on, so the proof is the master password, which the button waits for
    expect(button('Confirm').disabled).toBe(true)
    await type('Master password', fakePassword)
    await click('Confirm')
    expect(asked).toContainEqual({ op: 'totpConfirm', code: '123456', password: fakePassword })
    expect(fake.state.methods).toEqual([{ method: 'totp', enabled: true }])
  })

  it('turn the app on beside another step with a code of that step, never the password', async () => {
    fake.state.methods.push({ method: 'email', enabled: true })
    await open('steps')
    await click('Set up')
    await type('Code', '123456')
    expect(text()).not.toContain('Use my master password instead')
    expect(text()).not.toContain('Master password')
    expect(button('Confirm').disabled).toBe(true)
    await typeLast('Code', fakeProof)
    await click('Confirm')
    expect(asked).toContainEqual({ op: 'totpConfirm', code: '123456', proof: fakeProof })
    expect(fake.state.methods.map((m) => m.method).sort()).toEqual(['email', 'totp'])
  })

  it('turn the email step on with the mailed code and the master password', async () => {
    await open('steps')
    const row = [...container.querySelectorAll('.item')].find((item) =>
      (item.textContent ?? '').includes('Emailed code'),
    )
    await act(() => {
      ;(row!.querySelector('button') as HTMLButtonElement).click()
    })
    await type('Address', 'sam@example.com')
    await click('Send the code')
    await type('Code', '654321')
    await type('Master password', fakePassword)
    await clickLast('Confirm')
    expect(asked).toContainEqual({
      op: 'emailConfirm',
      address: 'sam@example.com',
      code: '654321',
      password: fakePassword,
    })
    expect(fake.state.methods).toEqual([{ method: 'email', enabled: true }])
  })

  it('offer only a code to an account with no master password that holds a passkey', async () => {
    fake.state.hasPassword = false
    fake.state.passkeys = [
      {
        id: 'p1',
        name: 'Laptop',
        prf: true,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
      },
    ]
    await open('steps')
    await click('Set up')
    await type('Code', '123456')
    expect(text()).not.toContain('Use my master password instead')
    expect(text()).not.toContain('Master password')
    await typeLast('Code', fakeProof)
    await click('Confirm')
    expect(asked).toContainEqual({ op: 'totpConfirm', code: '123456', proof: fakeProof })
  })

  it('ask a code, not the password, of an account the core can not prove the password of', async () => {
    // A Secret Key or protocol 2 account: the core refuses its password proof with passwordProtocol
    fake.state.passwordProof = false
    await open('steps')
    await click('Set up')
    await type('Code', '123456')
    expect(text()).not.toContain('Master password')
    expect(text()).not.toContain('Use my master password instead')
    expect(button('Confirm').disabled).toBe(true)
    await typeLast('Code', fakeProof)
    await click('Confirm')
    expect(asked).toContainEqual({ op: 'totpConfirm', code: '123456', proof: fakeProof })
  })

  it('wait for the profile before a proof is asked, so a code is asked when the password can not prove', async () => {
    // The profile (it reads the account's prelogin) is slow; the account can not prove with its password
    fake.state.passwordProof = false
    let release = () => {}
    profileGate = new Promise<void>((resolve) => {
      release = resolve
    })
    await open('steps')
    expect(button('Set up').disabled).toBe(true)
    await act(async () => {
      release()
    })
    await settle()
    expect(button('Set up').disabled).toBe(false)
    await click('Set up')
    await type('Code', '123456')
    expect(text()).not.toContain('Master password')
    await typeLast('Code', fakeProof)
    expect(button('Confirm').disabled).toBe(false)
    await click('Confirm')
    expect(asked).toContainEqual({ op: 'totpConfirm', code: '123456', proof: fakeProof })
  })

  it('gate second-step setup behind a passkey on passwordless accounts', async () => {
    fake.state.hasPassword = false
    await open('steps')
    expect(text()).toContain(
      'Add a passkey before setting up a second step on an account with no master password.',
    )
    const setUps = [...container.querySelectorAll('button')].filter(
      (b) => b.textContent === 'Set up',
    ) as HTMLButtonElement[]
    expect(setUps).toHaveLength(2)
    expect(setUps.every((b) => b.disabled)).toBe(true)
    expect(button('Add a key').disabled).toBe(true)
    expect(button('Add a passkey').disabled).toBe(false)
    await click('Add a passkey')
    await type('Name of the passkey', 'Laptop')
    expect(text()).not.toContain('Master password')
    await click('Add the passkey')
    expect(asked).toContainEqual({ op: 'passkeyAdd', name: 'Laptop' })
    // Once a passkey exists, second-step setup is enabled and the notice clears
    expect(text()).not.toContain(
      'Add a passkey before setting up a second step on an account with no master password.',
    )
    const enabledSetUps = [...container.querySelectorAll('button')].filter(
      (b) => b.textContent === 'Set up',
    ) as HTMLButtonElement[]
    expect(enabledSetUps.every((b) => !b.disabled)).toBe(true)
    expect(button('Add a key').disabled).toBe(false)
  })

  it('say what the server refused when the proof is wrong, in words of the page', async () => {
    await open('steps')
    await click('Set up')
    await type('Code', '123456')
    await type('Master password', 'not my password')
    await click('Confirm')
    expect(text()).toContain("That isn't your master password")
    expect(fake.state.methods).toEqual([])
  })

  it('ask for the fresh code to show the recovery code once a step is on', async () => {
    fake.state.methods.push({ method: 'totp', enabled: true })
    fake.state.recoveryCode = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
    await open('steps')
    const shows = () =>
      [...container.querySelectorAll('button')].filter((b) => b.textContent === 'Show')
    await act(() => {
      shows()[0]!.click()
    })
    // The row's button stays; the panel's is the second, and waits for the code
    expect(shows()[1]!.disabled).toBe(true)
    await type('Code', fakeProof)
    await act(() => {
      shows()[1]!.click()
    })
    await settle()
    expect(text()).toContain('ABCD EFGH JKLM')
  })
})

describe('the security keys and passkeys', () => {
  it('add a key with a name and the master password while no second step is on', async () => {
    await open('steps')
    await click('Add a key')
    await type('Name of the key', 'YubiKey 5')
    expect(button('Add the key').disabled).toBe(true)
    await type('Master password', fakePassword)
    await click('Add the key')
    expect(asked).toContainEqual({
      op: 'securityKeyAdd',
      name: 'YubiKey 5',
      password: fakePassword,
    })
    expect(fake.state.securityKeys).toEqual([{ id: 1, name: 'YubiKey 5' }])
    expect(text()).toContain('YubiKey 5')
  })

  it('remove a key only with a fresh code of the step that is on, not the password', async () => {
    fake.state.securityKeys = [{ id: 1, name: 'YubiKey 5' }]
    fake.state.methods.push({ method: 'webauthn', enabled: true })
    await open('steps')
    await click('Remove')
    await clickLast('Remove')
    expect(sentOps()).not.toContain('securityKeyRemove')
    expect(text()).not.toContain('Use my master password instead')
    await typeLast('Code', fakeProof)
    await clickLast('Remove')
    expect(asked).toContainEqual({ op: 'securityKeyRemove', slot: 1, proof: fakeProof })
    expect(fake.state.securityKeys).toEqual([])
    expect(fake.state.methods).toEqual([])
  })

  it('say when the server cannot make a key yet', async () => {
    fake.state.connectorCreates = false
    await open('steps')
    await click('Add a key')
    await type('Master password', fakePassword)
    await click('Add the key')
    expect(text()).toContain("can't make security keys or passkeys yet")
    expect(fake.state.securityKeys).toEqual([])
  })

  it('add a passkey that opens the vault, with the master password, and remove it with a proof', async () => {
    await open('steps')
    await click('Add a passkey')
    await type('Name of the passkey', 'Laptop')
    expect(button('Add the passkey').disabled).toBe(true)
    await type('Master password', fakePassword)
    await click('Add the passkey')
    expect(asked).toContainEqual({ op: 'passkeyAdd', name: 'Laptop', password: fakePassword })
    expect(text()).toContain('Laptop')
    expect(text()).toContain('Opens the vault')
    await click('Remove')
    expect(text()).toContain('Remove Laptop?')
    const id = fake.state.passkeys[0]!.id
    // The same proof panel as a key's removal: nothing is sent until the proof is typed
    await clickLast('Remove')
    expect(sentOps()).not.toContain('passkeyRemove')
    await type('Master password', fakePassword)
    await clickLast('Remove')
    expect(asked).toContainEqual({ op: 'passkeyRemove', id, password: fakePassword })
    expect(fake.state.passkeys).toEqual([])
  })

  it('remove a passkey beside a second step with a code of it', async () => {
    fake.state.methods.push({ method: 'totp', enabled: true })
    fake.state.passkeys = [
      {
        id: 'p1',
        name: 'Laptop',
        prf: true,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
      },
    ]
    await open('steps')
    await click('Remove')
    expect(text()).not.toContain('Use my master password instead')
    await typeLast('Code', fakeProof)
    await clickLast('Remove')
    expect(asked).toContainEqual({ op: 'passkeyRemove', id: 'p1', proof: fakeProof })
    expect(fake.state.passkeys).toEqual([])
  })

  it('turn the authenticator app off with a fresh code', async () => {
    fake.state.methods.push({ method: 'totp', enabled: true })
    await open('steps')
    await click('Turn off')
    expect(
      [...container.querySelectorAll('button')].filter((b) => b.textContent === 'Turn off').at(-1)!
        .disabled,
    ).toBe(true)
    // A second step is on, so the master password is no proof
    expect(text()).not.toContain('Use my master password instead')
    await type('Code', fakeProof)
    await clickLast('Turn off')
    expect(asked).toContainEqual({ op: 'totpOff', proof: fakeProof })
    expect(fake.state.methods).toEqual([])
  })

  it('say that YubiKey codes and Duo are not supported, instead of sending to the web vault', async () => {
    await open('steps')
    expect(text()).toContain("YubiKey codes and Duo aren't supported")
    expect(text()).not.toContain('set up in the web vault')
  })

  it('prove two-step setup and key removal with a passkey or security key', async () => {
    fake.state.hasPassword = false
    fake.state.passkeys = [
      {
        id: 'p1',
        name: 'Laptop',
        prf: true,
        createdAt: new Date().toISOString(),
        lastUsedAt: null,
      },
    ]
    await open('steps')
    await click('Set up')
    await type('Code', '123456')
    await click('Use a passkey or security key instead')
    expect(text()).toContain('asks for your passkey or security key')
    await click('Confirm')
    expect(asked).toContainEqual({ op: 'totpConfirm', code: '123456', webauthn: true })
    expect(fake.state.methods).toEqual([{ method: 'totp', enabled: true }])

    // Turning TOTP off can also use a WebAuthn proof when the account holds a passkey
    await click('Turn off')
    await click('Use a passkey or security key instead')
    await clickLast('Turn off')
    expect(asked).toContainEqual({ op: 'totpOff', webauthn: true })
    expect(fake.state.methods).toEqual([])
  })
})

describe('the sign-in panel', () => {
  const newPassword = 'a brand new passphrase'

  it('changes the master password and signs the other devices out', async () => {
    await open('signin')
    await click('Change')
    await type('Current master password', fakePassword)
    await type('New master password', newPassword)
    await type('New master password again', newPassword)
    await click('Change the password')
    expect(asked).toContainEqual({
      op: 'changePassword',
      current: fakePassword,
      next: newPassword,
      signOutOthers: true,
    })
    expect(fake.state.password).toBe(newPassword)
    expect(fake.state.devices.map((d) => d.id)).toEqual(['device-this'])
  })

  it('holds back a new password that is short or typed differently twice', async () => {
    await open('signin')
    await click('Change')
    await type('Current master password', fakePassword)
    await type('New master password', 'short')
    await type('New master password again', 'short')
    expect(text()).toContain('needs at least 12 characters')
    expect(button('Change the password').disabled).toBe(true)
    await type('New master password', newPassword)
    expect(text()).toContain('The two new passwords differ')
    expect(button('Change the password').disabled).toBe(true)
    expect(sentOps()).not.toContain('changePassword')
  })

  it('says the current password is wrong', async () => {
    await open('signin')
    await click('Change')
    await type('Current master password', 'not it')
    await type('New master password', newPassword)
    await type('New master password again', newPassword)
    await click('Change the password')
    expect(text()).toContain("That isn't your master password")
    expect(fake.state.password).toBe(fakePassword)
  })

  it('asks for a code beside the password when a second step is on', async () => {
    fake.state.methods.push({ method: 'totp', enabled: true })
    await open('signin')
    await click('Change')
    await type('Current master password', fakePassword)
    await type('New master password', newPassword)
    await type('New master password again', newPassword)
    expect(button('Change the password').disabled).toBe(true)
    await type('Code', fakeProof)
    await click('Change the password')
    expect(asked).toContainEqual({
      op: 'changePassword',
      current: fakePassword,
      next: newPassword,
      signOutOthers: true,
      proof: fakeProof,
    })
  })

  it('asks for a new address, then finishes with the token of the mailed link', async () => {
    await open('signin')
    expect(text()).toContain('You sign in with sam@example.com')
    await act(() => {
      ;[...container.querySelectorAll('button')]
        .filter((b) => b.textContent === 'Change')[1]!
        .click()
    })
    await type('New address', 'sam@new.example')
    await type('Your master password', fakePassword)
    await click('Send the link')
    expect(asked).toContainEqual({
      op: 'emailChange',
      newEmail: 'sam@new.example',
      password: fakePassword,
    })
    expect(text()).toContain('Waiting for sam@new.example to be confirmed')
    await type('Link or token from the mail', 'https://server.example/confirm?token=good-token')
    await click('Confirm')
    expect(asked).toContainEqual({
      op: 'emailChangeConfirm',
      token: 'https://server.example/confirm?token=good-token',
    })
    expect(text()).toContain('You sign in with sam@new.example')
  })

  it('cancels a change of address that is waiting', async () => {
    fake.state.pendingEmail = 'sam@new.example'
    await open('signin')
    await click('Cancel the change')
    expect(sentOps()).toContain('emailChangeCancel')
    expect(fake.state.pendingEmail).toBeNull()
  })

  it('deletes the account only after the address is typed, the password given and a last question', async () => {
    await open('signin')
    await click('Delete...')
    await type('Type sam@example.com', 'someone@else.example')
    await type('Your master password', fakePassword)
    expect(button('Delete the account').disabled).toBe(true)
    await type('Type sam@example.com', 'SAM@example.com')
    await click('Delete the account')
    expect(sentOps()).not.toContain('deleteAccount')
    expect(text()).toContain('Delete the account for good?')
    await clickLast('Delete for good')
    expect(asked).toContainEqual({
      op: 'deleteAccount',
      typed: 'SAM@example.com',
      password: fakePassword,
    })
    expect(fake.state.erased).toBe(true)
  })

  it('keeps the account when the password is wrong, and asks the question again', async () => {
    await open('signin')
    await click('Delete...')
    await type('Type sam@example.com', 'sam@example.com')
    await type('Your master password', 'nope')
    await click('Delete the account')
    await clickLast('Delete for good')
    expect(text()).toContain("That isn't your master password")
    expect(fake.state.erased).toBe(false)
    expect(container.querySelector('.confirm')).toBeNull()
  })
})

describe('the move', () => {
  it('says a sign-in is held and points to setup, which shows what moves', async () => {
    fake.state.move = {
      offered: true,
      held: true,
      running: false,
      done: 0,
      total: 0,
      finished: false,
    }
    await open('move')
    expect(text()).toContain('Continue in setup')
    expect(text()).not.toContain('Move the vault')
    await click("Don't move")
    expect(sentOps()).toContain('moveCancel')
  })

  it('lets a move that stopped be tried again or abandoned', async () => {
    fake.state.move = {
      offered: true,
      held: false,
      running: false,
      done: 1,
      total: 4,
      finished: false,
      step: 'copy',
      problem: 'oldStoreGone',
    }
    await open('move')
    expect(text()).toContain('set up no more')
    await click('Abandon the move')
    expect(sentOps()).toContain('moveCancel')
  })
})

describe('the page', () => {
  it('says what to do when the vault is locked, or sync is not Klavidor Server', async () => {
    failure = 'locked'
    await open('approvals')
    expect(text()).toContain('Klavidor is locked')
    expect(container.querySelector('[role="tablist"]')).toBeNull()
    failure = 'notKemlock'
    await click('Try again')
    expect(text()).toContain("doesn't sync with Klavidor Server")
    expect(button('Set up Klavidor Server')).toBeDefined()
  })

  it('takes the panels down at once when the vault locks, with a Recovery Kit that was being made', async () => {
    await open('recovery')
    await click('Make a Recovery Kit')
    expect(container.querySelectorAll('.piece')).toHaveLength(3)

    failure = 'locked'
    await act(() => {
      channel.lock()
    })
    await settle()

    expect(container.querySelectorAll('.piece')).toHaveLength(0)
    expect(text()).toContain('Klavidor is locked')
    expect(container.querySelector('[role="tablist"]')).toBeNull()
  })

  it('shows the way forward for a page that came to the front without hearing the lock', async () => {
    await open('approvals')
    Object.assign(chrome.runtime, {
      sendMessage: async () => ({
        ok: true,
        value: { exists: true, unlocked: false, wrongPasswords: 0 },
      }),
    })
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    await act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await settle()
    expect(text()).toContain('Klavidor is locked')
  })

  it('opens at the section its address names, and shows how many approvals wait', async () => {
    fake.addApproval({ id: 'a' })
    await open('devices')
    expect(container.querySelector('#tab-devices')?.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('#tab-approvals')?.textContent).toContain('1')
  })
})
