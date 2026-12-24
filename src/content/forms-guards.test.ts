// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Controller, type Call } from './controller'
import { fieldNames, type Geometry } from './dom'
import { IdentityCapture, readIdentity, type IdentitySent } from './form-capture'
import { readFormFields } from './formdom'
import { scanFrame } from './scan'
import { withForms } from './scan-forms'

const normal = { left: 10, top: 10, width: 200, height: 30 }
const geometry: Geometry = {
  rect: () => normal,
  elementsAt: () => [],
  viewport: () => ({ width: 1280, height: 800 }),
}

const page = (html: string) => {
  document.body.innerHTML = html
}
const $ = (selector: string) => document.querySelector(selector) as HTMLInputElement

function scanAll() {
  const names = fieldNames()
  const found = scanFrame(document, names, geometry)
  return { ...withForms(found, document, names, geometry), names }
}
const kinds = (scan: ReturnType<typeof scanAll>) =>
  scan.reports.map((report) => `${report.kind}:${report.part ?? ''}`)

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('blocks of fields with no form', () => {
  it('are told apart by the fieldset or section they sit in', () => {
    page(`
      <fieldset><input name="fname"><input name="lname"></fieldset>
      <section><div><input name="fname"><input name="lname"></div></section>
      <input name="loose">`)
    const groups = readFormFields(document, fieldNames(), geometry).map((field) => field.group)
    expect(groups[0]).toBe(groups[1])
    expect(groups[2]).toBe(groups[3])
    expect(groups[0]).not.toBe(groups[2])
    // A field with neither is block 0
    expect(groups[4]).toBe('0')
  })

  it('are told apart from a form’s fields too', () => {
    page(`
      <form><input name="fname"></form>
      <fieldset><input name="fname"></fieldset>`)
    const groups = readFormFields(document, fieldNames(), geometry).map((field) => field.group)
    expect(groups[0]).not.toBe(groups[1])
  })

  it('carry which field the person is in, so a fill with none named fills that block', () => {
    page(`
      <fieldset><input name="fname"><input name="lname"></fieldset>
      <fieldset><input name="fname" id="second"><input name="lname"></fieldset>`)
    $('#second').focus()
    const scan = scanAll()
    const focused = scan.reports.filter((report) => report.focus === true)
    expect(focused.map((report) => report.part)).toEqual(['givenName'])
    expect(focused[0]?.group).not.toBe(scan.reports[0]?.group)
  })
})

describe('a security code in a password input', () => {
  const html = `
    <form>
      <input id="number" name="cardnumber" autocomplete="cc-number">
      <input id="holder" name="holder" autocomplete="cc-name">
      <input id="cvc" type="password" name="cvc" autocomplete="cc-csc" maxlength="4">
    </form>`

  it('is the card’s, not a login’s password, and no username is found beside it', () => {
    page(html)
    const scan = scanAll()
    expect(kinds(scan)).toEqual(['card:cardNumber', 'card:cardName', 'card:cardCsc'])
    expect([...scan.registry.values()].map((entry) => entry.kind)).toEqual(['card', 'card', 'card'])
  })

  it('is told by its name too, beside a card number', () => {
    page(`
      <form>
        <input name="cardnumber" autocomplete="off">
        <input type="password" name="cvv" autocomplete="off">
      </form>`)
    expect(kinds(scanAll())).toEqual(['card:cardNumber', 'card:cardCsc'])
  })

  it('is not read as a password to save: a sent form has no login in it', async () => {
    page(html)
    const calls: { kind: string; args: unknown }[] = []
    const call = vi.fn(async (kind: string, args: unknown) => {
      calls.push({ kind, args })
      return kind === 'fields' ? { buttons: false } : undefined
    }) as unknown as Call
    const controller = new Controller({
      doc: document,
      call,
      pageUrl: 'chrome-extension://abc/src/menu/index.html',
      label: 'Fill with Klavidor',
      origin: 'https://shop.test',
      isTop: true,
      geometry,
    })
    await controller.scan()
    $('#number').value = '4111111111111111'
    $('#cvc').value = '123'
    // `requestSubmit` fires a trusted event, as a person's press does
    const form = document.querySelector('form')!
    form.addEventListener('submit', (event) => {
      event.preventDefault()
      controller.submitted(event)
    })
    form.requestSubmit()
    expect(calls.map((entry) => entry.kind)).toContain('cardSent')
    expect(calls.map((entry) => entry.kind)).not.toContain('sent')
    controller.stop()
  })

  it('stays a login’s password when nothing beside it says it is a card’s', () => {
    page(`
      <input name="email" autocomplete="username">
      <input type="password" name="pw" autocomplete="current-password">`)
    const scan = scanAll()
    expect(kinds(scan)).toEqual(['username:', 'password:'])
  })
})

describe('an identity being sent', () => {
  const form = `
    <form>
      <input id="given" name="fname"><input id="family" name="lname">
      <input id="mail" type="email" autocomplete="email">
      <input id="street" autocomplete="address-line1"><input id="city" autocomplete="address-level2">
      <input id="zip" autocomplete="postal-code">
      <select id="country" autocomplete="country"><option value="FR">France</option></select>
      <button type="submit">Send</button>
    </form>`

  const fill = () => {
    $('#given').value = 'Sam'
    $('#family').value = 'Rivera'
    $('#mail').value = 'sam@example.com'
    $('#street').value = '1 Orbit Way'
    $('#city').value = 'Lyon'
    $('#zip').value = '69001'
  }

  it('is read by its parts, a select by what it shows', () => {
    page(form)
    const { registry } = scanAll()
    fill()
    expect(readIdentity(registry, $('form'))).toEqual({
      given: 'Sam',
      family: 'Rivera',
      full: '',
      email: 'sam@example.com',
      phone: '',
      company: '',
      line1: '1 Orbit Way',
      city: 'Lyon',
      postalCode: '69001',
      country: 'France',
    })
  })

  it('is nothing without a name, or without an email or a street', () => {
    page(form)
    const { registry } = scanAll()
    fill()
    $('#given').value = ''
    $('#family').value = ''
    expect(readIdentity(registry, $('form'))).toBeNull()
    fill()
    $('#mail').value = 'not an address'
    $('#street').value = ''
    expect(readIdentity(registry, $('form'))).toBeNull()
  })

  it('is sent once when the form is submitted', () => {
    page(form)
    const { registry } = scanAll()
    fill()
    const sent: IdentitySent[] = []
    const capture = new IdentityCapture(
      (identity) => sent.push(identity),
      () => geometry,
    )
    const event = new Event('submit', { bubbles: true })
    $('form').dispatchEvent(event)
    capture.submitted(event, registry)
    capture.submitted(event, registry)
    expect(sent).toHaveLength(1)
    expect(sent[0]?.email).toBe('sam@example.com')
  })
})

describe('the top frame vouching for a frame', () => {
  let controller: Controller

  const token = 'a'.repeat(32)
  const make = (isTop = true, place: Geometry = geometry) => {
    const call = vi.fn(async () => undefined) as unknown as Call
    controller = new Controller({
      doc: document,
      call,
      pageUrl: 'chrome-extension://abc/src/menu/index.html',
      label: 'Fill with Klavidor',
      origin: 'https://shop.test',
      isTop,
      geometry: place,
    })
    return controller
  }
  afterEach(() => controller?.stop())
  /** The challenge, then the question about the iframe that was number [at]. */
  const ask = (c: Controller, at = 0, origin = 'https://pay.example') => {
    c.handle({ kind: 'challengeFrames', origin, token })
    return c.handle({ kind: 'frameVisible', origin, token, at })
  }

  it('says the challenge only to documents of the frame’s origin', () => {
    page('<iframe src="https://pay.example/card"></iframe>')
    const frame = document.querySelector('iframe')!
    const said = vi.spyOn(frame.contentWindow!, 'postMessage').mockImplementation(() => undefined)
    expect(ask(make())).toEqual({ ok: true })
    expect(said).toHaveBeenCalledWith({ kemlockFrame: token, at: 0 }, 'https://pay.example')
  })

  it('judges the one iframe asked about, whatever the page’s other frames are', () => {
    page(
      '<iframe src="https://pay.example/card"></iframe><iframe style="display: none"></iframe><iframe src="https://ads.example/" style="opacity: 0"></iframe>',
    )
    const c = make()
    expect(ask(c, 0)).toEqual({ ok: true })
    expect(ask(c, 2)).toEqual({ ok: false })
    expect(ask(c, 9)).toEqual({ ok: false })
  })

  it('answers once, for the token it challenged with, and only as the top frame', () => {
    page('<iframe src="https://pay.example/card"></iframe>')
    const c = make()
    c.handle({ kind: 'challengeFrames', origin: 'https://pay.example', token })
    expect(c.handle({ kind: 'frameVisible', token: 'b'.repeat(32), at: 0 })).toEqual({ ok: false })
    expect(c.handle({ kind: 'frameVisible', token, at: 0 })).toEqual({ ok: true })
    expect(c.handle({ kind: 'frameVisible', token, at: 0 })).toEqual({ ok: false })
    c.stop()
    expect(ask(make(false))).toEqual({ ok: false })
  })

  it('says no when the page faded or shrank the frame', () => {
    page('<iframe src="https://pay.example/card" style="opacity: 0.1"></iframe>')
    expect(ask(make())).toEqual({ ok: false })
    controller.stop()
    page('<iframe src="https://pay.example/card"></iframe>')
    const small: Geometry = {
      ...geometry,
      rect: () => ({ left: 10, top: 10, width: 1, height: 1 }),
    }
    expect(ask(make(true, small))).toEqual({ ok: false })
  })

  it('says no when a layer that takes no press is painted over the frame', () => {
    page(
      '<iframe src="https://pay.example/card"></iframe><div style="position: fixed; pointer-events: none; background-color: rgb(255, 255, 255)"></div>',
    )
    expect(ask(make())).toEqual({ ok: false })
  })

  it('says no when such a layer leaves the middle of the frame free', () => {
    page(
      '<iframe src="https://pay.example/card"></iframe><div style="position: fixed; pointer-events: none; background-color: rgb(255, 255, 255)"></div>',
    )
    const beside: Geometry = {
      ...geometry,
      rect: (element) => (element.localName === 'div' ? { ...normal, width: 80 } : normal),
    }
    expect(ask(make(true, beside))).toEqual({ ok: false })
  })

  it('tells the frame being filled which iframe it is, by the first challenge that reaches it', async () => {
    const c = make(false)
    const said = (data: unknown, isTrusted = true) =>
      c.heardMessage({ isTrusted, data } as MessageEvent)
    said({ kemlockFrame: token, at: 3 }, false)
    const asked = c.handle({ kind: 'frameIndex', token })
    said({ kemlockFrame: token, at: 1 })
    said({ kemlockFrame: token, at: 2 })
    await expect(asked).resolves.toEqual({ at: 1 })
  })
})
