// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { beginPassive, endPassive, mayFocus } from './passive'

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
    [
      'the focus arriving by Tab',
      () => document.body.dispatchEvent(new Event('focusin', { bubbles: true })),
    ],
    ['the window taking the focus', () => window.dispatchEvent(new Event('focus'))],
  ])('may focus once it is given %s', (_name, act) => {
    beginPassive()
    expect(mayFocus()).toBe(false)
    act()
    expect(mayFocus()).toBe(true)
  })

  it('stays free once the person has acted, and forgets the listeners', () => {
    beginPassive()
    document.body.dispatchEvent(new Event('keydown', { bubbles: true }))
    beginPassive()
    expect(mayFocus()).toBe(false)
    endPassive()
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    expect(mayFocus()).toBe(true)
  })
})
