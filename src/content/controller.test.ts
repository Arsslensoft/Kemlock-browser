// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Controller, type Call } from './controller'
import type { Geometry } from './dom'

let rectTop = 10

const geometry: Geometry = {
  rect: () => ({ left: 10, top: rectTop, width: 200, height: 30 }),
  elementsAt: () => [],
  viewport: () => ({ width: 1280, height: 800 }),
}

const nativeValue = (input: HTMLInputElement) =>
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.get!.call(input) as string

const $ = (selector: string) => document.querySelector(selector) as HTMLInputElement

const signIn = `
  <form id="login">
    <input name="email" autocomplete="username">
    <input type="password" name="pw" autocomplete="current-password">
    <button type="button" id="go">Sign in</button>
  </form>`

let buttons = true
let calls: { kind: string; args: unknown }[]
let controller: Controller

function make(isTop = true) {
  const call = vi.fn(async (kind: string, args: unknown) => {
    calls.push({ kind, args })
    if (kind === 'fields') return { buttons }
    if (kind === 'frame') return { tabId: 4, frameId: 0 }
    if (kind === 'openMenu') return { token: 'menu-tok' }
    return undefined
  }) as unknown as Call
  controller = new Controller({
    doc: document,
    call,
    pageUrl: 'chrome-extension://abc/src/menu/index.html',
    label: 'Fill with Klavidor',
    origin: 'https://orbit.test',
    isTop,
    geometry,
  })
  return controller
}

const sent = () => calls.filter((c) => c.kind === 'sent').map((c) => c.args)

beforeEach(() => {
  rectTop = 10
  buttons = true
  calls = []
  document.body.innerHTML = ''
})

afterEach(() => {
  controller?.stop()
})

describe('finding fields', () => {
  it("reports the frame's fields to the background and places a button in each", async () => {
    document.body.innerHTML = signIn
    const page = document.body.children.length
    await make().scan()
    expect(calls[0]).toEqual({
      kind: 'fields',
      args: {
        fields: [
          { id: 'f1', kind: 'username', form: 'g1' },
          { id: 'f2', kind: 'password', form: 'g1' },
        ],
      },
    })
    const added = Array.from(document.body.children).slice(page) as HTMLElement[]
    expect(added).toHaveLength(2)
    expect(added[0].style.getPropertyValue('--kemlock-show')).toBe('block')
    expect(added[0].style.getPropertyValue('--kemlock-width')).not.toBe('')
  })

  it('reports the fields again when asked, though they did not change', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    await c.scan()
    expect(calls.filter((call) => call.kind === 'fields')).toHaveLength(1)
    await c.reportAgain()
    const reports = calls.filter((call) => call.kind === 'fields')
    expect(reports).toHaveLength(2)
    expect(reports[1]).toEqual(reports[0])
  })

  it('places no button when the background says buttons are off', async () => {
    buttons = false
    document.body.innerHTML = signIn
    const page = document.body.children.length
    await make().scan()
    expect(document.body.children.length).toBe(page)
  })

  it('waits longer between scans of a page slow to read, but not for a field gone to', async () => {
    vi.useFakeTimers()
    document.body.innerHTML = signIn
    const c = make()
    const now = vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValueOnce(200)
    await c.scan()
    now.mockRestore()
    expect(c.quiet).toBe(false)
    const scan = vi.spyOn(c, 'scan')
    c.schedule()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(scan).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(scan).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('says nothing of a page with no fields, and nothing again when nothing changed', async () => {
    document.body.innerHTML = '<p>Hello</p>'
    const c = make()
    await c.scan()
    expect(calls).toEqual([])
    document.body.innerHTML = signIn
    await c.scan()
    await c.scan()
    expect(calls.filter((call) => call.kind === 'fields')).toHaveLength(1)
  })

  it('takes a button away when its field goes', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    document.getElementById('login')!.remove()
    await c.scan()
    expect(document.body.children.length).toBe(0)
  })

  it('hides a button whose field is scrolled out of view, and brings it back', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    const hosts = Array.from(document.body.children).slice(1) as HTMLElement[]
    expect(hosts[0].style.getPropertyValue('--kemlock-show')).toBe('block')
    rectTop = -500
    c.place()
    expect(hosts[0].style.getPropertyValue('--kemlock-show')).toBe('none')
    rectTop = 10
    c.place()
    expect(hosts[0].style.getPropertyValue('--kemlock-show')).toBe('block')
  })
})

describe('filling', () => {
  it('fills the field it was asked for, and says so', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    expect(c.handle({ kind: 'fill', fieldId: 'f1', value: 'alice@example.com' })).toEqual({
      ok: true,
    })
    expect(nativeValue($('[name=email]'))).toBe('alice@example.com')
    expect(nativeValue($('[name=pw]'))).toBe('')
  })

  it('fills only for the origin the background matched the item against', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    const other = { kind: 'fill', fieldId: 'f1', value: 'x', origin: 'https://evil.test' }
    expect(c.handle(other)).toEqual({ ok: false })
    expect(nativeValue($('[name=email]'))).toBe('')
    expect(c.handle({ ...other, origin: 'https://orbit.test' })).toEqual({ ok: true })
  })

  it('reports a new password with the rules of its form', async () => {
    document.body.innerHTML =
      '<input type="password" autocomplete="new-password" maxlength="16"><input type="password" autocomplete="new-password">'
    await make().scan()
    expect(calls[0].args).toEqual({
      fields: [
        { id: 'f1', kind: 'newPassword', rules: 'maxlength: 16' },
        { id: 'f2', kind: 'newPassword', rules: 'maxlength: 16' },
      ],
    })
  })

  it('refuses a field it never registered', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    expect(c.handle({ kind: 'fill', fieldId: 'f9', value: 'x' })).toEqual({ ok: false })
    expect(c.handle({ kind: 'fill', fieldId: 'f1' })).toEqual({ ok: false })
  })

  it('refuses a field the page replaced after it was registered', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    const old = $('[name=email]')
    old.replaceWith(old.cloneNode())
    expect(c.handle({ kind: 'fill', fieldId: 'f1', value: 'x' })).toEqual({ ok: false })
    expect(nativeValue($('[name=email]'))).toBe('')
  })

  it('never fills a field the page hid after it was registered', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    $('[name=pw]').style.opacity = '0'
    expect(c.handle({ kind: 'fill', fieldId: 'f2', value: 'x' })).toEqual({ ok: false })
  })

  it('fills six boxes one digit each', async () => {
    document.body.innerHTML = Array.from({ length: 6 }, () => '<input maxlength="1">').join('')
    const c = make()
    await c.scan()
    expect(calls[0].args).toEqual({ fields: [{ id: 'f1', kind: 'code', boxes: 6 }] })
    expect(c.handle({ kind: 'fill', fieldId: 'f1', value: '482913' })).toEqual({ ok: true })
    expect(Array.from(document.querySelectorAll('input')).map(nativeValue)).toEqual([
      '4',
      '8',
      '2',
      '9',
      '1',
      '3',
    ])
  })

  it('answers a ping, so the background knows the document is still its own', () => {
    expect(make().handle({ kind: 'ping' })).toEqual({ ok: true })
  })

  it('ignores messages that are not its own', () => {
    expect(make().handle({ kind: 'other' })).toBeUndefined()
    expect(make().handle('fill')).toBeUndefined()
  })
})

describe('the right-click menu', () => {
  function rightClick(c: Controller, input: HTMLInputElement) {
    input.addEventListener('contextmenu', (event) => c.contextMenu(event as MouseEvent), {
      once: true,
    })
    input.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, composed: true }))
  }

  it('answers which field a field no rule found was, and makes it fillable', () => {
    document.body.innerHTML = '<input name="weird">'
    const c = make()
    const input = $('[name=weird]')
    rightClick(c, input)
    expect(c.handle({ kind: 'contextTarget' })).toEqual({ fieldId: 'f1', kind: 'username' })
    expect(c.handle({ kind: 'fill', fieldId: 'f1', value: '123456' })).toEqual({ ok: true })
    expect(nativeValue(input)).toBe('123456')
  })

  it('answers a password field as a password', () => {
    document.body.innerHTML = '<input type="password" name="odd">'
    const c = make()
    rightClick(c, $('[name=odd]'))
    expect(c.handle({ kind: 'contextTarget' })).toEqual({ fieldId: 'f1', kind: 'password' })
  })

  it('answers a registered field as itself, a box as its whole code', async () => {
    document.body.innerHTML = Array.from({ length: 6 }, () => '<input maxlength="1">').join('')
    const c = make()
    await c.scan()
    rightClick(c, document.querySelectorAll('input')[3])
    expect(c.handle({ kind: 'contextTarget' })).toEqual({ fieldId: 'f1', kind: 'code', boxes: 6 })
  })

  it('answers a new password with the rules of its form', async () => {
    document.body.innerHTML =
      '<input type="password" autocomplete="new-password" maxlength="16"><input type="password" autocomplete="new-password">'
    const c = make()
    await c.scan()
    rightClick(c, document.querySelectorAll('input')[0])
    expect(c.handle({ kind: 'contextTarget' })).toEqual({
      fieldId: 'f1',
      kind: 'newPassword',
      rules: 'maxlength: 16',
    })
  })

  it('answers a shortcut only when this frame holds the focus', () => {
    document.body.innerHTML = '<input name="weird">'
    const c = make()
    $('[name=weird]').focus()
    const spy = vi.spyOn(document, 'hasFocus')
    spy.mockReturnValue(false)
    expect(c.handle({ kind: 'focusTarget' })).toBeNull()
    spy.mockReturnValue(true)
    expect(c.handle({ kind: 'focusTarget' })).toMatchObject({ kind: 'username' })
    spy.mockRestore()
  })

  it('answers null when no field was right-clicked', () => {
    document.body.innerHTML = '<p>text</p>'
    expect(make().handle({ kind: 'contextTarget' })).toBeNull()
  })
})

describe('the menu frame', () => {
  it('opens on a field when the background asks, then closes and revokes its token', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    const reply = await c.handle({ kind: 'openMenu', fieldId: 'f2' })
    expect(reply).toEqual({ ok: true })
    expect(calls.map((call) => call.kind)).toContain('openMenu')
    expect(calls.find((call) => call.kind === 'openMenu')?.args).toEqual({
      fieldId: 'f2',
      via: 'auto',
    })
    expect(c.menuOpen).toBe(true)
    c.closeMenu(false)
    expect(c.menuOpen).toBe(false)
    expect(calls.find((call) => call.kind === 'closeMenu')?.args).toEqual({ token: 'menu-tok' })
  })

  it('reports its fields again when the background asks, even when they did not change', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    calls = []
    expect(await c.handle({ kind: 'report' })).toEqual({ ok: true })
    expect(calls.map((call) => call.kind)).toEqual(['fields'])
    // Said as asked for, so fill on page load leaves the page it already handled
    expect(calls[0].args).toMatchObject({ asked: true })
  })

  it('reports again and asks once more when the background forgot the field (a single-page site changed its address)', async () => {
    document.body.innerHTML = signIn
    let forgot = true
    const call = vi.fn(async (kind: string, args: unknown) => {
      calls.push({ kind, args })
      if (kind === 'fields') {
        forgot = false
        return { buttons: true }
      }
      if (kind === 'frame') return { tabId: 4, frameId: 0 }
      if (kind === 'openMenu') {
        if (forgot) throw new Error('unknownField')
        return { token: 'menu-tok' }
      }
      return undefined
    }) as unknown as Call
    controller = new Controller({
      doc: document,
      call,
      pageUrl: 'chrome-extension://abc/src/menu/index.html',
      label: 'Fill with Klavidor',
      origin: 'https://orbit.test',
      isTop: true,
      geometry,
    })
    await controller.scan()
    forgot = true
    calls = []
    expect(await controller.handle({ kind: 'openMenu', fieldId: 'f1' })).toEqual({ ok: true })
    expect(calls.map((c) => c.kind)).toEqual(['frame', 'openMenu', 'fields', 'openMenu'])
    // The background asked for nothing: the report says so, and a fill on page load is not run again for it (KB-11)
    expect(calls[2].args).toMatchObject({ asked: true })
    expect(controller.menuOpen).toBe(true)
  })

  /** A controller whose every opening gets a token of its own: t1, t2, and so on. */
  const counted = async () => {
    document.body.innerHTML = signIn
    let tokens = 0
    const call = vi.fn(async (kind: string, args: unknown) => {
      calls.push({ kind, args })
      if (kind === 'fields') return { buttons: true }
      if (kind === 'frame') return { tabId: 4, frameId: 0 }
      if (kind === 'openMenu') return { token: `t${++tokens}` }
      return undefined
    }) as unknown as Call
    controller = new Controller({
      doc: document,
      call,
      pageUrl: 'chrome-extension://abc/src/menu/index.html',
      label: 'Fill with Klavidor',
      origin: 'https://orbit.test',
      isTop: true,
      geometry,
    })
    await controller.scan()
    calls = []
    return controller
  }
  const closed = () => calls.filter((c) => c.kind === 'closeMenu').map((c) => c.args)

  it('shows the last of two lists asked for at once: the background knows only the last token', async () => {
    const c = await counted()
    const ask = { kind: 'openMenu', fieldId: 'f1' }
    expect(await Promise.all([c.handle(ask), c.handle(ask)])).toEqual([{ ok: false }, { ok: true }])
    expect(closed()).toEqual([{ token: 't1' }])
    expect(c.menuOpen).toBe(true)
    c.closeMenu(false)
    expect(closed()).toEqual([{ token: 't1' }, { token: 't2' }])
  })

  it('lets no list that opens by itself take the place of one the person is opening', async () => {
    const c = await counted()
    const pressed = c.openMenu('f1', 'click')
    expect(await c.handle({ kind: 'openMenu', fieldId: 'f2' })).toEqual({ ok: false })
    expect(await pressed).toBe(true)
    expect(calls.filter((call) => call.kind === 'openMenu').map((call) => call.args)).toEqual([
      { fieldId: 'f1', via: 'click' },
    ])
    // Once it is open, or could not be, the next one may
    c.closeMenu(false)
    expect(await c.handle({ kind: 'openMenu', fieldId: 'f2' })).toEqual({ ok: true })
  })

  it('opens on no field it does not know', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    expect(await c.handle({ kind: 'openMenu', fieldId: 'f9' })).toEqual({ ok: false })
    expect(c.menuOpen).toBe(false)
  })

  it('opens from a trusted down arrow, and ignores synthetic page key events', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    const input = $('[name=email]')
    const untrusted = new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      bubbles: true,
      composed: true,
      cancelable: true,
    })
    input.addEventListener('keydown', (event) => c.arrowDown(event as KeyboardEvent), {
      once: true,
    })
    input.dispatchEvent(untrusted)
    expect(untrusted.defaultPrevented).toBe(false)
    expect(c.menuOpen).toBe(false)
    expect(calls.filter((call) => call.kind === 'openMenu')).toHaveLength(0)

    let prevented = false
    const trusted = {
      isTrusted: true,
      key: 'ArrowDown',
      defaultPrevented: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      composedPath: () => [input],
      preventDefault: () => {
        prevented = true
      },
    } as unknown as KeyboardEvent
    c.arrowDown(trusted)
    expect(prevented).toBe(true)
    await vi.waitFor(() => expect(c.menuOpen).toBe(true))
    c.closeMenu(false)
  })

  it('keeps the Escape that dismisses the list from the page', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    await c.handle({ kind: 'openMenu', fieldId: 'f1' })
    expect(c.menuOpen).toBe(true)
    const press = (type: 'keydown' | 'keyup', repeat = false) => {
      const event = {
        isTrusted: true,
        type,
        key: 'Escape',
        repeat,
        preventDefault: vi.fn(),
        stopImmediatePropagation: vi.fn(),
      }
      c.escaped(event as unknown as KeyboardEvent)
      return event.stopImmediatePropagation.mock.calls.length > 0
    }
    expect(press('keydown')).toBe(true)
    expect(c.menuOpen).toBe(false)
    // Held down, then let go: the page sees nothing of it
    expect(press('keydown', true)).toBe(true)
    expect(press('keyup')).toBe(true)
    // With no list up, the next one is the page's
    expect(press('keydown')).toBe(false)
    expect(press('keyup')).toBe(false)
  })

  it('leaves the down arrow alone when buttons are off', async () => {
    buttons = false
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    const input = $('[name=email]')
    let prevented = false
    const event = {
      isTrusted: true,
      key: 'ArrowDown',
      defaultPrevented: false,
      altKey: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      composedPath: () => [input],
      preventDefault: () => {
        prevented = true
      },
    } as unknown as KeyboardEvent
    c.arrowDown(event)
    expect(prevented).toBe(false)
    expect(c.menuOpen).toBe(false)
  })

  it('shows the save prompt in the top frame only, and requires its token', async () => {
    expect(await make(false).handle({ kind: 'savePrompt', token: 'save-tok' })).toEqual({
      ok: false,
    })
    const top = make(true)
    expect(await top.handle({ kind: 'savePrompt' })).toEqual({ ok: false })
    expect(await top.handle({ kind: 'savePrompt', token: '' })).toEqual({ ok: false })
    expect(await top.handle({ kind: 'savePrompt', token: 'save-tok' })).toEqual({ ok: true })
    expect(top.handle({ kind: 'closeMenus' })).toEqual({ ok: true })
  })

  it('tells the background a save prompt was closed, unless the page took it away', async () => {
    // The person closes it: the background must not show it again
    const top = make(true)
    expect(await top.handle({ kind: 'savePrompt', token: 'save-tok' })).toEqual({ ok: true })
    top.handle({ kind: 'closeMenus' })
    expect(calls.filter((c) => c.kind === 'closeMenu').map((c) => c.args)).toEqual([
      { token: 'save-tok' },
    ])
    // The page's own script removes it (a single-page site drawing its next view): it comes back on the next page
    calls = []
    vi.useFakeTimers()
    try {
      expect(await top.handle({ kind: 'savePrompt', token: 'again-tok' })).toEqual({ ok: true })
      document.body.lastElementChild!.remove()
      await vi.advanceTimersByTimeAsync(500)
      expect(calls.filter((c) => c.kind === 'closeMenu')).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('does not count a save prompt that a passkey card replaced as closed', async () => {
    const top = make(true)
    expect(await top.handle({ kind: 'savePrompt', token: 'save-tok' })).toEqual({ ok: true })
    expect(top.handle({ kind: 'promptOpen' })).toEqual({ ok: true })
    expect(await top.handle({ kind: 'passkeyPrompt', token: 'abc' })).toEqual({ ok: true })
    expect(calls.filter((c) => c.kind === 'closeMenu')).toEqual([])
    // A card is a prompt on show too
    expect(top.handle({ kind: 'promptOpen' })).toEqual({ ok: true })
    top.handle({ kind: 'closeMenus' })
    expect(top.handle({ kind: 'promptOpen' })).toEqual({ ok: false })
    expect(make(false).handle({ kind: 'promptOpen' })).toEqual({ ok: false })
  })

  it('shows the passkey card in the top frame only, whichever frame asked, and closes it with the menus', async () => {
    expect(await make(false).handle({ kind: 'passkeyPrompt', token: 'abc' })).toEqual({ ok: false })
    const top = make(true)
    // A card with no secret to give it is none
    expect(await top.handle({ kind: 'passkeyPrompt' })).toEqual({ ok: false })
    expect(await top.handle({ kind: 'passkeyPrompt', token: '' })).toEqual({ ok: false })
    expect(await top.handle({ kind: 'passkeyPrompt', token: 'abc' })).toEqual({ ok: true })
    expect(calls.some((c) => c.kind === 'frame')).toBe(true)
    // A second request takes the card's place
    expect(await top.handle({ kind: 'passkeyPrompt', token: 'def' })).toEqual({ ok: true })
    expect(top.handle({ kind: 'closeMenus' })).toEqual({ ok: true })
  })

  it('closes the passkey card by its own secret, and no other prompt', async () => {
    const top = make(true)
    expect(await top.handle({ kind: 'passkeyPrompt', token: 'abc' })).toEqual({ ok: true })
    const card = (top as unknown as { prompt: { isOpen: boolean } | null }).prompt!
    // Another request's secret closes nothing
    expect(top.handle({ kind: 'passkeyClose', token: 'other' })).toEqual({ ok: true })
    expect(card.isOpen).toBe(true)
    expect(top.handle({ kind: 'passkeyClose', token: 'abc' })).toEqual({ ok: true })
    expect(card.isOpen).toBe(false)
    // A save prompt is not a passkey card: its close is not the card's to ask
    expect(await top.handle({ kind: 'savePrompt', token: 'save-tok' })).toEqual({ ok: true })
    const prompt = (top as unknown as { prompt: { isOpen: boolean } | null }).prompt!
    expect(top.handle({ kind: 'passkeyClose', token: 'abc' })).toEqual({ ok: true })
    expect(prompt.isOpen).toBe(true)
  })
})

/** A submit as the browser fires it for a person's press (`requestSubmit` fires a trusted one), heard by [c] as index.ts does. */
function submit(c: Controller, form: HTMLFormElement): void {
  form.addEventListener(
    'submit',
    (event) => {
      event.preventDefault()
      c.submitted(event)
    },
    { once: true },
  )
  form.requestSubmit()
}

/** A press on [button] that is a person's, as the browser says. */
const press = (c: Controller, button: Element) =>
  c.pressedPage({ isTrusted: true, composedPath: () => [button] } as unknown as MouseEvent)

describe('forms being sent', () => {
  it('sends the username and password when a form is submitted', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    $('[name=email]').value = 'alice@example.com'
    $('[name=pw]').value = 'hunter2'
    submit(c, document.getElementById('login') as HTMLFormElement)
    expect(sent()).toEqual([{ username: 'alice@example.com', password: 'hunter2' }])
  })

  it('sends a sign-up as a new password', async () => {
    document.body.innerHTML = `
      <form id="up"><input name="email" type="email" autocomplete="username">
      <input type="password" autocomplete="new-password"><input type="password" autocomplete="new-password"></form>`
    const c = make()
    await c.scan()
    const [email, one, two] = Array.from(document.querySelectorAll('input'))
    email.value = 'new@example.com'
    one.value = 'a-good-one'
    two.value = 'a-good-one'
    submit(c, document.getElementById('up') as HTMLFormElement)
    expect(sent()).toEqual([
      { username: 'new@example.com', password: '', newPassword: 'a-good-one' },
    ])
  })

  it('sends one submit once, though the button press came first', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    $('[name=email]').value = 'alice@example.com'
    $('[name=pw]').value = 'hunter2'
    const form = document.getElementById('login') as HTMLFormElement
    submit(c, form)
    submit(c, form)
    expect(sent()).toHaveLength(1)
  })

  it('sends a sign-in whose only password field is called new by its autocomplete, for the background to save as the login’s password', async () => {
    document.body.innerHTML = `<form id="login" action="/authenticate"><input type="text" name="username" autocomplete="off"><input type="password" name="password" autocomplete="new-password"><button type="submit">Login</button></form>`
    const c = make()
    await c.scan()
    $('[name=username]').value = 'practice'
    $('[name=password]').value = 'SuperSecretPassword!'
    submit(c, document.getElementById('login') as HTMLFormElement)
    // No current password beside it: the background takes the new one as the login's (src/background/background.ts, `sent`)
    expect(sent()).toEqual([
      { username: 'practice', password: '', newPassword: 'SuperSecretPassword!' },
    ])
  })

  it('sends nothing for an empty form', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    submit(c, document.getElementById('login') as HTMLFormElement)
    expect(sent()).toEqual([])
  })

  it('sends a button press when the form then goes away', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    $('[name=email]').value = 'alice@example.com'
    $('[name=pw]').value = 'hunter2'
    const button = document.getElementById('go')!
    press(c, button)
    expect(sent()).toEqual([])
    document.getElementById('login')!.remove()
    await c.scan()
    expect(sent()).toEqual([{ username: 'alice@example.com', password: 'hunter2' }])
  })

  it('sends a button press when the page navigates', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    $('[name=pw]').value = 'hunter2'
    const button = document.getElementById('go')!
    press(c, button)
    c.navigated()
    expect(sent()).toEqual([{ username: '', password: 'hunter2' }])
  })

  it('sends nothing for a button press the page did nothing with', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    $('[name=pw]').value = 'hunter2'
    const button = document.getElementById('go')!
    press(c, button)
    await c.scan()
    expect(sent()).toEqual([])
  })
  it('ignores a submit and a press the page made itself (an untrusted event)', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    $('[name=email]').value = 'alice@example.com'
    $('[name=pw]').value = 'hunter2'
    const form = document.getElementById('login')!
    form.addEventListener('submit', (event) => c.submitted(event))
    form.dispatchEvent(new Event('submit', { bubbles: true }))
    const button = document.getElementById('go')!
    button.addEventListener('click', (event) => c.pressedPage(event))
    button.dispatchEvent(new MouseEvent('click', { bubbles: true, composed: true }))
    // A press that was not a person's armed nothing, so leaving the page sends nothing either
    c.navigated()
    expect(sent()).toEqual([])
  })

  it('sends what was typed when the person pressed Enter in a field and the page answered with a click of its own on the button', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    $('[name=email]').value = 'alice@example.com'
    $('[name=pw]').value = 'hunter2'
    const field = $('[name=pw]')
    const key = (trusted: boolean) =>
      ({
        isTrusted: trusted,
        key: 'Enter',
        composedPath: () => [field],
      }) as unknown as KeyboardEvent
    // A key a page script made arms nothing
    c.keyed(key(false))
    c.navigated()
    expect(sent()).toEqual([])
    c.keyed(key(true))
    // The page's script clicks its own button: not a person's press, but the Enter before it was
    c.pressedPage({
      isTrusted: false,
      composedPath: () => [document.getElementById('go')],
    } as unknown as MouseEvent)
    c.navigated()
    expect(sent()).toHaveLength(1)
  })

  it('arms nothing for an Enter that confirms an input method’s composition', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    $('[name=email]').value = 'alice@example.com'
    $('[name=pw]').value = 'hunter2'
    const field = $('[name=pw]')
    const key = (extra: { isComposing?: boolean; keyCode?: number }) =>
      ({
        isTrusted: true,
        key: 'Enter',
        composedPath: () => [field],
        ...extra,
      }) as unknown as KeyboardEvent
    const answer = () =>
      c.pressedPage({
        isTrusted: false,
        composedPath: () => [document.getElementById('go')],
      } as unknown as MouseEvent)
    // The composition's Enter, as Chrome and Firefox report it, and as Safari does (keyCode 229)
    c.keyed(key({ isComposing: true }))
    answer()
    c.navigated()
    c.keyed(key({ keyCode: 229 }))
    answer()
    c.navigated()
    expect(sent()).toEqual([])
    // The Enter after it is the person's send
    c.keyed(key({ isComposing: false, keyCode: 13 }))
    answer()
    c.navigated()
    expect(sent()).toHaveLength(1)
  })

  it('does not count a page script’s click, whatever the browser’s user activation says', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    $('[name=pw]').value = 'hunter2'
    const button = document.getElementById('go')!
    const untrusted = { isTrusted: false, composedPath: () => [button] } as unknown as MouseEvent
    Object.defineProperty(navigator, 'userActivation', {
      value: { isActive: true },
      configurable: true,
    })
    try {
      c.pressedPage(untrusted)
      c.navigated()
    } finally {
      Reflect.deleteProperty(navigator, 'userActivation')
    }
    expect(sent()).toEqual([])
  })

  it('sends a form in an open shadow root, whose submit the document never hears', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = signIn
    const c = make()
    await c.scan()
    ;(root.querySelector('[name=email]') as HTMLInputElement).value = 'alice@example.com'
    ;(root.querySelector('[name=pw]') as HTMLInputElement).value = 'hunter2'
    const form = root.getElementById('login') as HTMLFormElement
    form.addEventListener('submit', (event) => event.preventDefault())
    form.requestSubmit()
    expect(sent()).toEqual([{ username: 'alice@example.com', password: 'hunter2' }])
  })

  it('reads a form-less sign-in in an open shadow root when its button is pressed', async () => {
    const host = document.createElement('div')
    document.body.append(host)
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = `
      <input name="email" autocomplete="username">
      <input type="password" name="pw" autocomplete="current-password">
      <button type="button" id="go"><span id="label">Sign in</span></button>`
    const c = make()
    await c.scan()
    ;(root.querySelector('[name=email]') as HTMLInputElement).value = 'alice@example.com'
    ;(root.querySelector('[name=pw]') as HTMLInputElement).value = 'hunter2'
    // The press lands on the button's label, inside the same root
    press(c, root.getElementById('label')!)
    c.navigated()
    expect(sent()).toEqual([{ username: 'alice@example.com', password: 'hunter2' }])
  })

  it('finds the button that holds a shadow root the press landed in', async () => {
    document.body.innerHTML = signIn
    const c = make()
    await c.scan()
    $('[name=pw]').value = 'hunter2'
    const icon = document.createElement('span')
    document.getElementById('go')!.append(icon)
    const inner = icon.attachShadow({ mode: 'open' })
    inner.innerHTML = '<svg id="glyph"></svg>'
    press(c, inner.querySelector('#glyph')!)
    c.navigated()
    expect(sent()).toEqual([{ username: '', password: 'hunter2' }])
  })
})
