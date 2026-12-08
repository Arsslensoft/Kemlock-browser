// "Add code to Kemlock" on an image (README: the right-click menu). The image is read here, the QR code in it by the core (the same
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
import { hostOf } from './site'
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
export type ImageProblem = 'unreadable' | 'noQr' | 'notOtp'

const isSvgUrl = (address: string): boolean =>
  /^data:image\/svg/i.test(address) || /^https?:[^#?]*\.svg(?:[?#]|$)/i.test(address)

/** The base64 of bytes, in pieces the call stack can take. */
export function base64Of(bytes: Uint8Array): string {
  let text = ''
  for (let at = 0; at < bytes.length; at += 0x8000)
    text += String.fromCharCode(...bytes.subarray(at, at + 0x8000))
  return btoa(text)
}

/** The picture at an `http(s)` address as a data URL, or null when it can't be had, isn't a bitmap or is too long. */
export async function fetchImage(address: string): Promise<string | null> {
  try {
    const response = await fetch(address, { credentials: 'omit', referrerPolicy: 'no-referrer' })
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
  async fromMenu(info: chrome.contextMenus.OnClickData, tab: chrome.tabs.Tab | undefined): Promise<void> {
    const tabId = tab?.id
    if (tabId === undefined) return
    let image: string | null = null
    try {
      image = await this.imageOf(info, tab)
    } catch {
      image = null
    }
    if (image === null) return this.host.say('unreadable')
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
        host: address === undefined ? null : hostOf(address),
        at: this.d.now(),
      })
      await openPopup(tabId)
    } else if (lower.startsWith('otpauth-migration://')) {
      await this.hold({ kind: 'migration', image, at: this.d.now() })
      await chrome.tabs.create({ url: chrome.runtime.getURL('src/transfer/index.html#import') })
    } else return this.host.say('notOtp')
  }

  /** The picture of the image that was clicked, by the ways in the file's header; null when none works. */
  private async imageOf(
    info: chrome.contextMenus.OnClickData,
    tab: chrome.tabs.Tab,
  ): Promise<string | null> {
    const src = info.srcUrl
    if (src !== undefined && src !== '') {
      if (/^data:image\//i.test(src) && !isSvgUrl(src)) return src.length <= longestImage ? src : null
      if (/^https?:/i.test(src) && !isSvgUrl(src)) {
        const fetched = await fetchImage(src)
        if (fetched !== null) return fetched
      }
      const drawn = await this.viaPage(tab.id!, info.frameId ?? 0, src)
      if (drawn !== null) return drawn
    }
    try {
      return await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' })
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
