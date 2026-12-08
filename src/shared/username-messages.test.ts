import { describe, expect, it } from 'vitest'
import { parsePageMessage } from './messages'
import { usernameLimits } from './username-messages'

describe('the username generator’s requests', () => {
  it('reads the settings request with or without a menu’s secret', () => {
    expect(parsePageMessage({ kind: 'usernameSettings' })).toEqual({ kind: 'usernameSettings' })
    expect(parsePageMessage({ kind: 'usernameSettings', token: 'abc', extra: 1 })).toEqual({
      kind: 'usernameSettings',
      token: 'abc',
    })
    expect(parsePageMessage({ kind: 'usernameSettings', token: '' })).toBeNull()
    expect(parsePageMessage({ kind: 'usernameSettings', token: 'x'.repeat(65) })).toBeNull()
  })

  it('keeps the known members of a settings change only', () => {
    const patch = {
      type: 'forwarded',
      capitalise: true,
      includeNumber: false,
      baseEmail: 'sam@example.com',
      catchAllDomain: 'example.org',
      forwarder: 'addy',
      forwarders: {
        addy: { token: 'secret', baseUrl: 'https://addy.example', domain: 'example.me', more: 1 },
        relay: { token: '' },
      },
      isAdmin: true,
    }
    expect(parsePageMessage({ kind: 'saveUsernameSettings', patch, other: 1 })).toEqual({
      kind: 'saveUsernameSettings',
      patch: {
        type: 'forwarded',
        capitalise: true,
        includeNumber: false,
        baseEmail: 'sam@example.com',
        catchAllDomain: 'example.org',
        forwarder: 'addy',
        forwarders: {
          addy: { token: 'secret', baseUrl: 'https://addy.example', domain: 'example.me' },
          relay: { token: '' },
        },
      },
    })
    expect(parsePageMessage({ kind: 'saveUsernameSettings', patch: { forwarder: null } })).toEqual({
      kind: 'saveUsernameSettings',
      patch: { forwarder: null },
    })
  })

  it('refuses a settings change that is not one', () => {
    for (const patch of [
      undefined,
      null,
      'word',
      [],
      { type: 'sms' },
      { forwarder: 'mailinator' },
      { capitalise: 'yes' },
      { forwarders: { addy: { token: 5 } } },
      { forwarders: { addy: { token: 'x'.repeat(usernameLimits.token + 1) } } },
      { baseEmail: 'x'.repeat(usernameLimits.address + 1) },
    ])
      expect(
        parsePageMessage({ kind: 'saveUsernameSettings', patch }),
        JSON.stringify(patch),
      ).toBeNull()
    expect(parsePageMessage({ kind: 'saveUsernameSettings' })).toBeNull()
  })

  it('reads a request for a username, from the popup or from a menu', () => {
    expect(parsePageMessage({ kind: 'generateUsername' })).toEqual({ kind: 'generateUsername' })
    expect(parsePageMessage({ kind: 'generateUsername', website: 'example.com' })).toEqual({
      kind: 'generateUsername',
      website: 'example.com',
    })
    expect(
      parsePageMessage({
        kind: 'generateUsername',
        token: 'tok',
        tabId: 7,
        frameId: 0,
        fieldId: 'u',
        origin: 'https://evil.example',
      }),
    ).toEqual({ kind: 'generateUsername', token: 'tok', tabId: 7, frameId: 0, fieldId: 'u' })
    expect(parsePageMessage({ kind: 'generateUsername', tabId: -1 })).toBeNull()
    expect(parsePageMessage({ kind: 'generateUsername', website: 5 })).toBeNull()
  })

  it('reads what the popup’s generator asks to keep, under `what` because `kind` is the request’s', () => {
    expect(
      parsePageMessage({
        kind: 'rememberGenerated',
        value: 'sam+abc@example.com',
        what: 'username',
        site: 'example.com',
        via: 'addy.io',
        extra: 1,
      }),
    ).toEqual({
      kind: 'rememberGenerated',
      value: 'sam+abc@example.com',
      what: 'username',
      site: 'example.com',
      via: 'addy.io',
    })
    for (const bad of [
      { value: 'jolly' },
      { value: '', what: 'username' },
      { value: 'jolly', what: 'note' },
      { value: 'jolly', what: 'username', site: '' },
    ])
      expect(
        parsePageMessage({ kind: 'rememberGenerated', ...bad }),
        JSON.stringify(bad),
      ).toBeNull()
  })

  it('reads a copy of a generated username', () => {
    expect(
      parsePageMessage({ kind: 'copy', what: 'generatedUsername', id: 'x', value: 'jolly' }),
    ).toEqual({ kind: 'copy', what: 'generatedUsername', id: 'x', value: 'jolly' })
  })

  it('reads a fill with a new username', () => {
    expect(
      parsePageMessage({ kind: 'fill', tabId: 7, newUsername: 'alias@example.com', evil: true }),
    ).toEqual({ kind: 'fill', tabId: 7, newUsername: 'alias@example.com' })
    expect(parsePageMessage({ kind: 'fill', tabId: 7, newUsername: '' })).toBeNull()
  })
})
