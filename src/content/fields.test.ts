import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { findCodeFields, findLoginFields, splitWords, type FieldDescription } from './fields'

// The cases FieldFinder.kt is held to, read here as the extension reads a
// web field (design decision 7).

interface FieldNode {
  id?: string
  autofillHints?: string[]
  htmlTag?: string
  htmlAttributes?: Record<string, string>
  idEntry?: string
  hint?: string
  contentDescription?: string
  inputType?: number
  maxLength?: number
  visible?: boolean
  isText?: boolean
  focused?: boolean
  webDomain?: string
  value?: string
  children?: FieldNode[]
}

interface FieldCase {
  name: string
  androidOnly?: string
  find: 'code' | 'login'
  manual?: boolean
  screen: FieldNode[]
  expect: Record<string, unknown>
}

const cases = (
  JSON.parse(
    readFileSync(new URL('../../test/fixtures/autofill/fields.json', import.meta.url), 'utf8'),
  ) as { cases: FieldCase[] }
).cases

/** Android's input type as the HTML type it stands for, for a view that isn't a web field. */
function typeOf(node: FieldNode): string {
  if (node.htmlTag !== undefined) return (node.htmlAttributes?.type ?? 'text').toLowerCase()
  const inputType = node.inputType ?? 0x1
  const kind = inputType & 0xf
  const variation = inputType & 0xff0
  if (kind === 0x1) {
    if ([0x80, 0xe0, 0x90].includes(variation)) return 'password'
    if ([0x20, 0xd0].includes(variation)) return 'email'
    return 'text'
  }
  if (kind === 0x2) return variation === 0x10 ? 'password' : 'number'
  if (kind === 0x3) return 'tel'
  return 'datetime'
}

/** A screen's fields in page order, each as the extension describes a web field. */
function describeScreen(screen: FieldNode[]): FieldDescription[] {
  const out: FieldDescription[] = []
  const walk = (node: FieldNode) => {
    if (node.id !== undefined && node.isText !== false) {
      const attributes = node.htmlAttributes ?? {}
      const maxLength = node.maxLength ?? -1
      const attributeMax = Number.parseInt(attributes.maxlength ?? '', 10)
      out.push({
        id: node.id,
        tag: (node.htmlTag ?? 'input').toLowerCase(),
        type: typeOf(node),
        autocomplete: (attributes.autocomplete ?? '').toLowerCase().split(' ').filter(Boolean),
        inputMode: attributes.inputmode?.toLowerCase(),
        maxLength:
          maxLength > 0 ? maxLength : Number.isNaN(attributeMax) ? undefined : attributeMax,
        words: [
          node.idEntry,
          node.hint,
          node.contentDescription,
          attributes.name,
          attributes.id,
          attributes.placeholder,
          attributes['aria-label'],
          attributes.label,
        ].filter((word): word is string => word !== undefined),
        passwordRules: attributes.passwordrules,
        visible: node.visible !== false,
        focused: node.focused === true,
      })
    }
    for (const child of node.children ?? []) walk(child)
  }
  screen.forEach(walk)
  return out
}

describe('the shared field cases', () => {
  it('are there, some for Android only', () => {
    expect(cases.length).toBeGreaterThan(40)
    expect(cases.some((c) => c.androidOnly)).toBe(true)
    expect(cases.some((c) => !c.androidOnly && c.find === 'code')).toBe(true)
    expect(cases.some((c) => !c.androidOnly && c.find === 'login')).toBe(true)
  })

  for (const c of cases.filter((c) => !c.androidOnly)) {
    it(c.name, () => {
      const fields = describeScreen(c.screen)
      if (c.find === 'code') {
        const found = findCodeFields(fields, c.manual === true)
        const expected = (c.expect.fields as [string, number | null][]).map(([id, character]) => ({
          id,
          character,
        }))
        expect(found).toEqual(expected)
      } else {
        const { webDomain: _, ...expected } = c.expect
        expect(findLoginFields(fields)).toEqual({
          ...expected,
          focused: expected.focused === null ? null : camel(expected.focused as string),
        })
      }
    })
  }
})

/** Kotlin's NEW_PASSWORD as the port's newPassword. */
const camel = (name: string) =>
  name.toLowerCase().replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())

describe('splitWords', () => {
  it('splits names at case changes, dashes, underscores and spaces', () => {
    expect(splitWords('twoFactorCode')).toEqual(['two', 'factor', 'code'])
    expect(splitWords('two_factor-code')).toEqual(['two', 'factor', 'code'])
    expect(splitWords('OTPCode')).toEqual(['otp', 'code'])
    expect(splitWords('Code de vérification')).toEqual(['code', 'de', 'verification'])
  })
})

describe("a sign-in's first step", () => {
  let next = 0
  const field = (words: string[], extra: Partial<FieldDescription> = {}): FieldDescription => ({
    id: `f${++next}`,
    tag: 'input',
    type: 'text',
    autocomplete: [],
    words,
    visible: true,
    focused: false,
    ...extra,
  })
  const usernameOf = (...fields: FieldDescription[]) => findLoginFields(fields).username

  it('takes the one text or email field that says it is the username, with no password on the page', () => {
    for (const words of [
      ['username'],
      ['user_name'],
      ['userId'],
      ['Login'],
      ['login-id'],
      ['Email address'],
      ['E-mail'],
      ['Identifiant'],
      ['Adresse courriel'],
      ["Nom d'utilisateur"],
    ]) {
      const lone = field(words)
      expect(usernameOf(lone), words.join()).toBe(lone.id)
    }
    // Its title or label is words too, and an email field with a name of its own is one
    const email = field(['signin-field'], { type: 'email' })
    expect(usernameOf(email)).toBe(email.id)
  })

  it('keeps the username when the person focuses an email field that says nothing outright', () => {
    // Focus is a rescan, and a focused email field is an anchor with no password or outright username to go with it
    const email = field(['email'], { type: 'email', focused: true })
    expect(findLoginFields([email])).toMatchObject({ username: email.id, focused: 'username' })
    const other = field(['signin-field'], { type: 'email', focused: true })
    expect(findLoginFields([other])).toMatchObject({ username: other.id, focused: 'username' })
    // Not for a field that is none: a focused newsletter field finds nothing
    const news = field(['newsletter'], { type: 'email', focused: true })
    expect(findLoginFields([news])).toMatchObject({ username: null, focused: null })
  })

  it('takes nothing from one of several fields of a form, or from a form that is a newsletter, a contact form or a comment', () => {
    expect(usernameOf(field(['email'], { crowded: true }))).toBeNull()
    for (const formWords of [
      ['mc-embedded-subscribe-form'],
      ['validate', 'Join', '/wp-comments-post.php?comment=1'],
      ['contact-form'],
      ['Reset password'],
    ])
      expect(usernameOf(field(['email'], { formWords })), formWords.join()).toBeNull()
    expect(usernameOf(field(['email'], { formWords: ['login-form', 'Next'] }))).not.toBeNull()
  })

  it('leaves out the fields of a gift, a friend, a recovery, a code, a coupon and a contact', () => {
    for (const words of [
      ['recipient_email'],
      ["Friend's email"],
      ['Recovery email'],
      ['Verification email code'],
      ['promo email'],
      ['Referral email'],
      ['Billing email'],
      ['Contact email'],
    ])
      expect(usernameOf(field(words)), words.join()).toBeNull()
  })

  it("takes a bank's customer id", () => {
    for (const words of [['Customer ID'], ['clientId'], ['Member ID'], ['customerid']]) {
      const lone = field(words)
      expect(usernameOf(lone), words.join()).toBe(lone.id)
    }
  })

  it('says it is the field the person is in', () => {
    const lone = field(['email'], { focused: true })
    expect(findLoginFields([lone])).toMatchObject({ username: lone.id, focused: 'username' })
  })

  it('takes nothing from a field that says nothing, a search, a newsletter, a captcha or a forgotten password', () => {
    for (const words of [['first_name'], ['q'], ['search email'], ['newsletter-email']])
      expect(usernameOf(field(words)), words.join()).toBeNull()
    for (const words of [['captcha email'], ['forgot_password_email'], ['Subscribe']])
      expect(usernameOf(field(words), field(['plain'])), words.join()).toBeNull()
    expect(usernameOf(field(['recherche']))).toBeNull()
    expect(usernameOf(field(['Courriel pour la newsletter']))).toBeNull()
    // An email field with no words at all is as the app's cases have it: nothing
    expect(usernameOf(field([], { type: 'email' }))).toBeNull()
  })

  it('takes nothing when two fields say it, or when a password is on the page', () => {
    expect(usernameOf(field(['email']), field(['username']))).toBeNull()
    expect(usernameOf(field(['email']), field(['confirm email'], { type: 'email' }))).toBeNull()
    const pw = field(['password'], { type: 'password' })
    // With a password the first-step rule is not the one that speaks
    expect(findLoginFields([field(['email']), pw]).username).not.toBeNull()
    // A password the person can't see yet (Amazon's, shown on the next step) is not on the page
    const hidden = field(['password'], { type: 'password', visible: false })
    const lone = field(['email'])
    expect(usernameOf(lone, hidden)).toBe(lone.id)
  })

  it('leaves other fields of the page alone', () => {
    const search = field(['search'])
    const lone = field(['email'])
    expect(usernameOf(search, lone)).toBe(lone.id)
  })

  it('does not take a code, a phone number or a number for the username', () => {
    expect(usernameOf(field(['login code'], { type: 'text', maxLength: 6 }))).toBeNull()
    expect(usernameOf(field(['login'], { type: 'tel' }))).toBeNull()
    expect(usernameOf(field(['login'], { type: 'number' }))).toBeNull()
    expect(usernameOf(field(['login'], { autocomplete: ['one-time-code'] }))).toBeNull()
  })
})
