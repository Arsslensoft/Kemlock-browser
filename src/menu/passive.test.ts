// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { beginPassive, endPassive, focusFirstRow, mayFocus } from './passive'

afterEach(() => endPassive())

describe('a menu that opened by itself', () => {
  it('may focus nothing until a person acts in it', () => {
    expect(mayFocus()).toBe(true)
    beginPassive()
    expect(mayFocus()).toBe(false)
    endPassive()
    expect(mayFocus()).toBe(true)
  })

  it.each([
    ['a click', () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))],
    ['a key', () => document.body.dispatchEvent(new Event('keydown', { bubbles: true }))],
  ])('may focus once it is given %s of the person', (_name, act) => {
    beginPassive(window, () => true)
    expect(mayFocus()).toBe(false)
    act()
    expect(mayFocus()).toBe(true)
  })

  it.each([
    ['a click', () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))],
    ['a key', () => document.body.dispatchEvent(new Event('keydown', { bubbles: true }))],
  ])('stays passive for %s that is not trusted (KB-12)', (_name, act) => {
    beginPassive()
    act()
    expect(mayFocus()).toBe(false)
  })

  it.each([
    [
      'the focus arriving in the document',
      () => document.body.dispatchEvent(new Event('focusin', { bubbles: true })),
    ],
    ['the window taking the focus', () => window.dispatchEvent(new Event('focus'))],
  ])(
    'stays passive for %s, which a page that reaches the frame can cause (KB-12)',
    (_name, act) => {
      beginPassive(window, () => true)
      act()
      expect(mayFocus()).toBe(false)
    },
  )

  it('stays free once the person has acted, and forgets the listeners', () => {
    beginPassive(window, () => true)
    document.body.dispatchEvent(new Event('keydown', { bubbles: true }))
    beginPassive(window, () => true)
    expect(mayFocus()).toBe(false)
    endPassive()
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(mayFocus()).toBe(true)
  })
})

describe('a click on the card that lands on no control', () => {
  it('puts the focus on the first row, so the arrows reach the list', () => {
    vi.useFakeTimers()
    document.body.innerHTML = '<div id="card"><button data-row>One</button></div>'
    beginPassive(window, () => true)
    document.getElementById('card')!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    vi.advanceTimersByTime(5)
    expect(document.activeElement).toBe(document.querySelector('[data-row]'))
    vi.useRealTimers()
  })

  it('leaves a control that took the press as it is', () => {
    vi.useFakeTimers()
    document.body.innerHTML = '<button data-row>One</button><input id="own">'
    beginPassive(window, () => true)
    const own = document.getElementById('own')!
    own.focus()
    own.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    vi.advanceTimersByTime(5)
    expect(document.activeElement).toBe(own)
    vi.useRealTimers()
  })

  it('has nothing to focus on a screen with no row', () => {
    document.body.innerHTML = '<p>Loading</p>'
    expect(() => focusFirstRow()).not.toThrow()
  })
})
