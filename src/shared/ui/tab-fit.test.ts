import { describe, expect, it } from 'vitest'
import { capCount, chooseCompact, fits } from './tab-fit'

describe('fits', () => {
  it('is true when the words need no more than the row has', () => {
    expect(fits(400, 399)).toBe(true)
    expect(fits(400, 400)).toBe(true)
    expect(fits(400, 401)).toBe(false)
  })
})

describe('chooseCompact', () => {
  it('goes to icons only when the words need more than the row has', () => {
    expect(chooseCompact(false, 500, 400)).toBe(false)
    expect(chooseCompact(false, 399, 400)).toBe(true)
  })

  it('comes back to the words only when the row has the width they needed', () => {
    expect(chooseCompact(true, 399, 400)).toBe(true)
    expect(chooseCompact(true, 400, 400)).toBe(false)
    expect(chooseCompact(true, 900, 400)).toBe(false)
  })

  it('settles near the limit instead of flapping', () => {
    // The words were measured at 400px: icons below it, words from it, whatever the form it was in
    let compact = false
    for (const width of [420, 401, 399, 399, 400, 401, 390, 400]) {
      compact = chooseCompact(compact, width, 400)
      expect(compact).toBe(width < 400)
    }
  })

  it('shows the words to measure them when it has not', () => {
    expect(chooseCompact(true, 100, undefined)).toBe(false)
    expect(chooseCompact(false, 100, undefined)).toBe(false)
  })

  it('keeps the form it is in when the strip has no width (a hidden page)', () => {
    expect(chooseCompact(true, 0, 400)).toBe(true)
    expect(chooseCompact(false, 0, 400)).toBe(false)
  })
})

describe('capCount', () => {
  it('shows up to 999 as it is, and more as 999+', () => {
    expect(capCount(0)).toBe('0')
    expect(capCount(999)).toBe('999')
    expect(capCount(1000)).toBe('999+')
    expect(capCount(123456)).toBe('999+')
  })
})
