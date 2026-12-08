// @vitest-environment jsdom
// The email breach card of the Security hub, over a fake account: what it offers, what it asks of the server and when, and how it
// words the refusals (docs/security-reports.md of Kemlock-server, section 9).
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as SendModule from '../account/send'
import { account, AccountError } from '../account/send'
import { FakeAccount } from '../background/core/fake-account'
import type { AccountRequest, BreachView } from '../shared/account'
import { EmailBreach } from './email-breach'
import { button, change, click, input, installChrome, mount, unmountAll } from './testing'

vi.mock('../account/send', async (original) => ({
  ...(await original<typeof SendModule>()),
  account: vi.fn(),
}))

const breach = (name: string, extra: Partial<BreachView> = {}): BreachView => ({
  name,
  title: `${name} breach`,
  domain: `${name.toLowerCase()}.example`,
  breachDate: '2021-03-04',
  dataClasses: ['Email addresses', 'Passwords'],
  isVerified: true,
  ...extra,
})

let fake: FakeAccount
let asked: AccountRequest[]
let unavailable: boolean

beforeEach(() => {
  installChrome()
  fake = new FakeAccount(() => Date.now())
  asked = []
  unavailable = false
  vi.mocked(account).mockReset()
  vi.mocked(account).mockImplementation(((op: string, args?: object) => {
    const request = { op, ...(args ?? {}) } as AccountRequest
    asked.push(request)
    if (unavailable) return Promise.reject(new AccountError('notKemlock'))
    return fake
      .call(request)
      .catch((error: Error) => Promise.reject(new AccountError(error.message)))
  }) as never)
})

afterEach(() => {
  unmountAll()
})

const text = (root: HTMLElement) => root.textContent ?? ''

describe('the email breach card', () => {
  it('is not there when the vault does not sync with Kemlock Server or the operator left it off', async () => {
    unavailable = true
    let root = await mount(<EmailBreach />)
    expect(text(root)).toBe('')
    unavailable = false
    fake.state.breach.enabled = false
    root = await mount(<EmailBreach />)
    expect(text(root)).toBe('')
  })

  it('says who sees the address, and sends nothing until Check is pressed', async () => {
    const root = await mount(<EmailBreach />)
    expect(text(root)).toContain('Email breach check')
    expect(text(root)).toContain('Have I Been Pwned')
    expect(text(root)).toContain('sam@example.com')
    expect(asked.map((request) => request.op)).toEqual(['breachConfig'])
  })

  it('offers the vault addresses only when the operator allows them', async () => {
    fake.state.breach.emails = ['work@example.org']
    let root = await mount(<EmailBreach />)
    expect(text(root)).toContain('work@example.org')
    unmountAll()
    fake.state.breach.vaultEmails = false
    root = await mount(<EmailBreach />)
    expect(text(root)).toContain('sam@example.com')
    expect(text(root)).not.toContain('work@example.org')
  })

  it('lists the breaches of the address checked, with date and data', async () => {
    fake.state.breach.results['sam@example.com'] = [breach('Orbit'), breach('Cosmos')]
    const root = await mount(<EmailBreach />)
    await click(button(root, 'Check'))
    expect(asked.at(-1)).toEqual({ op: 'breachCheck', email: 'sam@example.com' })
    expect(text(root)).toContain('Orbit breach')
    expect(text(root)).toContain('cosmos.example')
    expect(text(root)).toContain('Email addresses, Passwords')
    expect(text(root)).toContain('was found in known breaches: 2')
  })

  it('says so when an address is in no breach', async () => {
    const root = await mount(<EmailBreach />)
    await click(button(root, 'Check'))
    expect(text(root)).toContain('sam@example.com is in no known breach.')
  })

  it('checks the vault address that was pressed, and no other', async () => {
    fake.state.breach.emails = ['work@example.org']
    fake.state.breach.results['work@example.org'] = [breach('Orbit')]
    const root = await mount(<EmailBreach />)
    const checks = [...root.querySelectorAll('button')].filter((b) => b.textContent === 'Check')
    await click(checks[1]!)
    expect(asked.filter((request) => request.op === 'breachCheck')).toEqual([
      { op: 'breachCheck', email: 'work@example.org' },
    ])
    expect(text(root)).toContain('Orbit breach')
  })

  it("words the server's refusals", async () => {
    fake.failing.set('breachCheck', 'breachUnavailable')
    const root = await mount(<EmailBreach />)
    await click(button(root, 'Check'))
    expect(text(root)).toContain("Have I Been Pwned can't be reached")
    fake.failing.set('breachCheck', 'rateLimited')
    await click(button(root, 'Check'))
    expect(text(root)).toContain('Too many tries')
  })

  it('proves the address of the account with a mailed code first, then runs the check again', async () => {
    fake.state.breach.proofRequired = true
    fake.state.breach.results['sam@example.com'] = [breach('Orbit')]
    const root = await mount(<EmailBreach />)
    await click(button(root, 'Check'))
    expect(text(root)).toContain('wants the address of your account proven first')
    expect(text(root)).not.toContain('Orbit breach')
    await click(button(root, 'Email me a code'))
    expect(asked.at(-1)).toEqual({ op: 'breachProofStart' })
    await change(input(root, 'Code'), ' 246810 ')
    await click(button(root, 'Confirm the code'))
    expect(asked).toContainEqual({ op: 'breachProofFinish', code: '246810' })
    expect(fake.state.breach.proven).toBe(true)
    expect(text(root)).toContain('Orbit breach')
  })

  it('keeps asking for the code after a wrong one', async () => {
    fake.state.breach.proofRequired = true
    const root = await mount(<EmailBreach />)
    await click(button(root, 'Check'))
    await click(button(root, 'Email me a code'))
    await change(input(root, 'Code'), '000000')
    await click(button(root, 'Confirm the code'))
    expect(fake.state.breach.proven).toBe(false)
    expect(text(root)).toContain('The server refused that')
    expect(button(root, 'Confirm the code')).not.toBeNull()
  })
})
