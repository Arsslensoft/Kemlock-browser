import { describe, expect, it } from 'vitest'
import { bars, canMakeVault, longEnough, minScore } from './strength'

describe("the master password's strength meter", () => {
  it('lights the bars from the estimator’s score, and none for nothing typed', () => {
    expect(bars('', 0)).toBe(0)
    expect(bars('a', undefined)).toBe(0)
    expect(bars('a', 0)).toBe(1)
    expect(bars('a', 2)).toBe(3)
    expect(bars('a', 4)).toBe(5)
    // Not a score the estimator gives: held to the bars there are
    expect(bars('a', 9)).toBe(5)
  })

  it('keeps the twelve-character rule apart from the score', () => {
    expect(longEnough('Abcdefghijk1')).toBe(true)
    expect(longEnough('Abcdefghij1')).toBe(false)
    // Characters, not code units: twelve emoji are long enough
    expect(longEnough('😀'.repeat(12))).toBe(true)
  })

  it('wants twelve characters, a score that is not weak and the two typed alike', () => {
    expect(minScore).toBe(3)
    expect(canMakeVault('Abcdefghijk1', 'Abcdefghijk1', 4)).toBe(true)
    expect(canMakeVault('Abcdefghijk1', 'Abcdefghijk1', 3)).toBe(true)
    expect(canMakeVault('Abcdefghijk1', 'Abcdefghijk2', 4)).toBe(false)
    expect(canMakeVault('Abcdefghijk1', '', 4)).toBe(false)
    // Twelve characters that are easy to guess
    expect(canMakeVault('passwordpass', 'passwordpass', 1)).toBe(false)
    // The score is not known yet
    expect(canMakeVault('Abcdefghijk1', 'Abcdefghijk1', undefined)).toBe(false)
    // Strong but short
    expect(canMakeVault('X7#qL!z9', 'X7#qL!z9', 4)).toBe(false)
  })
})
