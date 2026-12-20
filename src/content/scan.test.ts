// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { fieldNames, type Geometry } from './dom'
import { scanFrame, signatureOfReports } from './scan'

const geometry: Geometry = {
  rect: () => ({ left: 10, top: 10, width: 200, height: 30 }),
  elementsAt: () => [],
  viewport: () => ({ width: 1280, height: 800 }),
}

function scan(html: string) {
  document.body.innerHTML = html
  return scanFrame(document, fieldNames(), geometry)
}

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('scanFrame', () => {
  it('reports a sign-in form as a username and a password', () => {
    const { reports } = scan(`
      <input name="email" autocomplete="username">
      <input type="password" name="pw" autocomplete="current-password">`)
    expect(reports).toEqual([
      { id: 'f1', kind: 'username' },
      { id: 'f2', kind: 'password' },
    ])
  })

  it('reports a sign-up form: every new-password field, the confirmation too', () => {
    const { reports, newPasswords } = scan(`
      <input name="email" type="email">
      <input type="password" autocomplete="new-password" maxlength="16">
      <input type="password" autocomplete="new-password" aria-label="Confirm password">`)
    expect(reports.map((r) => r.kind)).toEqual(['username', 'newPassword', 'newPassword'])
    expect(newPasswords).toHaveLength(2)
  })

  it('reports a code field, and six one-character boxes as one code', () => {
    const one = scan('<input name="otp" autocomplete="one-time-code">')
    expect(one.reports).toEqual([{ id: 'f1', kind: 'code' }])
    const six = scan(Array.from({ length: 6 }, () => '<input maxlength="1">').join(''))
    expect(six.reports).toEqual([{ id: 'f1', kind: 'code', boxes: 6 }])
    expect(six.registry.get('f1')?.elements).toHaveLength(6)
  })

  it('reports no button for a recovery code field', () => {
    const { reports } = scan('<input name="recovery_code" maxlength="8" inputmode="numeric">')
    expect(reports).toEqual([])
  })

  it('leaves a field the person cannot see out of the report', () => {
    const { reports } = scan(`
      <input type="password" style="opacity: 0" autocomplete="current-password">
      <input name="email" autocomplete="username"><input type="password" name="pw">`)
    expect(reports.map((r) => r.kind)).toEqual(['username', 'password'])
  })

  it('names fields by the elements behind them', () => {
    const { registry } = scan('<input name="email" autocomplete="username">')
    expect(registry.get('f1')?.elements[0].name).toBe('email')
  })

  it('signs a report so an unchanged frame says nothing again', () => {
    const a = scan('<input name="email" autocomplete="username">').reports
    const b = scan('<input name="email" autocomplete="username">').reports
    expect(signatureOfReports(a)).toBe(signatureOfReports(b))
    expect(signatureOfReports(a)).not.toBe(signatureOfReports([]))
  })
})

describe('which form a sign-in field is in', () => {
  it('names the form the username and password are in, and leaves a field in no form without one', () => {
    const inForm = scan(`
      <form><input name="email" autocomplete="username"><input type="password" name="pw"></form>`)
    expect(inForm.reports).toEqual([
      { id: 'f1', kind: 'username', form: 'g1' },
      { id: 'f2', kind: 'password', form: 'g1' },
    ])
    const formless = scan(`
      <input name="email" autocomplete="username"><input type="password" name="pw">`)
    expect(formless.reports).toEqual([
      { id: 'f1', kind: 'username' },
      { id: 'f2', kind: 'password' },
    ])
  })

  it('names a first step by its form, with no password beside it', () => {
    const { reports } = scan(
      '<form><input name="login_email" title="Email"><button>Next</button></form>',
    )
    expect(reports).toEqual([{ id: 'f1', kind: 'username', form: 'g1' }])
  })

  it("follows a field's form attribute, and names the same form the same", () => {
    const { reports } = scan(`
      <form id="a"></form>
      <input name="email" autocomplete="username" form="a">
      <input type="password" name="pw" form="a">`)
    expect(reports.map((r) => r.form)).toEqual(['g1', 'g1'])
  })

  it('reads a form inside a shadow root', () => {
    document.body.innerHTML = '<div id="host"></div>'
    document.getElementById('host')!.attachShadow({ mode: 'open' }).innerHTML =
      '<form><input name="email" autocomplete="username"><input type="password" name="pw"></form>'
    const { reports } = scanFrame(document, fieldNames(), geometry)
    expect(reports.map((r) => r.form)).toEqual(['g1', 'g1'])
  })

  it('says nothing of a form for a code field, and signs it', () => {
    const code = scan('<form><input name="otp" autocomplete="one-time-code"></form>').reports
    expect(code).toEqual([{ id: 'f1', kind: 'code' }])
    const one = scan('<form><input name="email" autocomplete="username"></form>').reports
    const none = scan('<input name="email" autocomplete="username">').reports
    expect(signatureOfReports(one)).not.toBe(signatureOfReports(none))
  })
})

describe('locked fields', () => {
  it('never report a read-only or disabled field, the others of its form still', () => {
    const { reports, registry } = scan(`
      <form>
        <input name="email" autocomplete="username" readonly value="sam@example.com">
        <input type="password" name="pw" autocomplete="current-password">
      </form>`)
    expect(reports.map((r) => r.kind)).toEqual(['password'])
    expect([...registry.keys()]).toEqual(['f2'])
    const disabled = scan(`
      <input name="email" autocomplete="username" disabled>
      <input type="password" name="pw" autocomplete="current-password" disabled>`)
    expect(disabled.reports).toEqual([])
  })

  it('count a field in a disabled fieldset, and a row of boxes with one locked box', () => {
    const { reports } = scan(`
      <fieldset disabled><input name="email" autocomplete="username"></fieldset>
      <input type="password" name="pw">`)
    expect(reports.map((r) => r.kind)).toEqual(['password'])
    const boxes = scan(
      Array.from(
        { length: 6 },
        (_, i) => `<input maxlength="1"${i === 2 ? ' readonly' : ''}>`,
      ).join(''),
    )
    expect(boxes.reports).toEqual([])
  })
})
