import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserName } from './ui'

const chrome =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const named = (userAgent: string): string => {
  vi.stubGlobal('navigator', { userAgent })
  return browserName()
}

describe('browserName', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('tells Opera by OPR, which it says beside Chrome', () => {
    expect(named(`${chrome} OPR/116.0.0.0`)).toBe('Opera')
    expect(named(`${chrome} OPR/116.0.0.0 (Edition GX)`)).toBe('Opera')
  })

  it('tells Edge, Firefox and Chrome as before, and Vivaldi and Brave are Chrome', () => {
    expect(named(`${chrome} Edg/131.0.0.0`)).toBe('Edge')
    expect(
      named('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:160.0) Gecko/20100101 Firefox/160.0'),
    ).toBe('Firefox')
    expect(named(chrome)).toBe('Chrome')
    expect(named('')).toBe('Chrome')
  })

  it('tells Safari by Version and Safari with no Chrome, which every Chromium browser says', () => {
    const mac =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15'
    expect(named(mac)).toBe('Safari')
    expect(
      named(
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/158.0.0.0 Mobile/15E148 Safari/604.1',
      ),
    ).toBe('Chrome')
  })
})
