import { describe, expect, it } from 'vitest'
import { FakeCore } from './fake'

const day = 24 * 3600_000

async function opened(now: () => number = () => 0) {
  const core = new FakeCore({ sample: true, now })
  await core.unlock('correct horse')
  return core
}

describe('the fake core’s username generator', () => {
  it('keeps a token and shows `hasToken` only', async () => {
    const core = await opened()
    const saved = await core.saveUsernameSettings({
      type: 'forwarded',
      forwarder: 'fastmail',
      forwarders: { fastmail: { token: ' fm-secret ' } },
    })
    expect(saved.forwarders.fastmail).toEqual({ hasToken: true, baseUrl: '', domain: '' })
    expect(JSON.stringify(saved)).not.toContain('fm-secret')
    expect(core.disk.username?.forwarders.fastmail?.token).toBe('fm-secret')
  })

  it('refuses a kind or a service it does not know', async () => {
    const core = await opened()
    await expect(core.saveUsernameSettings({ type: 'sms' as never })).rejects.toThrow('invalid')
    await expect(
      core.saveUsernameSettings({ forwarders: { mailinator: { token: 'x' } } as never }),
    ).rejects.toThrow('invalid')
  })

  it('makes each kind by its settings and fails with the core’s codes', async () => {
    const core = await opened()
    await core.saveUsernameSettings({ type: 'word', capitalise: true, includeNumber: true })
    expect((await core.generateUsername()).value).toMatch(/^[A-Z][a-z]+\d{4}$/)
    await core.saveUsernameSettings({ type: 'plus', baseEmail: 'not-an-address' })
    await expect(core.generateUsername()).rejects.toThrow('username_badBaseAddress')
    await core.saveUsernameSettings({ baseEmail: 'sam+old@example.com' })
    expect((await core.generateUsername()).value).toMatch(/^sam\+[a-z0-9]{8}@example\.com$/)
    await core.saveUsernameSettings({ type: 'catchall', catchAllDomain: 'localhost' })
    await expect(core.generateUsername()).rejects.toThrow('username_badDomain')
    await core.saveUsernameSettings({ type: 'forwarded', forwarder: 'duckduckgo' })
    await expect(core.generateUsername()).rejects.toThrow('forwarder_notConfigured')
  })

  it('keeps an alias in the history with its service and the site', async () => {
    const core = await opened(() => 5)
    await core.saveUsernameSettings({
      type: 'forwarded',
      forwarder: 'forwardemail',
      forwarders: { forwardemail: { token: 't' } },
    })
    const made = await core.generateUsername({ website: 'https://docs.example.org/x' })
    expect(made.via).toBe('Forward Email')
    expect(await core.recentPasswords()).toEqual([
      { value: made.value, at: 5, kind: 'username', via: 'Forward Email', site: 'docs.example.org' },
    ])
  })
})

describe('the fake core’s history of usernames', () => {
  it('keeps a username 90 days, whatever a login holds, and a password 30', async () => {
    let time = 0
    const core = await opened(() => time)
    await core.addRecentPassword({ value: 'a-password', at: 0 })
    await core.addRecentPassword({ value: 'sam', at: 0, kind: 'username' })
    await core.saveLogin(null, { name: 'x', username: 'u', password: 'sam', websites: [] })
    expect((await core.recentPasswords()).map((p) => p.value)).toEqual(['sam', 'a-password'])
    time = 31 * day
    expect((await core.recentPasswords()).map((p) => p.value)).toEqual(['sam'])
    time = 91 * day
    expect(await core.recentPasswords()).toEqual([])
  })

  it('keeps one entry for a username made again, with the service and site it first had', async () => {
    const core = await opened()
    await core.addRecentPassword({
      value: 'a@b.example',
      at: 1,
      kind: 'username',
      via: 'addy.io',
      site: 's.example',
    })
    await core.addRecentPassword({ value: 'a@b.example', at: 2, kind: 'username' })
    expect(await core.recentPasswords()).toEqual([
      { value: 'a@b.example', at: 2, kind: 'username', via: 'addy.io', site: 's.example' },
    ])
  })
})
