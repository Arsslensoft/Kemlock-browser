// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findImage, imageDataUrl, longestImage } from './image'

beforeEach(() => {
  document.body.innerHTML = ''
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const answer = (body: BlobPart, type: string, status = 200) =>
  vi.fn(async () => new Response(body, { status, headers: { 'content-type': type } }))

describe('finding the image', () => {
  it('is the img whose address the menu named, as written or as resolved', () => {
    document.body.innerHTML = '<img id="a" src="/qr.png"><img id="b" src="https://x.test/o.png">'
    expect(findImage(document, new URL('/qr.png', location.href).href)?.id).toBe('a')
    expect(findImage(document, 'https://x.test/o.png')?.id).toBe('b')
    expect(findImage(document, 'https://x.test/none.png')).toBeNull()
  })

  it('is found inside an open shadow root', () => {
    document.body.innerHTML = '<div id="h"></div>'
    const root = document.getElementById('h')!.attachShadow({ mode: 'open' })
    root.innerHTML = '<img id="s" src="https://x.test/s.png">'
    expect(findImage(document, 'https://x.test/s.png')?.id).toBe('s')
  })
})

describe('the picture at an address', () => {
  it('is a bitmap’s own bytes, as a data URL', async () => {
    vi.stubGlobal('fetch', answer('PNG', 'image/png'))
    const url = await imageDataUrl(document, 'blob:https://x.test/1')
    expect(url).toBe(`data:image/png;base64,${btoa('PNG')}`)
    expect(fetch).toHaveBeenCalledWith('blob:https://x.test/1')
  })

  it('is nothing for an empty address, an address too long to be one, or what is not an image', async () => {
    vi.stubGlobal('fetch', answer('<html>', 'text/html'))
    expect(await imageDataUrl(document, '')).toBeNull()
    expect(await imageDataUrl(document, 'https://x.test/' + 'a'.repeat(9000))).toBeNull()
    expect(await imageDataUrl(document, 'https://x.test/page')).toBeNull()
  })

  it('is nothing when the page cannot fetch it and has no loaded img for it', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))),
    )
    expect(await imageDataUrl(document, 'https://x.test/o.png')).toBeNull()
    document.body.innerHTML = '<img src="https://x.test/o.png">'
    // An img that did not load (no size) is not drawn
    expect(await imageDataUrl(document, 'https://x.test/o.png')).toBeNull()
  })

  it('draws the img of the page on a white canvas when the fetch fails, and gives nothing from a tainted one', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))),
    )
    document.body.innerHTML = '<img id="i" src="https://x.test/o.png">'
    const image = document.getElementById('i') as HTMLImageElement
    Object.defineProperty(image, 'complete', { value: true })
    Object.defineProperty(image, 'naturalWidth', { value: 40 })
    Object.defineProperty(image, 'naturalHeight', { value: 30 })
    const context = { fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
    const toDataURL = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/png;base64,QUJD')
    expect(await imageDataUrl(document, 'https://x.test/o.png')).toBe('data:image/png;base64,QUJD')
    expect(context.fillStyle).toBe('#ffffff')
    expect(context.drawImage).toHaveBeenCalledWith(image, 0, 0, 40, 30)
    toDataURL.mockImplementation(() => {
      throw new DOMException('tainted', 'SecurityError')
    })
    expect(await imageDataUrl(document, 'https://x.test/o.png')).toBeNull()
  })

  it('is nothing from a picture longer than the limit', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))),
    )
    document.body.innerHTML = '<img id="i" src="https://x.test/o.png">'
    const image = document.getElementById('i') as HTMLImageElement
    Object.defineProperty(image, 'complete', { value: true })
    Object.defineProperty(image, 'naturalWidth', { value: 40 })
    Object.defineProperty(image, 'naturalHeight', { value: 30 })
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillRect: () => undefined,
      drawImage: () => undefined,
    } as never)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('x'.repeat(longestImage + 1))
    expect(await imageDataUrl(document, 'https://x.test/o.png')).toBeNull()
  })
})
