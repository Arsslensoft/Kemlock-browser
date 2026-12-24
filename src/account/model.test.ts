import { describe, expect, it } from 'vitest'
import type { ApprovalView, TwoStepView } from '../shared/account'
import {
  ageOf,
  anyStepOn,
  canApprove,
  confirmsEmail,
  contactAction,
  daysLeft,
  displayPiece,
  emptyProof,
  grantorActions,
  groupSecret,
  isEmail,
  isOneOf,
  keySlotsLeft,
  moveFraction,
  moveStepNumber,
  normalizePiece,
  passwordProblem,
  otherStepOn,
  proofArgs,
  proofGiven,
  proofPlan,
  settleProof,
  sameEmail,
  waitingOnMe,
} from './model'

const approval = (extra: Partial<ApprovalView> = {}): ApprovalView => ({
  id: 'r',
  deviceName: 'Klavidor · Firefox',
  deviceKind: 'kemlock-browser',
  ip: '203.0.113.0',
  phrase: ['a', 'b', 'c', 'd', 'e'],
  agrees: true,
  canApprove: true,
  ageSeconds: 3,
  createdAt: 0,
  expiresAt: 1,
  ...extra,
})

describe('the wait of a grant', () => {
  const now = Date.parse('2026-11-24T12:00:00Z')
  it('counts whole days left, rounding up, never below zero', () => {
    expect(daysLeft('2026-11-27T12:00:00Z', now)).toBe(3)
    expect(daysLeft('2026-11-24T13:00:00Z', now)).toBe(1)
    expect(daysLeft('2026-11-20T00:00:00Z', now)).toBe(0)
  })
  it('has none without a due time, or with one that is no date', () => {
    expect(daysLeft(null, now)).toBeNull()
    expect(daysLeft('soon', now)).toBeNull()
  })
})

describe('ageOf', () => {
  it('takes the coarsest whole unit', () => {
    expect(ageOf(5)).toEqual({ unit: 'second', count: 5 })
    expect(ageOf(59)).toEqual({ unit: 'second', count: 59 })
    expect(ageOf(60)).toEqual({ unit: 'minute', count: 1 })
    expect(ageOf(7300)).toEqual({ unit: 'hour', count: 2 })
    expect(ageOf(3 * 86_400 + 5)).toEqual({ unit: 'day', count: 3 })
    expect(ageOf(-4)).toEqual({ unit: 'second', count: 0 })
  })
})

describe('Recovery Kit pieces', () => {
  const share = 'ABCDEFGHJKLMNPQRSTUVWXYZ234567ABCDEFGHJKLMNPQRSTUVWX'
  const piece = `BMCKIT1-ABCD2345-231-${share}-WXYZ`
  it('are shown with the share in groups of four, as the web vault shows them', () => {
    expect(share).toHaveLength(52)
    expect(displayPiece(piece)).toBe(
      'BMCKIT1-ABCD2345-231-ABCD EFGH JKLM NPQR STUV WXYZ 2345 67AB CDEF GHJK LMNP QRST UVWX-WXYZ',
    )
    expect(displayPiece('not a piece')).toBe('not a piece')
  })
  it('are compared without case or spaces', () => {
    expect(normalizePiece(' bmckit1-abcd 2345\n')).toBe('BMCKIT1-ABCD2345')
    expect(isOneOf(displayPiece(piece).toLowerCase(), [piece])).toBe(true)
    expect(isOneOf('', [piece])).toBe(false)
    expect(isOneOf('BMCKIT1', [piece])).toBe(false)
  })
})

describe('what a person can do', () => {
  it('with a contact they made, by its state', () => {
    expect(grantorActions('accepted')).toEqual(['confirm'])
    expect(grantorActions('recovery-initiated')).toEqual(['approve', 'reject'])
    expect(grantorActions('invited')).toEqual([])
    expect(grantorActions('confirmed')).toEqual([])
  })
  it('with a grant that names them, by its state', () => {
    expect(contactAction('invited')).toBe('accept')
    expect(contactAction('confirmed')).toBe('ask')
    expect(contactAction('rejected')).toBe('ask')
    expect(contactAction('approved')).toBe('key')
    expect(contactAction('recovery-initiated')).toBeNull()
  })
  it('counts the grants that wait on them', () => {
    const grant = (state: string) => ({ grant: { state } as never })
    expect(waitingOnMe([grant('accepted'), grant('confirmed'), grant('recovery-initiated')])).toBe(
      2,
    )
  })
})

describe('an approval', () => {
  it('can be approved only when the core worked out the words and the server agrees', () => {
    expect(canApprove(approval())).toBe(true)
    expect(canApprove(approval({ agrees: false }))).toBe(false)
    expect(canApprove(approval({ phrase: null }))).toBe(false)
    expect(canApprove(approval({ canApprove: false }))).toBe(false)
  })
})

describe('second steps', () => {
  const view = (...on: string[]): TwoStepView => ({
    methods: on.map((method) => ({ method: method as never, enabled: true })),
    recoveryCodes: on.length > 0,
    email: null,
    emailOffered: true,
  })
  it('ask for a proof when another one is on', () => {
    expect(otherStepOn(view(), 'totp')).toBe(false)
    expect(otherStepOn(view('totp'), 'totp')).toBe(false)
    expect(otherStepOn(view('email'), 'totp')).toBe(true)
    expect(anyStepOn(view())).toBe(false)
    expect(anyStepOn(view('email'))).toBe(true)
  })
  it('group a secret in fours', () => {
    expect(groupSecret('JBSWY3DPEHPK3PXP')).toBe('JBSW Y3DP EHPK 3PXP')
    expect(groupSecret('jbsw y3dp')).toBe('jbsw y3dp')
  })
})

describe('the move', () => {
  it('numbers its steps and counts its progress', () => {
    expect(moveStepNumber('sync')).toBe(1)
    expect(moveStepNumber('oldStore')).toBe(5)
    expect(moveStepNumber('done')).toBe(0)
    expect(moveStepNumber(undefined)).toBe(0)
    const status = { offered: true, held: false, running: true, done: 3, total: 4, finished: false }
    expect(moveFraction(status)).toBe(0.75)
    expect(moveFraction({ ...status, total: 0 })).toBeNull()
    expect(moveFraction({ ...status, done: 9 })).toBe(1)
  })
})

describe('the master password check', () => {
  it('wants twelve characters, the same twice, and not the current one', () => {
    expect(passwordProblem('old password here', 'short', 'short')).toBe('short')
    expect(passwordProblem('old password here', 'a new passphrase', 'a new passphrasf')).toBe(
      'mismatch',
    )
    expect(passwordProblem('a new passphrase', 'a new passphrase', 'a new passphrase')).toBe('same')
    expect(passwordProblem('old password here', 'a new passphrase', 'a new passphrase')).toBe(
      undefined,
    )
  })

  it('counts characters, not UTF-16 units', () => {
    const emoji = '🔑'.repeat(12)
    expect(passwordProblem('x', emoji, emoji)).toBeUndefined()
    expect(passwordProblem('x', '🔑'.repeat(11), '🔑'.repeat(11))).toBe('short')
  })
})

describe('the addresses', () => {
  it('know an address however it is cased and spaced', () => {
    expect(isEmail(' Sam@Example.com ')).toBe(true)
    for (const bad of ['', 'sam', 'sam@', 'sam@example', 'sam @example.com', '@example.com'])
      expect(isEmail(bad), bad).toBe(false)
    expect(sameEmail(' SAM@example.com', 'sam@example.com ')).toBe(true)
    expect(sameEmail('sam@example.com', 'sam@example.org')).toBe(false)
  })

  it('confirm the erasing of an account only by typing its address', () => {
    expect(confirmsEmail('Sam@Example.com', 'sam@example.com')).toBe(true)
    expect(confirmsEmail('', '')).toBe(false)
    expect(confirmsEmail('sam@example.com', 'other@example.com')).toBe(false)
  })
})

describe('the proof plan', () => {
  const view = (...on: string[]): TwoStepView => ({
    methods: on.map((method) => ({ method, enabled: true })) as TwoStepView['methods'],
    recoveryCodes: false,
    email: null,
    emailOffered: true,
  })
  const account = { hasPassword: true, passwordProof: true }

  it('asks the password while no second step is on', () => {
    expect(proofPlan(view(), account)).toEqual({ needed: true, password: true, webauthn: false })
  })

  it('asks a code alone beside a second step, or a key when webauthn is on', () => {
    expect(proofPlan(view('totp'), account)).toEqual({
      needed: true,
      password: false,
      webauthn: false,
    })
    expect(proofPlan(view('webauthn'), account)).toEqual({
      needed: true,
      password: false,
      webauthn: true,
    })
    expect(proofPlan(view('webauthn'), { ...account, webauthnProof: false })).toEqual({
      needed: true,
      password: false,
      webauthn: false,
    })
  })

  it('asks a code, not the password, of an account the core can not prove the password of', () => {
    expect(proofPlan(view(), { hasPassword: true, passwordProof: false })).toEqual({
      needed: true,
      password: false,
      webauthn: false,
    })
  })

  it('asks nothing of an account with nothing to prove with, and a code or key of one that holds a passkey', () => {
    const none = { hasPassword: false, passwordProof: true }
    expect(proofPlan(view(), none)).toEqual({ needed: false, password: false, webauthn: false })
    expect(proofPlan(view(), { ...none, holdsKey: true })).toEqual({
      needed: true,
      password: false,
      webauthn: true,
    })
    expect(proofPlan(view(), { ...none, holdsKey: true, webauthnProof: false })).toEqual({
      needed: true,
      password: false,
      webauthn: false,
    })
  })

  it('asks a code while the second steps load', () => {
    expect(proofPlan(undefined, account)).toEqual({
      needed: true,
      password: false,
      webauthn: false,
    })
  })
})

describe('the fresh proof', () => {
  it('is a trimmed code, the password, or webauthn, and nothing while blank', () => {
    expect(proofArgs(emptyProof)).toEqual({})
    expect(proofArgs({ mode: 'code', code: ' 123456 ', password: 'x' })).toEqual({
      proof: '123456',
    })
    expect(proofArgs({ mode: 'password', code: '123456', password: 'pw' })).toEqual({
      password: 'pw',
    })
    expect(proofArgs({ mode: 'password', code: '123456', password: '' })).toEqual({})
    expect(proofArgs({ mode: 'webauthn', code: '', password: '' })).toEqual({ webauthn: true })
    expect(proofGiven(emptyProof)).toBe(false)
    expect(proofGiven({ mode: 'code', code: '1', password: '' })).toBe(true)
    expect(proofGiven({ mode: 'webauthn', code: '', password: '' })).toBe(true)
  })

  it('counts the slots a key list leaves', () => {
    expect(keySlotsLeft([])).toBe(5)
    expect(keySlotsLeft([1, 2, 3])).toBe(2)
    expect(keySlotsLeft([1, 2, 3, 4, 5, 6])).toBe(0)
  })
})

describe('settleProof', () => {
  it('turns password or webauthn mode back to a code where unavailable', () => {
    const typed = { mode: 'password' as const, code: '', password: 'x' }
    expect(settleProof(typed, false)).toEqual({ ...typed, mode: 'code' })
    expect(settleProof(typed, true)).toBe(typed)
    expect(proofGiven(settleProof(typed, false))).toBe(false)
    const keyed = { mode: 'webauthn' as const, code: '', password: '' }
    expect(settleProof(keyed, false, false)).toEqual({ ...keyed, mode: 'code' })
    expect(settleProof(keyed, false, true)).toBe(keyed)
  })
})
