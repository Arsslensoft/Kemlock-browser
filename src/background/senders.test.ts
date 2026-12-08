import { describe, expect, it } from 'vitest'
import { frameAddress, identifySender, originOf } from './senders'

describe('originOf', () => {
  it("gives an extension address's origin, which the URL standard calls null", () => {
    expect(new URL('chrome-extension://kemlockid/src/popup/index.html').origin).toBe('null')
    expect(originOf(new URL('chrome-extension://kemlockid/src/popup/index.html'))).toBe(
      'chrome-extension://kemlockid',
    )
    expect(originOf(new URL('moz-extension://1b2c3d/src/setup/index.html'))).toBe(
      'moz-extension://1b2c3d',
    )
    expect(originOf(new URL('safari-web-extension://a1b2c3d4/src/popup/index.html'))).toBe(
      'safari-web-extension://a1b2c3d4',
    )
    expect(originOf(new URL('https://accounts.orbit-cloud.com:8443/sign-in'))).toBe(
      'https://accounts.orbit-cloud.com:8443',
    )
  })
})

describe('frameAddress', () => {
  it("is the frame's own address, or the web origin an address-less frame inherits", () => {
    expect(
      frameAddress({
        url: 'https://accounts.orbit-cloud.com/sign-in',
        origin: 'https://x.example',
      }),
    ).toBe('https://accounts.orbit-cloud.com/sign-in')
    expect(frameAddress({ url: 'about:blank', origin: 'https://shop.example' })).toBe(
      'https://shop.example/',
    )
    expect(frameAddress({ url: 'about:blank', origin: null })).toBeNull()
    expect(frameAddress({ url: 'data:text/html,<input>', origin: null })).toBeNull()
    expect(frameAddress({ url: 'about:srcdoc', origin: 'chrome-extension://abc' })).toBeNull()
    expect(frameAddress({ url: 'not a url', origin: null })).toBeNull()
  })
})

describe('identifySender', () => {
  it('recognises the popup by its extension origin', () => {
    expect(
      identifySender(
        { id: 'kemlockid', url: 'chrome-extension://kemlockid/src/popup/index.html' },
        { id: 'kemlockid', origins: ['chrome-extension://kemlockid'] },
      ),
    ).toEqual({ from: 'page', page: 'popup', tabId: undefined, frameId: undefined })
  })

  it('recognises the popup’s app in a tab and in the side panel as the popup, and no other page beside them', () => {
    const self = { id: 'kemlockid', origins: ['chrome-extension://kemlockid'] }
    const from = (path: string) =>
      identifySender({ id: 'kemlockid', url: `chrome-extension://kemlockid${path}` }, self)
    expect(from('/src/popup/tab.html')).toMatchObject({ from: 'page', page: 'popup' })
    expect(from('/src/popup/panel.html')).toMatchObject({ from: 'page', page: 'popup' })
    expect(from('/src/popup/panel.html?x=1')).toMatchObject({ from: 'page', page: 'popup' })
    expect(from('/src/popup/side.html')).toBeNull()
  })

  it('recognises the files tab, and no other path of the extension as it', () => {
    const self = { id: 'kemlockid', origins: ['chrome-extension://kemlockid'] }
    const from = (path: string) =>
      identifySender({ id: 'kemlockid', url: `chrome-extension://kemlockid${path}` }, self)
    expect(from('/src/files/index.html')).toMatchObject({ from: 'page', page: 'files' })
    expect(from('/src/files/other.html')).toBeNull()
    expect(from('/src/files/')).toBeNull()
  })

  it('recognises the preview tab, and no other path of the extension as it', () => {
    const self = { id: 'kemlockid', origins: ['chrome-extension://kemlockid'] }
    const from = (path: string) =>
      identifySender({ id: 'kemlockid', url: `chrome-extension://kemlockid${path}` }, self)
    expect(from('/src/preview/index.html')).toMatchObject({ from: 'page', page: 'preview' })
    expect(from('/src/preview/other.html')).toBeNull()
  })

  it('recognises Safari extension pages and refuses unknown Safari extension paths', () => {
    const self = { id: 'kemlockid', origins: ['safari-web-extension://a1b2c3d4'] }
    expect(
      identifySender(
        { id: 'kemlockid', url: 'safari-web-extension://a1b2c3d4/src/popup/index.html' },
        self,
      ),
    ).toEqual({ from: 'page', page: 'popup', tabId: undefined, frameId: undefined })
    expect(
      identifySender(
        {
          id: 'kemlockid',
          url: 'safari-web-extension://a1b2c3d4/src/unknown.html',
          tab: { id: 1 } as chrome.tabs.Tab,
          frameId: 0,
        },
        self,
      ),
    ).toBeNull()
    expect(
      identifySender(
        {
          id: 'kemlockid',
          url: 'safari-web-extension://other/src/popup/index.html',
          tab: { id: 1 } as chrome.tabs.Tab,
          frameId: 0,
        },
        self,
      ),
    ).toBeNull()
  })

  it('never misclassifies opaque null-origin URLs as privileged extension pages', () => {
    const self = { id: 'kemlockid', origins: ['null', 'chrome-extension://kemlockid'] }
    const found = identifySender(
      {
        id: 'kemlockid',
        url: 'file:///src/popup/index.html',
        tab: { id: 3 } as chrome.tabs.Tab,
        frameId: 0,
      },
      self,
    )
    expect(found).toEqual({
      from: 'content',
      tabId: 3,
      frameId: 0,
      documentId: undefined,
      url: 'file:///src/popup/index.html',
      origin: null,
    })
  })
})
