// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  controlsIn,
  elementsAtPoint,
  fieldNames,
  mayChangeFields,
  pageGeometry,
  readFields,
  viewportOf,
  type Geometry,
} from './dom'
import { findCodeFields, findLoginFields } from './fields'

/** A layout for jsdom, which has none: each field a box in view, unless a test moves it off screen. */
function layout(offScreen: Element[] = []): Geometry {
  return {
    rect: (element) =>
      offScreen.includes(element)
        ? { left: -10000, top: 0, width: 200, height: 30 }
        : { left: 10, top: 10, width: 200, height: 30 },
    elementsAt: () => [],
    viewport: () => ({ width: 1280, height: 800 }),
  }
}

function page(html: string) {
  document.body.innerHTML = html
}

const $ = (selector: string) => document.querySelector(selector) as HTMLInputElement

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('readFields', () => {
  it('reads what a field says, its labels and what screen readers read', () => {
    page(`
      <label for="email">Work email</label>
      <input id="email" name="login" placeholder="you@example.com" autocomplete="Username email">
      <span id="hint">Six digits from your app</span>
      <input name="otp" inputmode="Numeric" maxlength="6" aria-label="Code" aria-labelledby="hint">
      <label>Password <input type="password" name="pw" passwordrules="minlength: 12;"></label>`)
    const names = fieldNames()
    const fields = readFields(document, names, layout())
    expect(fields).toEqual([
      {
        id: 'f1',
        tag: 'input',
        type: 'text',
        autocomplete: ['username', 'email'],
        words: ['login', 'email', 'you@example.com', 'Work email'],
        crowded: true,
        visible: true,
        focused: false,
      },
      {
        id: 'f2',
        tag: 'input',
        type: 'text',
        autocomplete: [],
        inputMode: 'numeric',
        maxLength: 6,
        words: ['otp', 'Code', 'Six digits from your app'],
        crowded: true,
        visible: true,
        focused: false,
      },
      {
        id: 'f3',
        tag: 'input',
        type: 'password',
        autocomplete: [],
        words: ['pw', 'Password'],
        passwordRules: 'minlength: 12;',
        visible: true,
        focused: false,
      },
    ])
    // A field keeps its name while the page lives
    expect(names($('[name=pw]'))).toBe('f3')
  })

  it('reads the title and the text that describes a field apart from what it says of itself', () => {
    page(`
      <input name="a" title="Your user ID" aria-describedby="hint other">
      <span id="hint">We never share your email</span>
      <span id="other">${'Used to sign in. '.repeat(10)}</span>`)
    const [a] = readFields(document, fieldNames(), layout())
    expect(a.words).toEqual(['a'])
    expect(a.hints).toEqual([
      'Your user ID',
      'We never share your email',
      'Used to sign in. '.repeat(10).trim().slice(0, 80),
    ])
  })

  it('says what its form says of itself, and whether other fields are typed in beside it', () => {
    page(`
      <form id="mc-embedded-subscribe-form" class="validate" action="/list/subscribe">
        <input name="EMAIL" type="email">
        <input name="b_hidden" type="text" style="display: none">
        <input type="submit" value="Subscribe">
      </form>
      <form name="comment"><input name="author"><input name="mail" type="email"><textarea name="c"></textarea></form>`)
    const hide = $('[name=b_hidden]')
    const geometry: Geometry = {
      ...layout(),
      rect: (element) =>
        element === hide
          ? { left: 0, top: 0, width: 0, height: 0 }
          : { left: 10, top: 10, width: 200, height: 30 },
    }
    const [email, hidden, author, mail] = readFields(document, fieldNames(), geometry)
    expect(email.formWords).toEqual([
      'mc-embedded-subscribe-form',
      'validate',
      '/list/subscribe',
      'Subscribe',
    ])
    // A hidden field of its form is none the person types in
    expect(email.crowded).toBeUndefined()
    expect(hidden.visible).toBe(false)
    expect(author.formWords).toEqual(['comment'])
    expect(author.crowded).toBe(true)
    expect(mail.crowded).toBe(true)
  })

  it('counts the fields of the frame beside one in no form, and a locked field for none', () => {
    page('<input name="a"><input name="b" readonly><input name="c" disabled>')
    const [a] = readFields(document, fieldNames(), layout())
    expect(a.crowded).toBeUndefined()
    expect(a.formWords).toBeUndefined()
    page('<input name="a"><input name="b">')
    expect(readFields(document, fieldNames(), layout())[0].crowded).toBe(true)
  })

  it('does not compare each of many hidden fields with every other', () => {
    page(`<form>${'<input style="display: none">'.repeat(200)}</form>`)
    const asked = vi.spyOn(HTMLInputElement.prototype, 'matches')
    const fields = readFields(document, fieldNames(), layout())
    expect(fields.some((field) => field.crowded)).toBe(false)
    expect(asked.mock.calls.filter(([selector]) => selector === ':disabled').length).toBeLessThan(
      1000,
    )
    asked.mockRestore()
  })

  it('leaves out inputs that take no text, and says which field is in focus', () => {
    page(`
      <input type="hidden" name="csrf" value="x">
      <input type="checkbox" name="remember">
      <input type="submit" value="Sign in">
      <input name="user">`)
    $('[name=user]').focus()
    const fields = readFields(document, fieldNames(), layout())
    expect(fields.map((f) => [f.words[0], f.focused])).toEqual([['user', true]])
  })

  it('reads fields inside an open shadow root', () => {
    page('<sign-in-form></sign-in-form>')
    const shadow = document.querySelector('sign-in-form')!.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<label for="c">Verification code</label><input id="c" inputmode="numeric">'
    const fields = readFields(document, fieldNames(), layout())
    expect(fields.map((f) => f.words)).toEqual([['c', 'Verification code']])
    expect(findCodeFields(fields)).toEqual([{ id: 'f1', character: null }])
  })
})

describe('elementsAtPoint', () => {
  /** jsdom has no layout: each root answers a point with the list given. */
  function answers(root: Document | ShadowRoot, list: Element[]) {
    Object.defineProperty(root, 'elementsFromPoint', { configurable: true, value: () => list })
  }

  // Authentik's sign-in: the field two web components deep, as the browser draws it
  function authentik() {
    page('<ak-flow-executor></ak-flow-executor>')
    const executor = document.querySelector('ak-flow-executor')!
    const outer = executor.attachShadow({ mode: 'open' })
    outer.innerHTML = '<ak-stage-identification></ak-stage-identification>'
    const stage = outer.querySelector('ak-stage-identification')!
    const inner = stage.attachShadow({ mode: 'open' })
    inner.innerHTML =
      '<form><input id="ak-identifier-input" name="uidField" autocomplete="username webauthn"></form>'
    const input = inner.querySelector('input')!
    const form = inner.querySelector('form')!
    const { body, documentElement } = document
    answers(document, [executor, body, documentElement])
    answers(outer, [stage, executor, body, documentElement])
    answers(inner, [input, form, stage, executor, body, documentElement])
    return { executor, stage, input, form }
  }

  afterEach(() => {
    delete (document as { elementsFromPoint?: unknown }).elementsFromPoint
  })

  it('goes into open shadow roots, the innermost element first', () => {
    const { executor, stage, input, form } = authentik()
    expect(elementsAtPoint(document, 50, 20)).toEqual([
      input,
      form,
      stage,
      executor,
      document.body,
      document.documentElement,
    ])
  })

  it("takes a field inside a web component for seen, not covered by its own host (Authentik's sign-in)", () => {
    authentik()
    const geometry: Geometry = { ...layout(), elementsAt: pageGeometry(document).elementsAt }
    const fields = readFields(document, fieldNames(), geometry)
    expect(fields.map((f) => [f.words[0], f.visible])).toEqual([['uidField', true]])
    expect(findLoginFields(fields)).toMatchObject({ username: 'f1' })
  })

  it("opens a web component under one of Kemlock's own hosts too (the menu's edge over a short field)", () => {
    const { executor, stage, input, form } = authentik()
    const menu = document.createElement('div')
    menu.attachShadow({ mode: 'closed' })
    document.body.append(menu)
    answers(document, [menu, executor, document.body, document.documentElement])
    const below = elementsAtPoint(document, 50, 20).filter((element) => element !== menu)
    expect(below.slice(0, 4)).toEqual([input, form, stage, executor])
  })

  it('stops at a host whose root has nothing of its own at the point', () => {
    page('<x-card></x-card>')
    const host = document.querySelector('x-card')!
    const root = host.attachShadow({ mode: 'open' })
    answers(document, [host, document.body])
    answers(root, [host, document.body])
    expect(elementsAtPoint(document, 1, 1)).toEqual([host, document.body])
  })

  it("keeps a field its own host paints over covered (a field at z-index -1 behind the host's background)", () => {
    const { executor, stage } = authentik()
    const { body, documentElement } = document
    answers(executor.shadowRoot!, [executor, stage, body, documentElement])
    expect(elementsAtPoint(document, 50, 20)).toEqual([executor, body, documentElement])
    const geometry: Geometry = { ...layout(), elementsAt: pageGeometry(document).elementsAt }
    expect(readFields(document, fieldNames(), geometry).map((f) => f.visible)).toEqual([false])
  })

  it('leaves a closed root shut', () => {
    page('<x-closed></x-closed>')
    const host = document.querySelector('x-closed')!
    host.attachShadow({ mode: 'closed' }).innerHTML = '<input>'
    answers(document, [host, document.body])
    expect(elementsAtPoint(document, 1, 1)).toEqual([host, document.body])
  })

  it('a field a page element covers stays covered', () => {
    const { input } = authentik()
    const cover = document.createElement('div')
    document.body.append(cover)
    answers(document, [cover, document.body, document.documentElement])
    const geometry: Geometry = { ...layout(), elementsAt: pageGeometry(document).elementsAt }
    const fields = readFields(document, fieldNames(), geometry)
    expect(fields.map((f) => f.visible)).toEqual([false])
    expect(input.isConnected).toBe(true)
  })
})

describe('the page, read and judged', () => {
  const read = (geometry = layout()) => readFields(document, fieldNames(), geometry)

  it('finds a code field by its aria-label', () => {
    page('<input name="field_7" inputmode="numeric" aria-label="Two-factor code">')
    expect(findCodeFields(read())).toEqual([{ id: 'f1', character: null }])
  })

  it('finds a code field by its label', () => {
    page('<label for="c">Code de vérification</label><input id="c" maxlength="6">')
    expect(findCodeFields(read())).toEqual([{ id: 'f1', character: null }])
  })

  it('puts a digit in each of six boxes', () => {
    page(Array.from({ length: 6 }, () => '<input maxlength="1" inputmode="numeric">').join(''))
    expect(findCodeFields(read())).toEqual(
      Array.from({ length: 6 }, (_, i) => ({ id: `f${i + 1}`, character: i })),
    )
  })

  it('leaves recovery and backup code fields alone', () => {
    page(`
      <label for="r">Recovery code</label><input id="r" maxlength="10">
      <input name="backup_code" inputmode="numeric" maxlength="8">
      <input name="code_secours" maxlength="8">`)
    expect(findCodeFields(read())).toEqual([])
  })

  it('leaves hidden fields alone, however they are hidden', () => {
    page(`
      <input name="otp" style="display: none">
      <div style="display: none"><input name="otp"></div>
      <div style="visibility: hidden"><input name="otp"></div>
      <div style="opacity: 0.3"><div style="opacity: 0.2"><input name="otp"></div></div>
      <input name="otp" class="moved">
      <input name="otp" class="covered"><div class="cover"></div>`)
    const geometry = layout([$('.moved')])
    const covered = $('.covered')
    const cover = document.querySelector('.cover')!
    const withCover: Geometry = {
      ...geometry,
      elementsAt: () => [cover],
      rect: (element) =>
        element === covered
          ? { left: 10, top: 300, width: 200, height: 30 }
          : geometry.rect(element),
    }
    const fields = read(withCover)
    expect(fields.map((f) => f.visible)).toEqual([false, false, false, false, false, false])
    expect(findCodeFields(fields)).toEqual([])
  })

  it('takes a field faded only a little as visible', () => {
    page('<div style="opacity: 0.5"><input name="otp"></div>')
    expect(read()[0].visible).toBe(true)
  })

  it('takes a field whose label is on top at its centre as visible', () => {
    page('<label><span>Code</span><input name="otp"></label>')
    const label = document.querySelector('label')!
    expect(read({ ...layout(), elementsAt: () => [label] })[0].visible).toBe(true)
  })

  it('reads a sign-in in two steps: the email first, then the password', () => {
    page('<input type="email" name="identifier" autocomplete="username"><button>Next</button>')
    expect(findLoginFields(read())).toMatchObject({ username: 'f1', password: null })
    page(
      '<input type="password" name="Passwd" autocomplete="current-password"><button>Sign in</button>',
    )
    expect(findLoginFields(read())).toMatchObject({
      username: null,
      password: 'f1',
      newPasswords: [],
    })
  })

  it("takes the field a page offers passkeys in for the username, its password hidden till the next step (Amazon's)", () => {
    page(`
      <form>
        <input type="text" name="email" autocomplete="webauthn" inputmode="email">
        <input type="password" name="password" style="display: none">
        <button>Continue</button>
      </form>`)
    expect(findLoginFields(read())).toMatchObject({ username: 'f1', password: null })
    // A code field that offers passkeys is still a code field
    page('<input name="otp" autocomplete="one-time-code webauthn">')
    expect(findLoginFields(read())).toMatchObject({ username: null, password: null })
  })

  it("takes the lone field a first step's title or description says is the username, its password on the next page", () => {
    page(
      '<form><input type="text" name="field1" title="Username or email"><button>Next</button></form>',
    )
    expect(findLoginFields(read())).toMatchObject({ username: 'f1', password: null })
    page(`
      <input name="f" aria-describedby="d"><p id="d">Enter your login ID</p>
      <form><input name="q" placeholder="Search the help centre"></form>`)
    expect(findLoginFields(read())).toMatchObject({ username: 'f1', password: null })
    // Two fields that say it are no sign-in's first step
    page('<input name="email"><input name="signup" title="Your e-mail">')
    expect(findLoginFields(read())).toMatchObject({ username: null, password: null })
  })

  it('takes the first steps of Microsoft, Google and a bank, and no newsletter, comment or contact form', () => {
    const username = (html: string) => {
      page(html)
      return findLoginFields(read()).username
    }
    // Microsoft: one email field, hidden ones beside it, and a Next button
    expect(
      username(
        '<form><input type="email" name="loginfmt" aria-label="Email, phone, or Skype"><input type="hidden" name="ctx"><input type="submit" value="Next"></form>',
      ),
    ).toBe('f1')
    // Google: no form of its own
    expect(
      username('<div><input type="email" id="identifierId" aria-label="Email or phone"></div>'),
    ).toBe('f1')
    expect(
      username(
        '<form><label>Customer ID <input name="cid"></label><button>Continue</button></form>',
      ),
    ).toBe('f1')
    expect(
      username(
        '<form id="mc-embedded-subscribe-form"><input id="mce-EMAIL" type="email"><label for="mce-EMAIL">Email Address</label><button>Join</button></form>',
      ),
    ).toBeNull()
    expect(
      username('<form><input name="email" type="email"><button>Subscribe</button></form>'),
    ).toBeNull()
    expect(
      username(
        '<form action="/wp-comments-post.php"><input name="author"><input name="email" type="email"><textarea name="comment"></textarea></form>',
      ),
    ).toBeNull()
    expect(
      username(
        '<form class="contact-form"><input name="email" type="email"><button>Send</button></form>',
      ),
    ).toBeNull()
    expect(
      username('<form><input name="friend_email" type="email"><button>Send</button></form>'),
    ).toBeNull()
    expect(
      username(
        '<form><input name="email" aria-label="Recovery email"><button>Next</button></form>',
      ),
    ).toBeNull()
    expect(
      username('<form><input name="email" placeholder="Gift voucher email"></form>'),
    ).toBeNull()
  })

  it("doesn't let a help text change what a password or a first step is", () => {
    page(`
      <input type="password" name="pw" autocomplete="current-password" aria-describedby="d">
      <p id="d">Enter your current password to confirm the change</p>`)
    expect(findLoginFields(read())).toMatchObject({ password: 'f1', newPasswords: [] })
    page(`
      <form><input type="email" name="email" aria-describedby="d"><button>Next</button></form>
      <p id="d">Forgot your username? Use the link below</p>`)
    expect(findLoginFields(read())).toMatchObject({ username: 'f1', password: null })
  })

  it("doesn't take an email field alone for a username when it doesn't say so", () => {
    page('<input type="email" name="newsletter">')
    expect(findLoginFields(read())).toMatchObject({ username: null, password: null })
  })

  it('tells a sign-up form: the username, a new password and its confirmation', () => {
    page(`
      <input name="user" placeholder="Username">
      <input type="password" name="password" maxlength="32">
      <input type="password" name="confirm_password" maxlength="64">`)
    expect(findLoginFields(read())).toEqual({
      username: 'f1',
      password: null,
      newPasswords: ['f2', 'f3'],
      focused: null,
      newPasswordMaxLength: 32,
      newPasswordRules: null,
    })
  })
})

describe('viewportOf', () => {
  // jsdom has no scrolling element; a browser's, in standards mode, is the root
  beforeEach(() =>
    Object.defineProperty(document, 'scrollingElement', {
      configurable: true,
      get: () => document.documentElement,
    }),
  )
  afterEach(() => Reflect.deleteProperty(document, 'scrollingElement'))
  const client = (width: number, height: number) => {
    vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width)
    vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(height)
  }
  afterEach(() => vi.restoreAllMocks())

  it("leaves out the page's scroll bars, where a card placed against the window's edge was found covered", () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(2559)
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(1352)
    client(2544, 1337)
    expect(viewportOf(document)).toEqual({ width: 2544, height: 1337 })
    expect(pageGeometry(document).viewport()).toEqual({ width: 2544, height: 1337 })
  })

  it('takes the window when the page has no size of its own to give', () => {
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1280)
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800)
    client(0, 0)
    expect(viewportOf(document)).toEqual({ width: 1280, height: 800 })
  })
})

describe('one walk of the page', () => {
  it('gathers the fields in page order, through open shadow roots, and says whether there is one', () => {
    page('<input name="a"><div id="h"></div><select name="c"></select><input type="submit">')
    expect(controlsIn(document).shadowed).toBe(false)
    $('#h').attachShadow({ mode: 'open' }).innerHTML = '<textarea name="b"></textarea>'
    const found = controlsIn(document)
    expect(found.fields.map((field) => field.name)).toEqual(['a', 'b', 'c'])
    expect(found.shadowed).toBe(true)
  })
})

describe('what a change to the page can change', () => {
  const changes = (change: () => void, known: Element[] = []) => {
    const observer = new MutationObserver(() => {})
    observer.observe(document.body, { childList: true, subtree: true, attributes: true })
    change()
    const records = observer.takeRecords()
    observer.disconnect()
    return mayChangeFields(records, known)
  }
  const style = (selector: string) => () => $(selector).setAttribute('style', 'left: 1px')

  beforeEach(() =>
    page(`
      <div id="feed"><span id="spinner"></span></div>
      <div id="modal"><form id="f"><input name="a"><button id="go"></button></form></div>
      <div id="host"></div>`),
  )

  it('leaves alone an animation and new text far from any field', () => {
    expect(changes(style('#spinner'))).toBe(false)
    expect(changes(() => $('#feed').insertAdjacentHTML('beforeend', '<p>Hello</p>'))).toBe(
      false,
    )
    expect(changes(() => ($('#spinner').textContent = '12:00'))).toBe(false)
  })

  it('reads again for a field that appears, is shown or is described anew', () => {
    expect(changes(style('#modal'))).toBe(true)
    expect(changes(() => $('#modal').classList.add('open'))).toBe(true)
    expect(changes(() => $('#feed').insertAdjacentHTML('beforeend', '<p><input></p>'))).toBe(
      true,
    )
    expect(changes(() => $('#feed').append(document.createElement('sign-in')))).toBe(true)
    expect(changes(() => ($('#go').textContent = 'Create account'))).toBe(true)
    expect(changes(() => $('#spinner').setAttribute('hidden', ''))).toBe(true)
    expect(changes(() => $('#f').remove())).toBe(true)
  })

  it('knows a found field inside a shadow root by what holds its host', () => {
    const shadow = $('#host').attachShadow({ mode: 'open' })
    shadow.innerHTML = '<input>'
    expect(changes(style('#host'), [shadow.querySelector('input')!])).toBe(true)
  })
})
