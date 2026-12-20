import { describe, expect, it } from 'vitest'
import { accountOps, parseAccountRequest } from './account'
import { parsePageMessage } from './messages'

describe('parseAccountRequest', () => {
  it('reads each op with its own fields and nothing else', () => {
    expect(parseAccountRequest({ op: 'devices', extra: 1 })).toEqual({ op: 'devices' })
    expect(parseAccountRequest({ op: 'approve', id: 'abc', origin: 'https://evil' })).toEqual({
      op: 'approve',
      id: 'abc',
    })
    expect(parseAccountRequest({ op: 'kitKeep', piece: 'BMCKIT1-X', proof: undefined })).toEqual({
      op: 'kitKeep',
      piece: 'BMCKIT1-X',
    })
    expect(parseAccountRequest({ op: 'moveStart', choice: 'keep' })).toEqual({
      op: 'moveStart',
      choice: 'keep',
    })
  })

  it('refuses what is not an op of the account', () => {
    for (const raw of [
      null,
      'devices',
      [],
      {},
      { op: 7 },
      { op: 'toString' },
      { op: '__proto__' },
      { op: 'constructor' },
      { op: 'approve' },
    ])
      expect(parseAccountRequest(raw), JSON.stringify(raw)).toBeNull()
  })

  it('refuses a field of the wrong kind or size', () => {
    expect(parseAccountRequest({ op: 'approve', id: '' })).toBeNull()
    expect(parseAccountRequest({ op: 'approve', id: 'x'.repeat(65) })).toBeNull()
    expect(parseAccountRequest({ op: 'moveStart', choice: 'maybe' })).toBeNull()
    expect(
      parseAccountRequest({ op: 'emergencyInvite', email: 'a@b.c', kind: 'view', waitDays: 0 }),
    ).toBeNull()
    expect(
      parseAccountRequest({ op: 'emergencyInvite', email: 'a@b.c', kind: 'view', waitDays: 1.5 }),
    ).toBeNull()
    expect(
      parseAccountRequest({ op: 'emergencyInvite', email: 'a@b.c', kind: 'owner', waitDays: 7 }),
    ).toBeNull()
    expect(parseAccountRequest({ op: 'emergencyStep', id: 'g', step: 'delete' })).toBeNull()
    expect(parseAccountRequest({ op: 'kitRemove', proof: '' })).toBeNull()
  })

  it('takes an https or http address for a registration, and nothing else', () => {
    const base = { op: 'register', email: 'sam@example.com', name: '', password: 'p' }
    expect(parseAccountRequest({ ...base, server: 'https://km.example' })).not.toBeNull()
    // The core refuses http before anything is sent; the parser only keeps out what is no address
    expect(parseAccountRequest({ ...base, server: 'http://km.example' })).not.toBeNull()
    expect(parseAccountRequest({ ...base, server: 'ftp://km.example' })).toBeNull()
    expect(parseAccountRequest({ ...base, server: 'javascript:alert(1)' })).toBeNull()
    expect(parseAccountRequest({ ...base, server: 'not a url' })).toBeNull()
  })

  it('knows every op the core answers', () => {
    expect(accountOps.length).toBeGreaterThan(25)
    expect(new Set(accountOps).size).toBe(accountOps.length)
  })
})

describe('the account page message', () => {
  it('carries a request the parser accepts, and no other field', () => {
    expect(
      parsePageMessage({ kind: 'account', request: { op: 'devices', x: 1 }, extra: true }),
    ).toEqual({ kind: 'account', request: { op: 'devices' } })
    expect(parsePageMessage({ kind: 'account', request: { op: 'nope' } })).toBeNull()
    expect(parsePageMessage({ kind: 'account' })).toBeNull()
  })

  it('takes the answers of the recovery steps of a sign-in', () => {
    expect(
      parsePageMessage({
        kind: 'answerStep',
        answer: { step: 'recoveryKit', pieces: ['a', 'b'] },
      }),
    ).toMatchObject({ answer: { step: 'recoveryKit', pieces: ['a', 'b'] } })
    expect(
      parsePageMessage({
        kind: 'answerStep',
        answer: { step: 'recoveryKit', pieces: ['a', 'b', 'c', 'd'] },
      }),
    ).toBeNull()
    expect(
      parsePageMessage({
        kind: 'answerStep',
        answer: { step: 'second', method: 'recoveryCode', code: 'ABCD', remember: false },
      }),
    ).not.toBeNull()
  })
})

describe('parseAccountRequest for the sign-in, the keys and the breach lookup', () => {
  it('reads a change of password with its optional fields, and drops the rest', () => {
    expect(
      parseAccountRequest({
        op: 'changePassword',
        current: 'old password',
        next: 'new password!!',
        signOutOthers: false,
        proof: '123456',
        stray: 1,
      }),
    ).toEqual({
      op: 'changePassword',
      current: 'old password',
      next: 'new password!!',
      signOutOthers: false,
      proof: '123456',
    })
    expect(parseAccountRequest({ op: 'changePassword', current: 'a', next: 'b' })).toEqual({
      op: 'changePassword',
      current: 'a',
      next: 'b',
    })
    expect(parseAccountRequest({ op: 'changePassword', current: 'a' })).toBeNull()
    expect(
      parseAccountRequest({ op: 'changePassword', current: 'a', next: 'b', signOutOthers: 'yes' }),
    ).toBeNull()
  })

  it('wants the address typed and the password for the erasing of an account', () => {
    expect(
      parseAccountRequest({ op: 'deleteAccount', typed: 'sam@example.com', password: 'pw' }),
    ).toEqual({ op: 'deleteAccount', typed: 'sam@example.com', password: 'pw' })
    expect(parseAccountRequest({ op: 'deleteAccount', typed: 'sam@example.com' })).toBeNull()
    expect(parseAccountRequest({ op: 'deleteAccount', password: 'pw' })).toBeNull()
  })

  it('keeps a security key slot to 1 to 5', () => {
    expect(parseAccountRequest({ op: 'securityKeyRemove', slot: 5, password: 'pw' })).toEqual({
      op: 'securityKeyRemove',
      slot: 5,
      password: 'pw',
    })
    for (const slot of [0, 6, 1.5, '1'])
      expect(parseAccountRequest({ op: 'securityKeyRemove', slot }), String(slot)).toBeNull()
  })

  it('takes a key or passkey name of 1 to 100 characters', () => {
    expect(parseAccountRequest({ op: 'securityKeyAdd', name: 'YubiKey' })).toEqual({
      op: 'securityKeyAdd',
      name: 'YubiKey',
    })
    expect(parseAccountRequest({ op: 'passkeyAdd', name: '' })).toBeNull()
    expect(parseAccountRequest({ op: 'passkeyAdd', name: 'x'.repeat(101) })).toBeNull()
  })

  it('carries the fresh proof of every change that asks one, as a code or the password', () => {
    expect(parseAccountRequest({ op: 'totpConfirm', code: '123456', password: 'pw' })).toEqual({
      op: 'totpConfirm',
      code: '123456',
      password: 'pw',
    })
    expect(
      parseAccountRequest({
        op: 'emailConfirm',
        address: 'sam@example.com',
        code: '1',
        proof: '2',
      }),
    ).toEqual({ op: 'emailConfirm', address: 'sam@example.com', code: '1', proof: '2' })
    expect(parseAccountRequest({ op: 'passkeyRemove', id: 'p1', proof: '123456' })).toEqual({
      op: 'passkeyRemove',
      id: 'p1',
      proof: '123456',
    })
    expect(parseAccountRequest({ op: 'passkeyRemove', id: 'p1', password: 'pw' })).toEqual({
      op: 'passkeyRemove',
      id: 'p1',
      password: 'pw',
    })
    // A blank proof is no proof
    expect(parseAccountRequest({ op: 'passkeyRemove', id: 'p1', proof: '' })).toBeNull()
    expect(parseAccountRequest({ op: 'totpConfirm', code: '123456', password: 1 })).toBeNull()
  })

  it('reads the breach lookup', () => {
    expect(parseAccountRequest({ op: 'breachConfig', extra: 1 })).toEqual({ op: 'breachConfig' })
    expect(parseAccountRequest({ op: 'breachCheck', email: 'sam@example.com' })).toEqual({
      op: 'breachCheck',
      email: 'sam@example.com',
    })
    expect(parseAccountRequest({ op: 'breachCheck', email: 'x' })).toBeNull()
    expect(parseAccountRequest({ op: 'breachProofFinish', code: '246810' })).toEqual({
      op: 'breachProofFinish',
      code: '246810',
    })
    expect(parseAccountRequest({ op: 'breachProofFinish', code: '' })).toBeNull()
  })

  it('lists every op once, with the new ones among them', () => {
    expect(new Set(accountOps).size).toBe(accountOps.length)
    for (const op of [
      'changePassword',
      'emailChange',
      'deleteAccount',
      'passkeyAdd',
      'breachCheck',
    ])
      expect(accountOps).toContain(op)
  })
})
