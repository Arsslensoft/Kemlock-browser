import { describe, expect, it } from 'vitest'
import { parsePageMessage } from './messages'

const long = (length: number) => 'x'.repeat(length)

describe('the browser shell requests', () => {
  it('keep their known fields and drop what a sender adds', () => {
    expect(
      parsePageMessage({ kind: 'changePassword', current: 'old', next: long(12), extra: 1 }),
    ).toEqual({ kind: 'changePassword', current: 'old', next: long(12) })
    expect(
      parsePageMessage({ kind: 'pinSet', password: 'the password', pin: '482916', extra: 1 }),
    ).toEqual({ kind: 'pinSet', password: 'the password', pin: '482916' })
    expect(parsePageMessage({ kind: 'pinUnlock', pin: '482916', extra: 1 })).toEqual({
      kind: 'pinUnlock',
      pin: '482916',
    })
    expect(parsePageMessage({ kind: 'pinStatus', extra: 1 })).toEqual({ kind: 'pinStatus' })
    expect(parsePageMessage({ kind: 'pinRemove', extra: 1 })).toEqual({ kind: 'pinRemove' })
  })

  it('refuse a new password under twelve characters, and a missing current one', () => {
    expect(parsePageMessage({ kind: 'changePassword', current: 'old', next: long(11) })).toBeNull()
    expect(parsePageMessage({ kind: 'changePassword', current: '', next: long(12) })).toBeNull()
    expect(parsePageMessage({ kind: 'changePassword', next: long(12) })).toBeNull()
    expect(parsePageMessage({ kind: 'changePassword', current: 'old' })).toBeNull()
    expect(parsePageMessage({ kind: 'changePassword', current: 'old', next: 12 })).toBeNull()
  })

  it('keep a PIN to four to sixty-four characters, and a password to set it', () => {
    expect(parsePageMessage({ kind: 'pinSet', password: 'p', pin: long(3) })).toBeNull()
    expect(parsePageMessage({ kind: 'pinSet', password: 'p', pin: long(4) })).not.toBeNull()
    expect(parsePageMessage({ kind: 'pinSet', password: 'p', pin: long(64) })).not.toBeNull()
    expect(parsePageMessage({ kind: 'pinSet', password: 'p', pin: long(65) })).toBeNull()
    expect(parsePageMessage({ kind: 'pinSet', pin: long(6) })).toBeNull()
    expect(parsePageMessage({ kind: 'pinSet', password: '', pin: long(6) })).toBeNull()
    expect(parsePageMessage({ kind: 'pinUnlock', pin: '' })).toBeNull()
    expect(parsePageMessage({ kind: 'pinUnlock', pin: long(65) })).toBeNull()
    expect(parsePageMessage({ kind: 'pinUnlock' })).toBeNull()
  })

  it('take a passkey’s label and note, either or both, empty to take one away', () => {
    expect(parsePageMessage({ kind: 'updatePasskey', id: 'k1', label: 'Work', note: 'n' })).toEqual(
      {
        kind: 'updatePasskey',
        id: 'k1',
        label: 'Work',
        note: 'n',
      },
    )
    expect(parsePageMessage({ kind: 'updatePasskey', id: 'k1', note: '' })).toEqual({
      kind: 'updatePasskey',
      id: 'k1',
      note: '',
    })
    expect(parsePageMessage({ kind: 'updatePasskey', id: 'k1', label: 1 })).toBeNull()
    expect(parsePageMessage({ kind: 'updatePasskey', id: 'k1', label: long(201) })).toBeNull()
    expect(parsePageMessage({ kind: 'updatePasskey', label: 'Work' })).toBeNull()
  })

  it('accept the surface of a vault page and its quiet refresh, and no other surface', () => {
    expect(parsePageMessage({ kind: 'popup', surface: 'tab', refresh: true })).toEqual({
      kind: 'popup',
      surface: 'tab',
      refresh: true,
    })
    expect(parsePageMessage({ kind: 'popup', surface: 'panel' })).toEqual({
      kind: 'popup',
      surface: 'panel',
    })
    expect(parsePageMessage({ kind: 'popup', surface: 'window' })).toBeNull()
    expect(parsePageMessage({ kind: 'popup', refresh: 'yes' })).toBeNull()
    expect(parsePageMessage({ kind: 'popup' })).toEqual({ kind: 'popup' })
  })

  it('accept the longer auto-lock times, restart and never, and no other number', () => {
    for (const autoLockMinutes of [1, 5, 15, 60, 240, 480, 0, -1])
      expect(
        parsePageMessage({ kind: 'saveSettings', settings: { autoLockMinutes } }),
        String(autoLockMinutes),
      ).toEqual({ kind: 'saveSettings', settings: { autoLockMinutes } })
    for (const autoLockMinutes of [2, 120, -2, 1440, 0.5, '240'])
      expect(
        parsePageMessage({ kind: 'saveSettings', settings: { autoLockMinutes } }),
        String(autoLockMinutes),
      ).toBeNull()
  })
})
