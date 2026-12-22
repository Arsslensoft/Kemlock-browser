// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { formOf } from './capture'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('formOf', () => {
  it('returns the owning form for a light-DOM button and input', () => {
    const form = document.createElement('form')
    const button = document.createElement('button')
    const submit = document.createElement('input')
    submit.type = 'submit'
    form.append(button, submit)
    document.body.append(form)

    expect(formOf(button)).toBe(form)
    expect(formOf(submit)).toBe(form)
  })

  it('finds an enclosing form across an open shadow root when button.form is null', () => {
    const form = document.createElement('form')
    const host = document.createElement('div')
    const shadow = host.attachShadow({ mode: 'open' })
    const button = document.createElement('button')
    const submit = document.createElement('input')
    submit.type = 'submit'
    shadow.append(button, submit)
    form.append(host)
    document.body.append(form)

    expect(button.form).toBeNull()
    expect(submit.form).toBeNull()
    expect(formOf(button)).toBe(form)
    expect(formOf(submit)).toBe(form)
  })

  it('honours the form attribute when a button sits outside its form', () => {
    const form = document.createElement('form')
    form.id = 'sign-in'
    const button = document.createElement('button')
    button.setAttribute('form', 'sign-in')
    document.body.append(form, button)

    expect(formOf(button)).toBe(form)
  })

  it('returns null when no form owns or encloses the button', () => {
    const button = document.createElement('button')
    document.body.append(button)

    expect(formOf(button)).toBeNull()
  })
})
