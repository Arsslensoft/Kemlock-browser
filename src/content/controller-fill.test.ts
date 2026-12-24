// @vitest-environment jsdom
// What the content script does for the autofill gaps: answer a shortcut with the field in focus, take its buttons away when the person
// hid them, fill a login's custom fields where the page names them, and draw an image for "Add code to Klavidor".
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Controller, type Call } from './controller'
import type { Geometry } from './dom'

const geometry: Geometry = {
  rect: () => ({ left: 10, top: 10, width: 200, height: 30 }),
  elementsAt: () => [],
  viewport: () => ({ width: 1280, height: 800 }),
}

const $ = (selector: string) => document.querySelector(selector) as HTMLInputElement

const page = `
  <form id="login">
    <input name="email" autocomplete="username">
    <input type="password" name="pw" autocomplete="current-password">
  </form>
  <input name="customer_number">
  <input name="memorable">`

let controller: Controller
function make() {
  const call = vi.fn(async (kind: string) =>
    kind === 'fields' ? { buttons: true } : undefined,
  ) as unknown as Call
  controller = new Controller({
    doc: document,
    call,
    pageUrl: 'chrome-extension://abc/src/menu/index.html',
    label: 'Fill with Klavidor',
    origin: 'https://orbit.test',
    isTop: true,
    geometry,
  })
  return controller
}

beforeEach(() => {
  document.body.innerHTML = ''
})
afterEach(() => {
  controller?.stop()
  vi.unstubAllGlobals()
})

describe('the field in focus', () => {
  it('is what a shortcut is told: the registered field the person is in, and nothing else', async () => {
    document.body.innerHTML = page
    await make().scan()
    expect(controller.handle({ kind: 'focusTarget' })).toBeNull()
    $('[name=pw]').focus()
    expect(controller.handle({ kind: 'focusTarget' })).toMatchObject({ kind: 'password' })
  })

  it('is any plain field the person is in, as for the right-click menu', async () => {
    document.body.innerHTML = page
    await make().scan()
    $('[name=memorable]').focus()
    expect(controller.handle({ kind: 'focusTarget' })).toMatchObject({ kind: 'username' })
  })

  it('is not the field of the last right-click when the person has moved on', async () => {
    document.body.innerHTML = page
    await make().scan()
    document.addEventListener('contextmenu', (event) => controller.contextMenu(event), {
      once: true,
    })
    $('[name=memorable]').dispatchEvent(
      new MouseEvent('contextmenu', { bubbles: true, composed: true }),
    )
    const rightClicked = controller.handle({ kind: 'contextTarget' })
    expect(rightClicked).not.toBeNull()
    ;(document.activeElement as HTMLElement | null)?.blur()
    expect(controller.handle({ kind: 'focusTarget' })).toBeNull()
  })
})

describe('hiding the buttons', () => {
  it('takes every button away at once', async () => {
    document.body.innerHTML = page
    const before = document.body.children.length
    await make().scan()
    expect(document.body.children.length).toBeGreaterThan(before)
    expect(controller.handle({ kind: 'hideButtons' })).toEqual({ ok: true })
    expect(document.body.children.length).toBe(before)
  })
})

describe('custom fields', () => {
  const send = (fields: unknown, origin = 'https://orbit.test') =>
    controller.handle({ kind: 'fillCustom', fields, origin })

  it('fill the fields the page names, and say how many', async () => {
    document.body.innerHTML = page
    await make().scan()
    expect(
      send([
        { name: 'Customer number', value: '0042' },
        { name: 'memorable', value: 'tangerine' },
        { name: 'Not on the page', value: 'x' },
      ]),
    ).toEqual({ ok: true, filled: 2 })
    expect($('[name=customer_number]').value).toBe('0042')
    expect($('[name=memorable]').value).toBe('tangerine')
  })

  it('leave the sign-in fields to the login', async () => {
    document.body.innerHTML = page
    await make().scan()
    expect(
      send([
        { name: 'email', value: 'x@y.z' },
        { name: 'pw', value: 'secret' },
      ]),
    ).toEqual({
      ok: true,
      filled: 0,
    })
    expect($('[name=email]').value).toBe('')
    expect($('[name=pw]').value).toBe('')
  })

  it('go only to the frame of the origin the background named', async () => {
    document.body.innerHTML = page
    await make().scan()
    expect(send([{ name: 'memorable', value: 'x' }], 'https://evil.test')).toEqual({ ok: false })
    expect($('[name=memorable]').value).toBe('')
  })

  it('drop what is not a name and a value of text, and what is too long or too many', async () => {
    document.body.innerHTML = page
    await make().scan()
    expect(send('not a list')).toEqual({ ok: true, filled: 0 })
    expect(
      send([
        null,
        { name: 7, value: 'x' },
        { name: 'memorable', value: 7 },
        { name: 'memorable', value: '' },
        { name: 'm'.repeat(201), value: 'x' },
        { name: 'memorable', value: 'x'.repeat(5000) },
      ]),
    ).toEqual({ ok: true, filled: 0 })
    expect($('[name=memorable]').value).toBe('')
  })
})

describe('an image for Add code to Klavidor', () => {
  it('answers with the picture, or not ok when there is none', async () => {
    document.body.innerHTML = page
    await make().scan()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () => new Response('x', { status: 200, headers: { 'content-type': 'image/png' } }),
      ),
    )
    const answer = await (controller.handle({
      kind: 'imageData',
      src: 'blob:https://orbit.test/1',
    }) as Promise<unknown>)
    expect(answer).toMatchObject({ ok: true })
    expect((answer as { dataUrl: string }).dataUrl).toMatch(/^data:image\/png;base64,/)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 404 })),
    )
    expect(
      await (controller.handle({
        kind: 'imageData',
        src: 'https://orbit.test/none.png',
      }) as Promise<unknown>),
    ).toEqual({ ok: false })
    expect(controller.handle({ kind: 'imageData', src: 7 })).toEqual({ ok: false })
  })
})
