// @vitest-environment jsdom
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from './send'
import type { CodeView, LoginView } from '../shared/api'
import type { SecurityReport } from '../shared/reports-api'
import { ToastProvider } from '../shared/ui/components'
import { App } from './app'
import {
  backup,
  background,
  button,
  change,
  choose,
  click,
  code,
  finding,
  input,
  installChrome,
  login,
  message,
  mount,
  reportSettings,
  securityReport,
  selectOf,
  submit,
  text,
  unlockedHandlers,
  unmountAll,
  type FakeChrome,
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

/** Opens Add an MFA code from the top bar's New item menu. */
const addAnMfaCode = async (root: HTMLElement) => {
  await click(button(root, 'New item'))
  await click(button(root, 'MFA code'))
}

const orbitCode = code({ id: 'c1', loginId: 'l1' })
const spare = code({ id: 'c2', issuer: 'Spare', account: 'sam', websites: [] })
const orbitLogin = login({
  id: 'l1',
  codeId: 'c1',
  tags: ['Work'],
  previousPasswords: 2,
  passwordChangedAt: Date.parse('2026-10-01T12:00:00Z'),
})
const docs = login({
  id: 'l3',
  name: 'Docs',
  username: 'sam',
  websites: ['https://docs.example.org'],
  tags: ['Personal'],
  health: { reused: false, weak: false, withoutItsCode: true, ignored: false },
})

let fake: FakeChrome

const world = (over: Partial<World> = {}): World => ({
  codes: [orbitCode, spare] as CodeView[],
  logins: [orbitLogin, docs] as LoginView[],
  ...over,
})

/** Opens a login's page from the Logins list. */
async function openLogin(root: HTMLElement, name: string): Promise<void> {
  await click(button(root, 'Logins 2'))
  await click(button(root, `Open ${name}`))
}

beforeEach(() => {
  fake = installChrome()
  background.reset()
})

afterEach(() => {
  unmountAll()
})

describe('a login’s page', () => {
  it('shows its websites, username, strength, change date and previous passwords, and hides its password', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      showPassword: (() => 'hunter2') as never,
    })
    const root = await openPopup()
    await openLogin(root, 'Orbit Cloud')
    expect(text(root)).toContain('orbit-cloud.com')
    expect(text(root)).toContain('sam@example.com')
    expect(text(root)).toContain('Strong · changed')
    expect(text(root)).toContain(message('en', 'popup_previousCount', ['2']))
    expect(text(root)).toContain(message('en', 'popup_passwordHidden'))
    expect(text(root)).not.toContain('hunter2')

    await click(button(root, 'Show the password of Orbit Cloud'))
    expect(text(root)).toContain('hunter2')
    expect(background.of('showPassword')[0]?.args).toEqual({ id: 'l1' })

    await click(button(root, message('en', 'popup_copyUsernameOf', ['Orbit Cloud'])))
    expect(background.of('copy')[0]?.args).toEqual({ what: 'username', id: 'l1' })
  })

  it('offers no code to link and no tag to add on a login its space only lets be viewed', async () => {
    const space = { id: 's1', name: 'Team', canEdit: false, passwordHidden: true }
    background.reset(unlockedHandlers(world({ logins: [orbitLogin, { ...docs, space }] })))
    const root = await openPopup()
    await openLogin(root, 'Docs')
    expect(text(root)).toContain(message('en', 'spaces_passwordHidden'))
    expect(text(root)).toContain('Personal')
    expect(
      root.querySelector('.items-page select, .items-page input, .body select, .body input'),
    ).toBeNull()
    expect(button(root, message('en', 'popup_addCode'))).toBeNull()
    expect(text(root)).not.toContain(message('en', 'popup_linkCode'))
  })

  it('shows its note, as written, and no Note heading when it has none', async () => {
    const noted = login({
      id: 'l8',
      name: 'Noted',
      note: 'Recovery email: sam@example.com\nAsk Alex for the PIN',
    })
    background.reset(
      unlockedHandlers(world({ logins: [noted, login({ id: 'l7', name: 'Plain' })] })),
    )
    const root = await openPopup()
    await click(button(root, 'Logins 2'))
    await click(button(root, 'Open Plain'))
    expect(root.querySelector('.note-text')).toBeNull()
    expect(text(root)).not.toContain(message('en', 'items_noteLabel'))
    await click(button(root, 'Back'))
    await click(button(root, 'Open Noted'))
    expect(text(root)).toContain(message('en', 'items_noteLabel'))
    // Its line breaks are kept (items.css keeps them with white-space: pre-wrap)
    expect(root.querySelector('.note-text')?.textContent).toBe(
      'Recovery email: sam@example.com\nAsk Alex for the PIN',
    )
  })

  it('shows no strength for a password its space hides', async () => {
    const hidden = login({
      id: 'l9',
      name: 'Team Vault',
      strength: undefined,
      previousPasswords: 2,
      passwordChangedAt: Date.parse('2026-10-01T12:00:00Z'),
      space: { id: 's1', name: 'Example Co', canEdit: true, passwordHidden: true },
    })
    background.reset(unlockedHandlers(world({ logins: [hidden] })))
    const root = await openPopup()
    await click(button(root, 'Logins 1'))
    await click(button(root, 'Open Team Vault'))
    expect(root.querySelector('.strength-line')).toBeNull()
    for (const level of [0, 1, 2, 3, 4]) {
      expect(text(root)).not.toContain(message('en', `popup_strength${level}`))
    }
    expect(text(root)).not.toContain('changed')
  })

  it('shows no strength for a login without a password', async () => {
    const bare = login({ id: 'l8', name: 'Door', hasPassword: false, strength: 0 })
    background.reset(unlockedHandlers(world({ logins: [bare] })))
    const root = await openPopup()
    await click(button(root, 'Logins 1'))
    await click(button(root, 'Open Door'))
    expect(root.querySelector('.strength-line')).toBeNull()
    expect(text(root)).not.toContain(message('en', 'popup_strength0'))
  })

  it('lists the backup codes left, copies one and marks it used', async () => {
    let left = 8
    background.reset({
      ...unlockedHandlers(world()),
      backupCodes: (() => [backup({ left })]) as never,
      useBackupCode: (() => {
        left -= 1
      }) as never,
    })
    const root = await openPopup()
    await openLogin(root, 'Orbit Cloud')
    expect(text(root)).toContain('8 of 10 left')
    await click(root.querySelector('button.link-row'))

    await click(button(root, 'Copy a recovery code of Orbit Cloud'))
    expect(background.of('copy')[0]?.args).toEqual({ what: 'backupCode', id: 'c1' })
    await click(button(root, 'Mark a recovery code of Orbit Cloud used'))
    expect(background.of('useBackupCode')[0]?.args).toEqual({ serviceId: 'c1' })
    expect(text(root)).toContain('7 of 10 left')
  })

  it('stops the “without its code” warning for a login', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      dismissFinding: (() => undefined) as never,
    })
    const root = await openPopup()
    await openLogin(root, 'Docs')
    expect(text(root)).toContain(message('en', 'popup_warnNoCode'))
    await click(button(root, 'Don’t warn for this login'))
    expect(background.of('dismissFinding')[0]?.args).toEqual({ findingId: 'noTwoStep:l3' })
  })

  it('offers Undo after the “without its code” warning is stopped', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      dismissFinding: (() => undefined) as never,
      restoreFinding: (() => undefined) as never,
    })
    const root = await openPopup()
    await openLogin(root, 'Docs')
    await click(button(root, 'Don’t warn for this login'))
    expect(text(root)).toContain(message('en', 'reports_dismissedDone'))
    await click(button(root, message('en', 'tools_undo')))
    expect(background.of('restoreFinding')[0]?.args).toEqual({ findingId: 'noTwoStep:l3' })
  })

  it('links a code to a login without one', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      linkCode: (() => undefined) as never,
    })
    const root = await openPopup()
    await openLogin(root, 'Docs')
    await choose(selectOf(root, 'Link an MFA code'), 'c2')
    expect(background.of('linkCode')[0]?.args).toEqual({ codeId: 'c2', loginId: 'l3' })
  })

  it('lists the sites remembered for it, with Forget', async () => {
    let remembered = ['id.orbitauth.net']
    background.reset({
      ...unlockedHandlers(world()),
      rememberedSites: (() => remembered) as never,
      forgetSite: (() => {
        remembered = []
      }) as never,
    })
    const root = await openPopup()
    await openLogin(root, 'Orbit Cloud')
    expect(text(root)).toContain('id.orbitauth.net')
    await click(button(root, 'Forget id.orbitauth.net'))
    expect(background.of('forgetSite')[0]?.args).toEqual({
      loginId: 'l1',
      host: 'id.orbitauth.net',
    })
    expect(text(root)).not.toContain('id.orbitauth.net')
  })

  it('deletes a login only after confirming', async () => {
    let logins = [orbitLogin, docs]
    background.reset({
      ...unlockedHandlers(world()),
      logins: (() => logins) as never,
      deleteLogin: ((args: { id: string }) => {
        logins = logins.filter((item) => item.id !== args.id)
      }) as never,
    })
    const root = await openPopup()
    await openLogin(root, 'Docs')
    await click(button(root, 'Delete login'))
    expect(text(root)).toContain(message('en', 'popup_deleteTitle'))
    expect(background.of('deleteLogin')).toHaveLength(0)

    await click(button(root, 'Delete'))
    expect(background.of('deleteLogin')[0]?.args).toEqual({ id: 'l3' })
    expect(button(root, 'Open Docs')).toBeNull()
  })

  it('offers no tool that asks for Premium on its backup codes', async () => {
    background.reset({
      ...unlockedHandlers(world({ backups: [backup()] })),
    })
    const root = await openPopup()
    await openLogin(root, 'Orbit Cloud')
    expect(text(root)).not.toMatch(/premium|upgrade|new codes|coverage|locked/i)
  })
})

describe('editing a login', () => {
  it('reads the password, saves the changes with the vault’s tags untouched and relinks the code', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      showPassword: (() => 'hunter2') as never,
      saveLogin: ((args: { id: string | null }) => ({ ...docs, id: args.id ?? 'new' })) as never,
      linkCode: (() => undefined) as never,
    })
    const root = await openPopup()
    await openLogin(root, 'Docs')
    await click(button(root, 'Edit'))
    expect(background.of('showPassword').at(-1)?.args).toEqual({ id: 'l3' })
    expect(input(root, 'Password')!.value).toBe('hunter2')

    await change(input(root, 'Username or email'), 'new@example.com')
    await change(input(root, 'Password'), 'n3w-secret')
    await choose(selectOf(root, 'MFA code'), 'c2')
    await submit(root.querySelector('form'))

    expect(background.of('saveLogin')[0]?.args).toMatchObject({
      id: 'l3',
      input: {
        name: 'Docs',
        username: 'new@example.com',
        password: 'n3w-secret',
        websites: ['https://docs.example.org'],
        tags: ['Personal'],
      },
    })
    expect(background.of('linkCode')[0]?.args).toEqual({ codeId: 'c2', loginId: 'l3' })
  })

  it('fills the password from Generate with the remembered choices', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      showPassword: (() => 'hunter2') as never,
      generate: (() => 'Gen3rated-Pass') as never,
    })
    const root = await openPopup()
    await openLogin(root, 'Docs')
    await click(button(root, 'Edit'))
    await click(button(root, 'Generate'))
    expect(input(root, 'Password')!.value).toBe('Gen3rated-Pass')
    expect(background.of('generate')[0]?.args).toMatchObject({
      options: { mode: 'random', length: 20 },
    })
    // Kept at once: the popup may close before the form is saved
    expect(background.of('rememberGenerated')[0]?.args).toEqual({
      value: 'Gen3rated-Pass',
      what: 'password',
      site: 'docs.example.org',
    })
  })

  it('refuses a login with neither a username nor a password', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      saveLogin: (() => docs) as never,
    })
    const root = await openPopup()
    await openLogin(root, 'Docs')
    await click(button(root, 'Edit'))
    await change(input(root, 'Username or email'), '')
    await change(input(root, 'Password'), '')
    await submit(root.querySelector('form'))
    expect(text(root)).toContain(message('en', 'popup_needsSecret'))
    expect(background.of('saveLogin')).toHaveLength(0)
  })
})

describe('adding a code', () => {
  const tab = {
    tabId: 4,
    address: 'https://docs.example.org/security',
    match: { site: 'example.org', logins: ['l3'], codes: [] },
  }

  const link = 'otpauth://totp/Docs:sam?secret=JBSWY3DPEHPK3PXP&issuer=Docs'
  const found = { otpauth: link, issuer: 'Docs', account: 'sam', website: 'example.org' }

  it('says when the page shows no code, and adds nothing', async () => {
    background.reset({
      ...unlockedHandlers(world({ tab })),
      readCodeFromTab: (() => null) as never,
    })
    const root = await openPopup()
    await addAnMfaCode(root)
    expect(background.of('readCodeFromTab')[0]?.args).toEqual({ tabId: 4 })
    expect(text(root)).toContain(message('en', 'popup_noCodeFound'))
    expect(background.of('addCodeFromLink')).toHaveLength(0)
  })

  it('shows the code found, with its name, and adds it on Add with the site as its website', async () => {
    const added = code({ id: 'new', issuer: 'Docs', account: 'sam', websites: ['example.org'] })
    background.reset({
      ...unlockedHandlers(world({ tab })),
      readCodeFromTab: (() => found) as never,
      addCodeFromLink: (() => added) as never,
      linkCode: (() => undefined) as never,
    })
    const root = await openPopup()
    await addAnMfaCode(root)
    expect(input(root, 'Name')?.value).toBe('Docs')
    // Nothing is added until the person says so
    expect(background.of('addCodeFromLink')).toHaveLength(0)

    await click(button(root, 'Add'))
    expect(background.of('addCodeFromLink')[0]?.args).toEqual({
      otpauth: link,
      website: 'example.org',
    })
    expect(text(root)).toContain('Added Docs · sam')

    // Home opens on Logins, so going back shows the list the new code is in
    await click(button(root, 'Back'))
    const shown = root.querySelector('[role="tablist"].many [role="tab"][aria-selected="true"]')
    expect(shown?.textContent).toContain(message('en', 'popup_codes'))
  })

  it('adds the code under the name the person typed, linked to the site’s login when asked', async () => {
    const added = code({ id: 'new', issuer: 'Docs 2', account: 'sam' })
    background.reset({
      ...unlockedHandlers(world({ tab })),
      readCodeFromTab: (() => found) as never,
      addCodeFromLink: (() => added) as never,
    })
    const root = await openPopup()
    await addAnMfaCode(root)
    await change(input(root, 'Name'), 'Docs 2')
    const toggle = root.querySelector<HTMLInputElement>('input[role="switch"]')
    expect(text(root)).toContain('Link to the Docs login')
    await click(toggle)
    await click(button(root, 'Add'))
    const args = background.of('addCodeFromLink')[0]?.args as { otpauth: string; linkTo: string }
    expect(args.linkTo).toBe('l3')
    expect(new URL(args.otpauth).searchParams.get('issuer')).toBe('Docs 2')
    expect(new URL(args.otpauth).searchParams.get('secret')).toBe('JBSWY3DPEHPK3PXP')
    expect(text(root)).toContain(message('en', 'popup_codeLinkedTo', ['Docs']))
  })

  it('names the account already holding the code found, and offers no Add', async () => {
    background.reset({
      ...unlockedHandlers(world({ tab })),
      readCodeFromTab: (() => ({ ...found, existing: spare })) as never,
    })
    const root = await openPopup()
    await addAnMfaCode(root)
    expect(text(root)).toContain(message('en', 'popup_codeAlready', ['Spare', 'sam']))
    expect(root.querySelector('input[role="switch"]')).toBeNull()
    expect(background.of('addCodeFromLink')).toHaveLength(0)
  })

  it('adds a pasted otpauth link', async () => {
    const link = 'otpauth://totp/Orbit:sam?secret=JBSWY3DPEHPK3PXP&issuer=Orbit'
    background.reset({
      ...unlockedHandlers(world()),
      addCodeFromLink: (() => code({ id: 'o', issuer: 'Orbit', account: 'sam' })) as never,
    })
    const root = await openPopup()
    await addAnMfaCode(root)
    await change(input(root, 'Paste an otpauth:// link'), link)
    await submit(root.querySelectorAll('form')[0] ?? null)
    expect(background.of('addCodeFromLink')[0]?.args).toEqual({ otpauth: link })
    expect(text(root)).toContain('Added Orbit · sam')
  })

  it('names the account already holding a code, and adds nothing', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      addCodeFromLink: (() => {
        throw new Error('That code is already the Orbit Cloud account.')
      }) as never,
    })
    const root = await openPopup()
    await addAnMfaCode(root)
    await change(input(root, 'Paste an otpauth:// link'), 'otpauth://totp/x?secret=AAAA')
    await submit(root.querySelectorAll('form')[0] ?? null)
    expect(text(root)).toContain('That code is already the Orbit Cloud account.')
    expect(text(root)).not.toContain('Added')
  })
})

describe('the security page', () => {
  const reportOf =
    (over: Partial<SecurityReport> = {}) =>
    () =>
      securityReport({
        findings: [
          finding({
            id: 'reused:l1,l2',
            kind: 'reused',
            itemIds: ['l1', 'l2'],
            detail: { size: 2 },
          }),
          finding({
            id: 'noTwoStep:l3',
            kind: 'noTwoStep',
            severity: 'medium',
            itemIds: ['l3'],
            detail: { domain: 'docs.example', documentation: 'https://help.docs.example/two-step' },
          }),
        ],
        ...over,
      })

  const openSecurity = async (logins = 3) => {
    const root = await openPopup()
    await click(button(root, `Logins ${logins}`))
    await click(
      [...root.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Security')) ??
        null,
    )
    return root
  }

  it('lists each kind of finding with its count, and dismisses one', async () => {
    const linear = login({ id: 'l2', name: 'Linear' })
    background.reset({
      ...unlockedHandlers(world({ logins: [orbitLogin, linear, docs] })),
      securityReport: reportOf() as never,
      dismissFinding: (() => undefined) as never,
    })
    const root = await openSecurity()
    expect(text(root)).toContain('Reused passwords · 1')
    expect(text(root)).toContain('Inactive two-step sign-in · 1')
    expect(text(root)).not.toContain('Weak passwords')
    expect(text(root)).toContain(message('en', 'reports_detailReused', ['2']))
    expect(text(root)).toContain(message('en', 'popup_breachOff'))

    await click(button(root, message('en', 'reports_dismissOf', ['Docs'])))
    expect(background.of('dismissFinding')[0]?.args).toEqual({ findingId: 'noTwoStep:l3' })
  })

  it('says a finding was dismissed, with an Undo that brings it back', async () => {
    background.reset({
      ...unlockedHandlers(world({ logins: [orbitLogin, docs] })),
      securityReport: reportOf() as never,
      dismissFinding: (() => undefined) as never,
      restoreFinding: (() => undefined) as never,
    })
    const root = await openSecurity(2)
    await click(button(root, message('en', 'reports_dismissOf', ['Docs'])))
    expect(text(root)).toContain(message('en', 'reports_dismissedDone'))
    expect(background.of('restoreFinding')).toHaveLength(0)
    await click(button(root, message('en', 'tools_undo')))
    expect(background.of('restoreFinding')[0]?.args).toEqual({ findingId: 'noTwoStep:l3' })
    // The page asks for the report again after each
    expect(background.of('securityReport').length).toBeGreaterThanOrEqual(3)
  })

  it('says a dismissal of a read-only login stays on this browser', async () => {
    const shared = login({ ...docs, space: { id: 's1', name: 'Team', canEdit: false } })
    background.reset({
      ...unlockedHandlers(world({ logins: [orbitLogin, shared] })),
      securityReport: reportOf() as never,
      dismissFinding: (() => undefined) as never,
    })
    const root = await openSecurity(2)
    await click(button(root, message('en', 'reports_dismissOf', ['Docs'])))
    expect(text(root)).toContain(message('en', 'reports_dismissedDevice'))
    expect(button(root, message('en', 'tools_undo'))).not.toBeNull()
  })

  it('links the two-step documentation only when it is an https address', async () => {
    const insecure = finding({
      id: 'noTwoStep:l3',
      kind: 'noTwoStep',
      severity: 'medium',
      itemIds: ['l3'],
      detail: { domain: 'docs.example', documentation: 'javascript:alert(1)' },
    })
    background.reset({
      ...unlockedHandlers(world({ logins: [orbitLogin, docs] })),
      securityReport: (() => securityReport({ findings: [insecure] })) as never,
    })
    let root = await openSecurity(2)
    expect(root.querySelector('a[href^="javascript"]')).toBeNull()
    expect(root.querySelector('a[href^="https://help"]')).toBeNull()
    unmountAll()

    background.reset({
      ...unlockedHandlers(world({ logins: [orbitLogin, docs] })),
      securityReport: reportOf() as never,
    })
    root = await openSecurity(2)
    const docsLink = root.querySelector<HTMLAnchorElement>('a[href^="https://help.docs.example"]')
    expect(docsLink?.rel).toBe('noopener noreferrer')
    expect(docsLink?.target).toBe('_blank')
  })

  it('asks before it switches a login to https', async () => {
    const unsecured = finding({
      id: 'unsecured:l1',
      kind: 'unsecured',
      itemIds: ['l1'],
      detail: { uris: ['http://orbit-cloud.com/login'] },
    })
    background.reset({
      ...unlockedHandlers(world({ logins: [orbitLogin] })),
      securityReport: (() => securityReport({ findings: [unsecured] })) as never,
      switchToHttps: (() => ({ changed: 1 })) as never,
    })
    const root = await openSecurity(1)
    expect(text(root)).toContain('http://orbit-cloud.com/login')
    await click(button(root, message('en', 'reports_switchToHttpsOf', ['Orbit Cloud'])))
    expect(background.of('switchToHttps')).toHaveLength(0)
    expect(text(root)).toContain(message('en', 'reports_switchBody'))
    const confirm = root.querySelector<HTMLElement>('.confirm')!
    await click(button(confirm, message('en', 'reports_switchToHttps')))
    expect(background.of('switchToHttps')[0]?.args).toEqual({ loginId: 'l1' })
  })

  it('does not offer "Switch to https" for a login the person may only read', async () => {
    const unsecured = finding({
      id: 'unsecured:l1',
      kind: 'unsecured',
      itemIds: ['l1'],
      detail: { uris: ['http://orbit-cloud.com/login'] },
    })
    const shared = login({ ...orbitLogin, space: { id: 's1', name: 'Team', canEdit: false } })
    background.reset({
      ...unlockedHandlers(world({ logins: [shared] })),
      securityReport: (() => securityReport({ findings: [unsecured] })) as never,
    })
    const root = await openSecurity(1)
    expect(text(root)).toContain('http://orbit-cloud.com/login')
    expect(button(root, message('en', 'reports_switchToHttpsOf', ['Orbit Cloud']))).toBeNull()
    // Dismissing stays possible: it is kept on this browser
    expect(button(root, message('en', 'reports_dismissOf', ['Orbit Cloud']))).not.toBeNull()
  })

  it('offers "Check now" only while a check is on, and shows the attributions', async () => {
    background.reset({
      ...unlockedHandlers(world({ logins: [orbitLogin] })),
      securityReport: (() => securityReport()) as never,
    })
    let root = await openSecurity(1)
    expect(text(root)).not.toContain('Check now')
    expect(text(root)).toContain(message('en', 'reports_creditHibp'))
    expect(text(root)).toContain(message('en', 'reports_credit2fa'))
    expect(text(root)).toContain(message('en', 'popup_healthNone'))
    unmountAll()

    const on = reportSettings({ leakCheck: true, leakDevice: 'confirmed' })
    background.reset({
      ...unlockedHandlers(world({ logins: [orbitLogin], reports: on })),
      securityReport: (() => securityReport({ settings: on })) as never,
      checkNow: (() => ({
        at: 1,
        passwords: { on: true, breached: 2, failed: 1 },
        lists: { on: false, checked: false, updated: false },
      })) as never,
    })
    root = await openSecurity(1)
    expect(text(root)).not.toContain(message('en', 'popup_breachOff'))
    await click(button(root, 'Check now'))
    expect(background.of('checkNow')).toHaveLength(1)
    expect(text(root)).toContain(message('en', 'tools_checkedPasswords', ['2', '1']))
  })

  it('asks this device once when the check was turned on elsewhere, and sends nothing until it says so', async () => {
    const elsewhere = reportSettings({ leakCheck: true })
    background.reset({
      ...unlockedHandlers(world({ logins: [orbitLogin], reports: elsewhere })),
      securityReport: (() => securityReport({ settings: elsewhere })) as never,
      decideLeakCheck: (() =>
        reportSettings({ leakCheck: true, leakDevice: 'confirmed' })) as never,
    })
    const root = await openSecurity(1)
    expect(text(root)).toContain(message('en', 'reports_bannerTitle'))
    expect(text(root)).toContain(message('en', 'reports_notCheckedHere'))
    await click(button(root, message('en', 'reports_turnOnHere')))
    expect(background.of('decideLeakCheck')[0]?.args).toEqual({ confirmed: true })
  })

  it('records "Not on this device" without turning the synced check off', async () => {
    const elsewhere = reportSettings({ leakCheck: true })
    background.reset({
      ...unlockedHandlers(world({ logins: [orbitLogin], reports: elsewhere })),
      securityReport: (() => securityReport({ settings: elsewhere })) as never,
      decideLeakCheck: (() => reportSettings({ leakCheck: true, leakDevice: 'declined' })) as never,
    })
    const root = await openSecurity(1)
    await click(button(root, message('en', 'reports_notOnThisDevice')))
    expect(background.of('decideLeakCheck')[0]?.args).toEqual({ confirmed: false })
    expect(background.of('saveReportSettings')).toHaveLength(0)
  })
})

describe('the generator', () => {
  const open = async () => {
    const root = await openPopup()
    await click(button(root, 'Generator'))
    return root
  }

  it('opens at the app’s defaults and copies the password it made', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      generate: (() => 'Xy7!made-password') as never,
    })
    const root = await open()
    expect(input(root, 'Length')?.value).toBe('20')
    expect(root.querySelector('output')?.textContent).toBe('Xy7!made-password')
    expect(background.of('generate')[0]?.args).toEqual({
      options: {
        mode: 'random',
        length: 20,
        lowercase: true,
        uppercase: true,
        digits: true,
        symbols: true,
        avoidLookAlikes: true,
      },
    })
    await click(button(root, 'Copy'))
    expect(background.of('copy')[0]?.args).toEqual({
      what: 'generated',
      id: 'generator',
      value: 'Xy7!made-password',
    })
    expect(background.of('rememberGenerated')[0]?.args).toEqual({
      value: 'Xy7!made-password',
      what: 'password',
    })
  })

  it('remembers the length in this browser, and opens at it later', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      generate: (() => 'abc') as never,
    })
    let root = await open()
    await change(input(root, 'Length'), '32')
    expect(background.of('generate').at(-1)?.args).toMatchObject({ options: { length: 32 } })
    expect(fake.storage['kemlock_popup_generator']).toMatchObject({ length: 32, mode: 'random' })
    unmountAll()

    root = await open()
    expect(input(root, 'Length')?.value).toBe('32')
  })

  it('makes a passphrase of the app’s defaults', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      generate: (() => 'alpha-bravo-charlie-delta-echo') as never,
    })
    const root = await open()
    await click(root.querySelector('input[type="radio"][value="passphrase"]'))
    expect(input(root, 'Words')?.value).toBe('5')
    expect(background.of('generate').at(-1)?.args).toEqual({
      options: {
        mode: 'passphrase',
        words: 5,
        separator: '-',
        capitalize: false,
        includeNumber: false,
      },
    })
  })
})

describe('recently generated passwords', () => {
  it('lists them with their site, copies one and saves it as a login', async () => {
    const at = Date.parse('2026-11-20T09:30:00Z')
    background.reset({
      ...unlockedHandlers(world()),
      generate: (() => 'abc') as never,
      recentPasswords: (() => [
        { value: 'pw-recent-1', at, site: 'https://id.example.com' },
      ]) as never,
      saveLogin: (() => docs) as never,
    })
    const root = await openPopup()
    await click(button(root, 'Generator'))
    await click(button(root, 'Recently generated'))
    expect(text(root)).toContain('id.example.com')
    expect(text(root)).not.toContain('pw-recent-1')

    await click(button(root, 'Copy the password of id.example.com'))
    expect(background.of('copy')[0]?.args).toEqual({
      what: 'generated',
      id: String(at),
      value: 'pw-recent-1',
    })

    await click(button(root, 'Save the password of id.example.com as a login'))
    expect(input(root, 'Password')!.value).toBe('pw-recent-1')
    await submit(root.querySelector('form'))
    expect(background.of('saveLogin')[0]?.args).toMatchObject({
      id: null,
      input: {
        name: 'id.example.com',
        password: 'pw-recent-1',
        websites: ['https://id.example.com'],
      },
    })
  })
})
