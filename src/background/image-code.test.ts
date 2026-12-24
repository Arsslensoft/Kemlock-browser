// "Add code to Klavidor" on an image: where the picture comes from, what is told when it holds no code, and the code waiting for the
// popup (or the transfer tab) while the vault is locked.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ImageCodeTaken } from '../shared/fill-api'
import { imageMenuId, isPrivateHost } from './image-code'
import { content, harness, popup, start, useClock, type Harness } from './test/harness'

let h: Harness
beforeEach(async () => {
  useClock()
  h = await harness({ unlocked: true })
  h.mock.tabs.set(7, { id: 7, url: 'https://blog.example.com/post', active: true, windowId: 1 })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.useRealTimers()
  h.done()
})

const otpauth = 'otpauth://totp/Orbit:sam@example.com?secret=JBSWY3DPEHPK3PXP&issuer=Orbit'
const fake = (text: string) => `data:image/png;kemlock-fake-qr,${encodeURIComponent(text)}`
const tab = () => h.mock.tabs.get(7) as chrome.tabs.Tab

const click = (info: Partial<chrome.contextMenus.OnClickData>) =>
  h.bg.onMenuClicked(
    {
      menuItemId: imageMenuId,
      pageUrl: 'https://blog.example.com/post',
      ...info,
    } as chrome.contextMenus.OnClickData,
    tab(),
  )
const take = (which: 'link' | 'migration') =>
  h.send<ImageCodeTaken | null>({ kind: 'takeImageCode', which })
const said = () => h.mock.notifications.get('kemlock-image-code')

describe('an image that holds an MFA code', () => {
  it('opens the popup with the code to add, from a data address', async () => {
    await click({ srcUrl: fake(otpauth) })
    expect(h.mock.createdTabs).toEqual([
      'chrome-extension://kemlockid/src/popup/index.html?tabId=7',
    ])
    expect(said()).toBeUndefined()
    const taken = await take('link')
    expect(taken).toMatchObject({
      ok: true,
      value: {
        kind: 'link',
        preview: {
          otpauth,
          issuer: 'Orbit',
          account: 'sam@example.com',
          website: 'blog.example.com',
        },
      },
    })
    // Taken once
    expect(await take('link')).toEqual({ ok: true, value: null })
  })

  it('keeps the address of a one-label page, whose name alone is read as no website', async () => {
    await click({ srcUrl: fake(otpauth), pageUrl: 'http://nas:5000/two-factor' })
    expect(await take('link')).toMatchObject({
      ok: true,
      value: { preview: { website: 'http://nas:5000' } },
    })
  })

  it('is fetched from an http address by the background, without cookies or a referrer', async () => {
    const bytes = new Uint8Array([137, 80, 78, 71])
    const fetcher = vi.fn(
      async () => new Response(bytes, { status: 200, headers: { 'content-type': 'image/png' } }),
    )
    vi.stubGlobal('fetch', fetcher)
    const read = vi.spyOn(h.core, 'readQr').mockResolvedValue(otpauth)
    await click({ srcUrl: 'https://blog.example.com/qr.png' })
    expect(fetcher).toHaveBeenCalledWith('https://blog.example.com/qr.png', {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
    })
    expect(read).toHaveBeenCalledWith(`data:image/png;base64,${btoa('\x89PNG')}`)
    expect(await take('link')).toMatchObject({ ok: true, value: { kind: 'link' } })
  })

  it('is drawn by the page when the background may not fetch it, as for a blob address', async () => {
    h.mock.tabReply = ({ message }) =>
      (message as { kind: string }).kind === 'imageData'
        ? { ok: true, dataUrl: fake(otpauth) }
        : undefined
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 403 })),
    )
    await click({ srcUrl: 'blob:https://blog.example.com/1234', frameId: 3 })
    expect(h.mock.sentToTabs.at(-1)).toMatchObject({
      tabId: 7,
      message: { kind: 'imageData', src: 'blob:https://blog.example.com/1234' },
      options: { frameId: 3 },
    })
    expect(await take('link')).toMatchObject({ ok: true, value: { kind: 'link' } })

    // An http address the background could not fetch goes to the page the same way
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 403 })),
    )
    await click({ srcUrl: 'https://cdn.example.net/qr.png' })
    expect(h.mock.sentToTabs.at(-1)?.message).toMatchObject({ kind: 'imageData' })
  })

  it('is looked for on screen when nothing else gives the picture, and the person is told', async () => {
    h.mock.tabReply = () => ({ ok: false })
    h.mock.captured = fake(otpauth)
    await click({ srcUrl: 'blob:https://blog.example.com/x' })
    expect(said()).toMatchObject({ message: 'bgImage_screen' })
    expect(await take('link')).toMatchObject({ ok: true, value: { kind: 'link' } })
  })

  it('is not fetched from a local or private address, nor through a redirect', async () => {
    const fetcher = vi.fn(async () => new Response('', { status: 404 }))
    vi.stubGlobal('fetch', fetcher)
    h.mock.tabReply = () => ({ ok: false })
    h.mock.captured = 'data:image/png;base64,AAAA'
    for (const host of [
      'localhost',
      'router.local',
      '127.0.0.1',
      '10.0.0.5',
      '172.20.1.1',
      '192.168.1.1',
      '169.254.169.254',
      '[::1]',
      '[fd12:3456::1]',
      '2130706433',
    ])
      await click({ srcUrl: `http://${host}/qr.png` })
    expect(fetcher).not.toHaveBeenCalled()
    expect(isPrivateHost('nas')).toBe(true)
    expect(isPrivateHost('cdn.example.net')).toBe(false)
    expect(isPrivateHost('8.8.8.8')).toBe(false)
    expect(isPrivateHost('172.32.0.1')).toBe(false)
  })

  it('is not kept past a lock', async () => {
    await click({ srcUrl: fake(otpauth) })
    await h.ok({ kind: 'lock' })
    await h.ok({ kind: 'unlock', password: 'correct horse' })
    expect(await take('link')).toEqual({ ok: true, value: null })
  })

  it('is kept only for a few minutes', async () => {
    await click({ srcUrl: fake(otpauth) })
    vi.setSystemTime(start + 5 * 60_000 + 1)
    expect(await take('link')).toEqual({ ok: true, value: null })
  })

  it('waits for the vault when it is locked, and is taken after the unlock', async () => {
    await h.ok({ kind: 'lock' })
    await click({ srcUrl: fake(otpauth) })
    expect(h.mock.createdTabs).toHaveLength(1)
    expect(await take('link')).toEqual({ ok: false, error: 'locked' })
    await h.ok({ kind: 'unlock', password: 'correct horse' })
    expect(await take('link')).toMatchObject({ ok: true, value: { kind: 'link' } })
  })

  it('is held in memory and the session only, never on disk', async () => {
    await click({ srcUrl: fake(otpauth) })
    expect(JSON.stringify([...h.mock.local])).not.toContain('JBSWY3DPEHPK3PXP')
  })
})

describe('an image that gives no code', () => {
  it('says there is no QR code in it, and holds nothing', async () => {
    await click({ srcUrl: 'data:image/png;base64,AAAA' })
    expect(said()).toMatchObject({ title: 'bgMenuAddCode', message: 'bgImage_noQr' })
    expect(await take('link')).toEqual({ ok: true, value: null })
    expect(h.mock.createdTabs).toEqual([])
  })

  it('says a QR code that is not an MFA code is not one', async () => {
    await click({ srcUrl: fake('https://example.com/pay?id=7') })
    expect(said()).toMatchObject({ message: 'bgImage_notOtp' })
    expect(h.mock.createdTabs).toEqual([])
  })

  it('says it could not read a picture that no way gives', async () => {
    h.mock.tabReply = () => ({ ok: false })
    ;(h.mock.chrome.tabs as unknown as Record<string, unknown>).captureVisibleTab = async () => {
      throw new Error('no permission')
    }
    await click({ srcUrl: 'blob:https://blog.example.com/x' })
    expect(said()).toMatchObject({ message: 'bgImage_unreadable' })
  })

  it('does not fetch what is not an http or a data address', async () => {
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    h.mock.tabReply = () => ({ ok: false })
    h.mock.captured = 'data:image/png;base64,AAAA'
    await click({ srcUrl: 'file:///etc/passwd' })
    await click({ srcUrl: 'javascript:alert(1)' })
    expect(fetcher).not.toHaveBeenCalled()
  })
})

describe('a Google Authenticator export in an image', () => {
  it('opens the transfer tab, and is held for it, not for Add a code', async () => {
    await click({ srcUrl: fake('otpauth-migration://offline?data=CjEKCkhlbGxvId6tvu8') })
    expect(h.mock.createdTabs).toEqual([
      'chrome-extension://kemlockid/src/transfer/index.html#import',
    ])
    expect(await take('link')).toEqual({ ok: true, value: null })
  })
})

describe('who may take a held code', () => {
  it('is the popup and the transfer tab, not a page of a site or the menu', async () => {
    await click({ srcUrl: fake(otpauth) })
    expect(
      await h.send({ kind: 'takeImageCode', which: 'link' }, content('https://evil.test/')),
    ).toEqual({
      ok: false,
      error: 'refused',
    })
    const transfer = { ...popup, url: 'chrome-extension://kemlockid/src/transfer/index.html' }
    expect(await h.send({ kind: 'takeImageCode', which: 'migration' }, transfer)).toEqual({
      ok: true,
      value: null,
    })
    expect(await take('link')).toMatchObject({ ok: true, value: { kind: 'link' } })
  })
})
