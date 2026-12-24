// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { fillCustom, foldName, namesOf, targetsOf, type CustomEntry } from './custom-fill'
import type { FieldElement, Geometry } from './dom'

const geometry: Geometry = {
  rect: () => ({ left: 10, top: 10, width: 200, height: 30 }),
  elementsAt: () => [],
  viewport: () => ({ width: 1280, height: 800 }),
}

const page = (html: string) => {
  document.body.innerHTML = html
}
const $ = (selector: string) => document.querySelector(selector) as HTMLInputElement
const entries = (...pairs: [string, string][]): CustomEntry[] =>
  pairs.map(([name, value]) => ({ name, value }))
const fill = (list: CustomEntry[], taken: Element[] = []) =>
  fillCustom(document, list, new Set(taken), geometry)

beforeEach(() => {
  document.body.innerHTML = ''
})

describe('a custom field’s name', () => {
  it('is compared in letters and digits only, without case, accents or spaces', () => {
    expect(foldName('Customer number')).toBe('customernumber')
    expect(foldName('customer_number')).toBe('customernumber')
    expect(foldName('customerNumber')).toBe('customernumber')
    expect(foldName('  Numéro  de client ')).toBe('numerodeclient')
    expect(foldName('---')).toBe('')
  })

  it('is what a page field calls itself by: name, id, label, aria-label or autocomplete', () => {
    page(`
      <label for="a">Memorable word</label>
      <input id="a" name="mem_word" aria-label="Secret phrase" autocomplete="one-time-code">`)
    expect([...namesOf($('#a'))].sort()).toEqual(
      ['a', 'memword', 'memorableword', 'onetimecode', 'secretphrase'].sort(),
    )
  })
})

describe('filling custom fields on a page', () => {
  it('puts each value in the field that names it, whichever way it does', () => {
    page(`
      <input name="customer_number">
      <input id="CustomerPin">
      <label for="w">Memorable word</label><input id="w">
      <input aria-label="Account alias">
      <input autocomplete="nickname">`)
    const filled = fill(
      entries(
        ['Customer Number', '0042'],
        ['customer pin', '9911'],
        ['memorable WORD', 'tangerine'],
        ['Account alias', 'savings'],
        ['nickname', 'sam'],
      ),
    )
    expect(filled).toBe(5)
    expect($('[name=customer_number]').value).toBe('0042')
    expect($('#CustomerPin').value).toBe('9911')
    expect($('#w').value).toBe('tangerine')
    expect($('[aria-label="Account alias"]').value).toBe('savings')
    expect($('[autocomplete=nickname]').value).toBe('sam')
  })

  it('fills a text area and a select too', () => {
    page(`
      <textarea name="notes"></textarea>
      <select name="branch"><option value="">-</option><option value="north">north</option></select>`)
    expect(fill(entries(['Notes', 'hello'], ['Branch', 'north']))).toBe(2)
    expect((document.querySelector('textarea') as HTMLTextAreaElement).value).toBe('hello')
    expect((document.querySelector('select') as HTMLSelectElement).value).toBe('north')
  })

  it('leaves a name that two fields have, and fills the rest', () => {
    page(`<input name="pin"><input id="pin"><input name="memorable">`)
    // Two fields named "pin": nothing guesses between them
    expect(fill(entries(['PIN', '1234'], ['Memorable', 'word']))).toBe(1)
    expect($('[name=pin]').value).toBe('')
    expect($('#pin').value).toBe('')
    expect($('[name=memorable]').value).toBe('word')
  })

  it('leaves a name that two custom fields share', () => {
    page(`<input name="pin">`)
    expect(fill(entries(['PIN', '1111'], ['pin', '2222']))).toBe(0)
    expect($('[name=pin]').value).toBe('')
  })

  it('leaves two names that are one field', () => {
    page(`<input name="account" aria-label="Customer">`)
    expect(fill(entries(['account', 'a'], ['customer', 'b']))).toBe(0)
  })

  it('leaves the fields Klavidor already took for something else', () => {
    page(`<input name="username"><input name="memorable">`)
    expect(fill(entries(['username', 'x'], ['memorable', 'word']), [$('[name=username]')])).toBe(1)
    expect($('[name=username]').value).toBe('')
  })

  it('leaves a field that is disabled, read-only, hidden, a checkbox or a button', () => {
    page(`
      <input name="a" disabled>
      <input name="b" readonly>
      <input name="c" type="hidden">
      <input name="d" type="checkbox">
      <input name="e" type="submit">
      <input name="f" style="display:none">`)
    expect(
      fill(entries(['a', '1'], ['b', '2'], ['c', '3'], ['d', '4'], ['e', '5'], ['f', '6'])),
    ).toBe(0)
    expect($('[name=c]').value).toBe('')
  })

  it('leaves a name no field has, and an empty name', () => {
    page(`<input name="other">`)
    expect(fill(entries(['Unknown', 'x'], ['', 'y'], ['  ', 'z']))).toBe(0)
  })

  it('fills fields inside an open shadow root', () => {
    page(`<div id="host"></div>`)
    const root = $('#host').attachShadow({ mode: 'open' })
    root.innerHTML = '<input name="memorable">'
    expect(fill(entries(['Memorable', 'word']))).toBe(1)
    expect((root.querySelector('input') as HTMLInputElement).value).toBe('word')
  })

  it('gives each entry its field by index', () => {
    page(`<input name="a"><input name="b">`)
    const found = targetsOf(
      document,
      entries(['b', '1'], ['zzz', '2'], ['a', '3']),
      new Set(),
      geometry,
    )
    expect([...found.keys()]).toEqual([0, 2])
    expect((found.get(0) as FieldElement).getAttribute('name')).toBe('b')
    expect((found.get(2) as FieldElement).getAttribute('name')).toBe('a')
  })
})
