// "Add code to Klavidor" on an image (README: the right-click menu). The image is read here, the QR code in it by the core (the same
// reader as Add a code and the transfer tab), and what it holds is kept for a few minutes, in memory, until the page that adds it asks:
//
// - an `otpauth://` link goes to Add a code in the popup, previewed and named before it is added;
// - an `otpauth-migration://` link (Google Authenticator's export) goes to the transfer tab's import, which reads the image again.
//
// Getting the picture is the hard part. A `data:` address is the picture. An `http(s)` one is fetched from here, which works where the
// extension may reach the site (the all-sites access, or the site's own CORS answer). A `blob:` address, an SVG, or a picture the
// background may not fetch is asked of the content script of the frame the picture is in, which draws it as the page does. When even
// that can't, the tab in front is captured (activeTab, which the right-click gives) and the code is looked for in what is on screen.
//
// The vault may be locked: the code is read and kept, the popup or tab that opens shows the unlock first and asks after.
import type { ImageCodeTaken } from '../shared/fill-api'
import type { ToContent } from '../shared/messages'
import type { Deps } from './deps'
import { openPopup } from './popup-open'
import { injectContentScript } from './site-access'
import { websiteOf } from './site'
import { keepMs } from './tabs'

export const imageMenuId = 'kemlock-add-code'
const heldKey = 'kemlock_image_code'

/** The longest picture taken, as the characters of its data URL (the transfer tab takes 22 million). */
export const longestImage = 12 * 1024 * 1024
/** Above this a picture is held in memory only, not in the session storage. */
const sessionLimit = 2 * 1024 * 1024

type Held =
  | { kind: 'link'; link: string; host: string | null; at: number }
  | { kind: 'migration'; image: string; at: number }

/** Why an image gave no code, as the notification says it. */
export type ImageProblem = 'unreadable' | 'noQr' | 'notOtp' | 'screen'

const isSvgUrl = (address: string): boolean =>
  /^data:image\/svg/i.test(address) || /^https?:[^#?]*\.svg(?:[?#]|$)/i.test(address)

/** The base64 of bytes, in pieces the call stack can take. */
export function base64Of(bytes: Uint8Array): string {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}

/**
 * Whether [host] (a URL's `hostname`) is this machine's or a private network's: `localhost`, a name that only a local network
 * resolves, a loopback, private, link-local or carrier-grade address (IPv4, IPv6 and IPv4-mapped IPv6). An image there is never fetched
 * from the background, which could be made to reach what a page of a site can't.
 */
export function isPrivateHost(host: string): boolean {
  const name = host
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  if (
    name === '' ||
    name === 'localhost' ||
    // A name of one label is one a local network resolves (`nas`)
    (!name.includes('.') && !name.includes(':')) ||
    /\.(?:localhost|local|internal|lan|home|corp|intranet)$/.test(name)
  )
    return true
  const v4 = /^(?:::ffff:)?(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(name)
  if (v4 !== null) {
    const [a, b] = [Number(v4[1]), Number(v4[2])]
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    )
  }
  if (name.includes(':')) {
    // IPv6: the unspecified and loopback addresses, unique-local (fc00::/7), link-local (fe80::/10), and IPv4-mapped in hex
    return (
      name === '::' ||
      name === '::1' ||
      /^f[cd][0-9a-f]{2}:/.test(name) ||
      /^fe[89ab][0-9a-f]:/.test(name) ||
      /^::ffff:[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(name)
    )
  }
  // A bare number or a hex address (http://2130706433/) is an IPv4 address written another way
  return /^(?:0x[0-9a-f]+|\d+)$/.test(name)
}

/** The picture at an `http(s)` address as a data URL, or null when it can't be had, isn't a bitmap or is too long. */
export async function fetchImage(address: string): Promise<string | null> {
  try {
    const url = new URL(address)
    if (isPrivateHost(url.hostname)) return null
    // A redirect is refused: it could lead anywhere, the private network included
    const response = await fetch(address, {
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      redirect: 'error',
    })
    if (!response.ok) return null
    const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
    if (!type.startsWith('image/') || type.includes('svg')) return null
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.length === 0 || bytes.length * 1.4 > longestImage) return null
    return `data:${type};base64,${base64Of(bytes)}`
  } catch {
    return null
  }
}

/** Where an image is drawn in the tab, in CSS pixels, and how many screenshot pixels are one of them. */
interface Rect {
  box: { x: number; y: number; width: number; height: number }
  ratio: number
}

/** The part of the screenshot [shot] the image [rect] covers, with a margin for the code's quiet zone; null when it can't be cut. */
async function cropTo(shot: string, rect: Rect): Promise<string | null> {
  try {
    if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap !== 'function')
      return null
    const bitmap = await createImageBitmap(await (await fetch(shot)).blob())
    const margin = 8 * rect.ratio
    const x = Math.max(0, Math.floor(rect.box.x * rect.ratio - margin))
    const y = Math.max(0, Math.floor(rect.box.y * rect.ratio - margin))
    const width = Math.min(bitmap.width - x, Math.ceil(rect.box.width * rect.ratio + 2 * margin))
    const height = Math.min(bitmap.height - y, Math.ceil(rect.box.height * rect.ratio + 2 * margin))
    if (width < 8 || height < 8) return null
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')
    if (context === null) return null
    context.drawImage(bitmap, x, y, width, height, 0, 0, width, height)
    const blob = await canvas.convertToBlob({ type: 'image/png' })
    return `data:image/png;base64,${base64Of(new Uint8Array(await blob.arrayBuffer()))}`
  } catch {
    return null
  }
}

/** Takes what the background needs of itself to read an image and say what came of it. */
export interface ImageHost {
  d: Deps
  /** Tells the person something went wrong, in a notification. */
  say(problem: ImageProblem): Promise<void>
}

export class ImageCodes {
  private memory: Held | undefined

  constructor(private readonly host: ImageHost) {}

  private get d(): Deps {
    return this.host.d
  }

  /** The right-click on an image was used. */
  async fromMenu(
    info: chrome.contextMenus.OnClickData,
    tab: chrome.tabs.Tab | undefined,
  ): Promise<void> {
    if (tab?.id === undefined) return
    const tabId = tab.id
    let got: { image: string; screen: boolean } | null
    try {
      got = await this.imageOf(info, tab)
    } catch {
      got = null
    }
    if (got === null) return this.host.say('unreadable')
    const image = got.image
    // The whole visible page was looked at, not the picture that was clicked: the person is told, whatever comes of it
    if (got.screen) await this.host.say('screen')
    let text: string | null
    try {
      text = await this.d.core.readQr(image)
    } catch {
      return this.host.say('unreadable')
    }
    if (text === null) return this.host.say('noQr')
    const link = text.trim()
    const lower = link.toLowerCase()
    if (lower.startsWith('otpauth://')) {
      const address = info.pageUrl ?? tab.url
      await this.hold({
        kind: 'link',
        link,
        host: address === undefined ? null : websiteOf(address),
        at: this.d.now(),
      })
      await openPopup(tabId)
    } else if (lower.startsWith('otpauth-migration://')) {
      await this.hold({ kind: 'migration', image, at: this.d.now() })
      await chrome.tabs.create({ url: chrome.runtime.getURL('src/transfer/index.html#import') })
    } else return this.host.say('notOtp')
  }

  /**
   * The picture of the image that was clicked, by the ways in the file's header; null when none works. The last way is the tab's
   * screenshot, cropped to the clicked image when the top frame says where it is drawn; otherwise it is the whole visible page
   * (`screen`), which the person is told.
   */
  private async imageOf(
    info: chrome.contextMenus.OnClickData,
    tab: chrome.tabs.Tab,
  ): Promise<{ image: string; screen: boolean } | null> {
    const src = info.srcUrl
    if (src !== undefined && src !== '') {
      if (/^data:image\//i.test(src) && !isSvgUrl(src))
        return src.length <= longestImage ? { image: src, screen: false } : null
      if (/^https?:/i.test(src) && !isSvgUrl(src)) {
        const fetched = await fetchImage(src)
        if (fetched !== null) return { image: fetched, screen: false }
      }
      const drawn = await this.viaPage(tab.id!, info.frameId ?? 0, src)
      if (drawn !== null) return { image: drawn, screen: false }
    }
    let shot: string
    try {
      shot = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' })
    } catch {
      return null
    }
    if (src !== undefined && src !== '' && (info.frameId ?? 0) === 0 && tab.id !== undefined) {
      const rect = await this.rectOf(tab.id, src)
      const cropped = rect === null ? null : await cropTo(shot, rect)
      if (cropped !== null) return { image: cropped, screen: false }
    }
    return { image: shot, screen: true }
  }

  /** Where the top frame draws the `<img>` at [src], in CSS pixels, and the screen's pixel ratio; null when it can't say. */
  private async rectOf(tabId: number, src: string): Promise<Rect | null> {
    try {
      const message: ToContent = { kind: 'imageRect', src }
      const answer = (await chrome.tabs.sendMessage(tabId, message, { frameId: 0 })) as
        { ok?: unknown; rect?: Partial<Rect['box']>; ratio?: unknown } | undefined
      const box = answer?.rect
      if (
        answer?.ok !== true ||
        box === undefined ||
        ![box.x, box.y, box.width, box.height].every(
          (n) => typeof n === 'number' && Number.isFinite(n),
        ) ||
        typeof answer.ratio !== 'number' ||
        !(answer.ratio > 0)
      )
        return null
      return { box: box as Rect['box'], ratio: answer.ratio }
    } catch {
      return null
    }
  }

  /** Asks the content script of the frame to draw the picture, giving the frame the script first when it has none. */
  private async viaPage(tabId: number, frameId: number, src: string): Promise<string | null> {
    const ask = async (): Promise<string | null> => {
      const message: ToContent = { kind: 'imageData', src }
      const answer = (await chrome.tabs.sendMessage(tabId, message, { frameId })) as
        { ok?: unknown; dataUrl?: unknown } | undefined
      return answer?.ok === true &&
        typeof answer.dataUrl === 'string' &&
        answer.dataUrl.length <= longestImage &&
        /^data:image\//i.test(answer.dataUrl)
        ? answer.dataUrl
        : null
    }
    try {
      return await ask()
    } catch {
      try {
        await injectContentScript(tabId, [frameId])
        return await ask()
      } catch {
        return null
      }
    }
  }

  /* ------------------------------------------------------------------------------------------- */
  /* What is held                                                                                   */
  /* ------------------------------------------------------------------------------------------- */

  private async hold(held: Held): Promise<void> {
    this.memory = held
    const size = held.kind === 'migration' ? held.image.length : held.link.length
    if (this.d.vault.sessionTrusted && size <= sessionLimit)
      await chrome.storage.session.set({ [heldKey]: held })
    else await chrome.storage.session.remove(heldKey).catch(() => undefined)
  }

  private async held(): Promise<Held | undefined> {
    let held = this.memory
    if (held === undefined && this.d.vault.sessionTrusted)
      held = (await chrome.storage.session.get(heldKey))[heldKey] as Held | undefined
    if (held === undefined) return undefined
    if (this.d.now() - held.at > keepMs) {
      await this.drop()
      return undefined
    }
    return held
  }

  async drop(): Promise<void> {
    this.memory = undefined
    await chrome.storage.session.remove(heldKey).catch(() => undefined)
  }

  /**
   * The code an image's menu read, for the page that adds it, once. A link is previewed by the core (a link it can't read is told
   * `notAnOtpauth`); a migration is opened as an import. A held code of the other kind stays for its own page.
   */
  async take(kind: 'link' | 'migration'): Promise<ImageCodeTaken | null> {
    const held = await this.held()
    if (held === undefined || held.kind !== kind) return null
    const { core } = this.d
    if (held.kind === 'link') {
      const preview = await core.previewCode(held.link)
      await this.drop()
      return {
        kind: 'link',
        preview: {
          otpauth: held.link,
          issuer: preview.issuer,
          account: preview.account,
          ...(held.host === null ? {} : { website: held.host }),
          ...(preview.existing === null ? {} : { existing: preview.existing }),
        },
      }
    }
    const opened = await core.transferOpenQr([held.image])
    await this.drop()
    return { kind: 'migration', opened }
  }
}
