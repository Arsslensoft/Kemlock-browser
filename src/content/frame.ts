// The menu's frame and the save prompt's (design decisions 4 and 9): an iframe to the extension's own
// page, inside a closed shadow root on the top layer, so the page can neither read it nor reach into
// it. The frame and this script talk over a MessageChannel handed across once, with a secret in the
// frame's address that the page can't see, and never in the page's own window messages.
//
// While the frame is open this script tells it, many times a second, whether it is in plain view
// (src/content/gate.ts), and answers its `check` before it acts on a click or a key.

import type { Geometry } from './dom'
import {
  listedOnce,
  otherTopLayer,
  plainAt,
  plainView,
  signatureOf,
  type Listing,
  type NotPlain,
} from './gate'
import { placeMenu, placeMenuAt, placePrompt, type Box } from './place'
import { stayAbove } from './top-layer'

export type FrameMode = 'menu' | 'save' | 'passkey'

/** What this script sends the frame over the port. */
export type ToFrame =
  | {
      kind: 'init'
      mode: FrameMode
      tabId: number
      frameId: number
      fieldId: string
      siteRules?: string
      /** The passkey card's secret, for the request it answers. */
      token?: string
      /** The menu opened by itself (a field was selected): it takes no focus until the person moves into it. */
      auto?: boolean
    }
  /** The person moved into a menu that was drawn without the focus: it takes the focus and ends its waiting. */
  | { kind: 'focus' }
  | { kind: 'state'; plain: boolean; why?: NotPlain; signature: string; arrived?: boolean }
  | { kind: 'checked'; id: number; ok: boolean; why?: NotPlain }

/** What the frame sends this script. */
export type FromFrame =
  | { kind: 'check'; id: number; x: number | null; y: number | null }
  | { kind: 'size'; height: number }
  /** The person came into a menu that opened by itself: a press, a key or a real move of the pointer, in the frame. */
  | { kind: 'moved' }
  | { kind: 'close'; refocus?: boolean; picked?: boolean }

export interface FrameEnv {
  doc: Document
  geometry: Geometry
  /** The menu page's address (`chrome.runtime.getURL`), without its hash. */
  pageUrl: string
  /** The origin the frame has, when it isn't the page address's (Chrome's `use_dynamic_url`). */
  frameOrigin?: string
  /** Where hosts are listed so the page scan and the fill's coverage test pass over them. */
  ownHosts: Set<Element>
}

export interface FrameOptions {
  mode: FrameMode
  tabId: number
  frameId: number
  fieldId: string
  siteRules?: string
  token?: string
  /** The menu opens without the focus, from a field being selected. */
  auto?: boolean
  /** The field's box (for the menu); the prompt ignores it. */
  anchor: () => Box | null
  /** The dialog or popover the host belongs in (gate.ts), null for the page's body. */
  into?: () => Element | null
  /** The frame closed because [into] no longer says where it is: another one opened there would be usable. */
  onMoved?: () => void
  /** The frame is gone: closed by the person, by Escape, or because its field went away. */
  onClose: (refocus: boolean, picked: boolean) => void
}

/**
 * The card's width, and the height it has before it reports its own. The frame is bigger than the card by
 * [gutter] on every side, for the card's shadow: the menu page's body has the same padding (menu.css).
 */
const width = { menu: 340, save: 320, passkey: 320 }
const firstHeight = { menu: 100, save: 190, passkey: 190 }
/**
 * The card's height while a menu that opened by itself waits for the person: the same whatever it holds (locked or not, one login
 * or many), as the page can read the host's size. It follows the content once the person moves in.
 */
const waitingHeight = 180
/** How long after the person comes into a menu that waited its change of size is theirs: the card is redrawn at its content's height. */
const arrivalMs = 800
const gutter = 16
/** The card's tallest: the same as its max-height in src/menu/menu.css */
const tallest = 420
const beatMs = 150

/** The styles the host keeps whatever the page's say: the important ones of a shadow tree win. */
const hostStyle = `
:host {
  position: fixed !important;
  left: var(--kemlock-left, 0px) !important;
  top: var(--kemlock-top, 0px) !important;
  right: auto !important;
  bottom: auto !important;
  width: var(--kemlock-width, 320px) !important;
  height: var(--kemlock-height, 160px) !important;
  z-index: 2147483647 !important;
  display: block !important;
  opacity: 1 !important;
  visibility: visible !important;
  filter: none !important;
  clip-path: none !important;
  mask: none !important;
  transform: none !important;
  mix-blend-mode: normal !important;
  pointer-events: auto !important;
  margin: 0 !important;
  padding: 0 !important;
  border: 0 !important;
  overflow: hidden !important;
  background: transparent !important;
  color-scheme: light dark !important;
}
iframe {
  display: block;
  width: 100%;
  height: 100%;
  border: 0;
  background: transparent;
}
`

/** Whether two boxes have the same left and top, to the pixel the host is drawn at. */
const same = (a: { left: number; top: number }, b: { left: number; top: number }): boolean =>
  Math.abs(a.left - b.left) < 1 && Math.abs(a.top - b.top) < 1

/** Whether two boxes have the same width and height, to the pixel. */
const sameSize = (a: Box, b: Box): boolean =>
  Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1

function secret(): string {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** An address's origin the way `postMessage` wants it, also for extension schemes. */
export function originOfUrl(url: string): string {
  const parsed = new URL(url)
  return `${parsed.protocol}//${parsed.host}`
}

export class MenuFrame {
  readonly host: HTMLElement
  private readonly iframe: HTMLIFrameElement
  private port: MessagePort | null = null
  private timer: ReturnType<typeof setInterval> | undefined
  /** The dialog or popover the host was put in, and what stops watching it. */
  private container: Element | null = null
  private unwatch: (() => void) | null = null
  private height: number
  /** A menu that opened by itself, until the person comes into it: its size and its place in the tab order say nothing. */
  private waiting: boolean
  /** The height the menu asked for, kept while it waits. */
  private asked: number | null = null
  /** Until when the frame's change of size is the person's coming in, not the page moving it: the time in plain view goes on. */
  private arrivedUntil = 0
  /** Where the host was put when the person came in: a frame that is anywhere else was moved, and the time in plain view starts again. */
  private arrivedAt: { left: number; top: number } | null = null
  /** Where the host was put last (the style it was given, not what the page may have made of it). */
  private placed: Box | null = null
  /** How far the card's top edge was from the field's top when the person came in: the card keeps it while it can. */
  private pinned: number | null = null
  private closed = false
  /** Not closed by the person: the page took the frame away, or another prompt took its place. */
  lost = false
  /** The page's own popovers and dialogs seen open at the last beat, so one opened since is noticed. */
  private seen = new Set<Element>()

  constructor(
    private readonly env: FrameEnv,
    private readonly options: FrameOptions,
  ) {
    const { doc } = env
    const nonce = secret()
    this.waiting = options.auto === true && options.mode === 'menu'
    this.height = this.waiting ? waitingHeight : firstHeight[options.mode]
    this.host = doc.createElement('div')
    if (typeof this.host.showPopover === 'function') this.host.setAttribute('popover', 'manual')
    const root = this.host.attachShadow({ mode: 'closed' })
    const style = doc.createElement('style')
    style.textContent = hostStyle
    this.iframe = doc.createElement('iframe')
    this.iframe.setAttribute('title', 'Klavidor')
    this.iframe.setAttribute('allow', '')
    // Tab doesn't reach a menu that nobody asked for: the person's keys are for the page's form
    if (this.waiting) this.iframe.setAttribute('tabindex', '-1')
    this.iframe.addEventListener('load', () => this.handshake(nonce), { once: true })
    this.iframe.src = `${env.pageUrl}#${options.mode}.${nonce}`
    root.append(style, this.iframe)
    env.ownHosts.add(this.host)
    this.reposition()
    if (this.closed) return
    this.container = options.into?.() ?? null
    ;(this.container ?? doc.body ?? doc.documentElement).append(this.host)
    if (this.container !== null) this.unwatch = stayAbove(this.container, this.host)
    if (typeof this.host.showPopover === 'function') {
      try {
        this.host.showPopover()
      } catch {
        // Not on the top layer: the z-index still puts it in front
      }
    }
    this.timer = setInterval(() => this.beat(), beatMs)
  }

  /** Gives the frame keyboard focus, for a menu opened by the down arrow. */
  focus(): void {
    this.iframe.focus()
  }

  /** The down arrow in the field of a menu that is already there: the frame takes the focus and its first row. */
  takeFocus(): void {
    this.arrive()
    this.iframe.focus()
    this.send({ kind: 'focus' })
  }

  private handshake(nonce: string): void {
    const target = this.iframe.contentWindow
    if (target === null || this.closed) return
    const channel = new MessageChannel()
    this.port = channel.port1
    channel.port1.onmessage = (event: MessageEvent) => this.heard(event.data)
    target.postMessage(
      { kemlock: 'port', nonce },
      this.env.frameOrigin ?? originOfUrl(this.env.pageUrl),
      [channel.port2],
    )
    const { mode, tabId, frameId, fieldId, siteRules, token, auto } = this.options
    this.send({
      kind: 'init',
      mode,
      tabId,
      frameId,
      fieldId,
      ...(siteRules !== undefined ? { siteRules } : {}),
      ...(token !== undefined ? { token } : {}),
      ...(auto === true ? { auto } : {}),
    })
    this.beat()
  }

  private send(message: ToFrame): void {
    this.port?.postMessage(message)
  }

  private heard(data: unknown): void {
    if (typeof data !== 'object' || data === null) return
    const message = data as Partial<FromFrame> & { kind?: unknown }
    switch (message.kind) {
      case 'check': {
        const { id, x, y } = message as Extract<FromFrame, { kind: 'check' }>
        if (typeof id !== 'number') return
        this.send({ kind: 'checked', id, ...this.verdictAt(x, y) })
        return
      }
      case 'size': {
        const { height } = message as Extract<FromFrame, { kind: 'size' }>
        if (typeof height !== 'number' || !Number.isFinite(height)) return
        this.asked = Math.max(80, Math.min(tallest, Math.ceil(height)))
        if (this.waiting) return
        this.height = this.asked
        this.reposition()
        return
      }
      case 'moved':
        this.arrive()
        return
      case 'close':
        {
          const { refocus, picked } = message as Extract<FromFrame, { kind: 'close' }>
          this.close(refocus === true, picked === true)
        }
        return
    }
  }

  /**
   * The person is in a menu that opened by itself: it takes its content's size and joins the tab order. The card keeps its top edge
   * where it was, as the rows under a pointer that isn't moving would move with it (a menu above its field, or pulled up from the
   * bottom of the viewport, is placed by its height). The time in plain view goes on only when the host's left and top are where
   * they were; where the card can't keep its top (it grew past the viewport or onto the field), the gate starts again.
   */
  private arrive(): void {
    if (!this.waiting) return
    this.waiting = false
    this.iframe.removeAttribute('tabindex')
    const before = this.placed
    if (this.asked !== null) {
      this.height = this.asked
      const anchor = this.options.anchor()
      this.pinned = before !== null && anchor !== null ? before.top - (anchor.top + gutter) : null
      this.reposition()
    }
    const now = this.placed
    if (before === null || now === null || !same(now, before)) return
    this.arrivedUntil = Date.now() + arrivalMs
    this.arrivedAt = { left: now.left, top: now.top }
  }

  /** Whether a press at [x], [y] of the frame (or on a key, its middle) is on a menu in plain view. */
  private verdictAt(x: number | null, y: number | null): { ok: boolean; why?: NotPlain } {
    const rect = this.env.geometry.rect(this.host)
    const px = typeof x === 'number' ? rect.left + x : rect.left + rect.width / 2
    const py = typeof y === 'number' ? rect.top + y : rect.top + rect.height / 2
    const plain = plainAt(this.host, px, py, this.env.geometry, undefined, this.env.ownHosts)
    return plain.ok ? { ok: true } : { ok: false, why: plain.why }
  }

  private beat(): void {
    if (this.closed) return
    if (!this.host.isConnected) {
      // The page took it away: it comes back or the menu ends, never half there
      const held = this.container !== null
      this.lost = true
      this.close(false)
      // Gone with its dialog, as when a sign-in closes it: the prompt is put back in the page
      if (held) this.options.onMoved?.()
      return
    }
    if (this.options.into !== undefined && this.options.into() !== this.container) {
      // Its dialog closed, or one opened over it. A frame that is moved loads again with no port, so it is opened anew
      this.lost = true
      this.close(false)
      this.options.onMoved?.()
      return
    }
    this.reposition()
    // The page cannot run between the two looks: one listing of its elements serves both
    const listing = listedOnce(this.host, this.env.ownHosts)
    this.keepLast(listing)
    const plain = plainView(
      this.host,
      this.env.geometry,
      undefined,
      this.env.ownHosts,
      false,
      listing,
    )
    const signature = signatureOf(this.env.geometry.rect(this.host))
    const arrived = this.arrival() ? { arrived: true } : {}
    this.send(
      plain.ok
        ? { kind: 'state', plain: true, signature, ...arrived }
        : { kind: 'state', plain: false, why: plain.why, signature, ...arrived },
    )
  }

  /** Whether the frame's change of size is still the person's coming in: for a short while, and only while the host is where the arrival left it. */
  private arrival(): boolean {
    if (Date.now() >= this.arrivedUntil || this.arrivedAt === null) return false
    // The box as the page's layout draws it (a transform on the host or an ancestor counts), against the one the frame was given:
    // the same place, and the size it was asked for or waits at
    const rect = this.env.geometry.rect(this.host)
    const placed = this.placed
    if (placed !== null && same(rect, this.arrivedAt) && sameSize(rect, placed)) return true
    // Moved (by the page, or by the field moving): the gate starts again, and stays so
    this.arrivedUntil = 0
    return false
  }

  /**
   * Keeps the menu last on the top layer: when the page opens a popover after it, the menu is shown
   * again, so what the page draws is behind it. (A page's popover still counts as covering it.)
   */
  private keepLast(listing: Listing): void {
    const host = this.host
    if (typeof host.showPopover !== 'function' || typeof host.hidePopover !== 'function') return
    const open = new Set(otherTopLayer(host, this.env.ownHosts, listing))
    const later = [...open].some((other) => !this.seen.has(other))
    this.seen = open
    if (!later) return
    try {
      host.hidePopover()
      host.showPopover()
    } catch {
      // Not shown as a popover: the z-index still puts it in front
    }
  }

  /** Puts the host where its field is now: under it, or at the top right for the prompt. */
  reposition(): void {
    const viewport = this.env.geometry.viewport()
    // The host is the card and its gutter, which has to lie inside the viewport as a whole (src/content/gate.ts)
    const size = { width: width[this.options.mode] + 2 * gutter, height: this.height + 2 * gutter }
    let box: Box
    if (this.options.mode !== 'menu') {
      // The card, not the gutter, sits 16px from the corner
      const placed = placePrompt(size, viewport)
      box = {
        ...placed,
        left: Math.min(placed.left + gutter, viewport.width - placed.width),
        top: Math.max(0, placed.top - gutter),
      }
    } else {
      const anchor = this.options.anchor()
      if (anchor === null) {
        this.close(false)
        return
      }
      // The card, not the gutter, lines up with the field and keeps its distance from it: below the field
      // the host starts [gutter] higher, above it [gutter] lower, which is the field grown sideways and
      // shrunk up and down by the gutter
      const field = {
        left: anchor.left - gutter,
        top: anchor.top + gutter,
        width: anchor.width,
        height: anchor.height - 2 * gutter,
      }
      const kept =
        this.pinned === null ? null : placeMenuAt(field, size, viewport, field.top + this.pinned)
      // A card that can't keep its top goes where the field puts it, and stays there
      if (this.pinned !== null && kept === null) this.pinned = null
      box = kept ?? placeMenu(field, size, viewport)
    }
    this.placed = box
    const style = this.host.style
    style.setProperty('--kemlock-left', `${box.left}px`)
    style.setProperty('--kemlock-top', `${box.top}px`)
    style.setProperty('--kemlock-width', `${box.width}px`)
    style.setProperty('--kemlock-height', `${box.height}px`)
  }

  get isOpen(): boolean {
    return !this.closed
  }

  close(refocus: boolean, picked = false): void {
    if (this.closed) return
    this.closed = true
    clearInterval(this.timer)
    this.unwatch?.()
    this.port?.close()
    this.port = null
    this.env.ownHosts.delete(this.host)
    this.host.remove()
    this.options.onClose(refocus, picked)
  }
}
