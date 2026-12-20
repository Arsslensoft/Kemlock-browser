// The content script's whole job in one frame (design decisions 3, 4, 7, 9, 10): find fields and say
// so, place the button in each, open the menu frame, fill the one field the background names, and
// watch forms being sent. It holds no item. Everything it needs from the page and the browser comes
// in through `Deps`, so the tests run it over a jsdom page with a stand-in background.

import type { ContentApi, FormPart } from '../shared/api'
import type { FieldKind } from '../shared/messages'
import { Badge } from './badge'
import { readSent, sameSent, sendsForm, formOf, within, type Sent } from './capture'
import { fieldNames, isVisible, pageGeometry, type FieldElement, type Geometry } from './dom'
import { fillCustom, type CustomEntry } from './custom-fill'
import { fillEntry, longestValue } from './fill'
import { CardCapture, IdentityCapture } from './form-capture'
import { fillFormEntry, longestAlternative, mostAlternatives } from './form-fill'
import { MenuFrame, type FrameMode } from './frame'
import { findImage, imageDataUrl } from './image'
import { pressableAt } from './gate'
import { boundsOf, placeBadge, type Box } from './place'
import { siteRulesOf } from './rules'
import { strictlyVisible } from './strict'
import { scanFrame, signatureOfReports, type Registered, type Registry } from './scan'
import { withForms } from './scan-forms'

/** What the background sends a frame of its tab (ToContent in src/shared/messages.ts). */
export type Incoming =
  | { kind: 'fill'; fieldId: string; value: string; origin?: string; alt?: unknown }
  | { kind: 'openMenu'; fieldId: string }
  | { kind: 'closeMenus' }
  | { kind: 'contextTarget' }
  | { kind: 'savePrompt'; token: string }
  | { kind: 'promptOpen' }
  | { kind: 'passkeyPrompt'; token: string }
  | { kind: 'passkeyClose'; token: string }
  | { kind: 'frameVisible'; origin: string }
  | { kind: 'focusTarget' }
  | { kind: 'hideButtons' }
  | { kind: 'imageData'; src: string }
  | { kind: 'imageRect'; src: string }
  | { kind: 'fillCustom'; fields: unknown; origin?: string }

/** What a frame answers `contextTarget` with: the field the right-click was on. */
export interface ContextTarget {
  fieldId: string
  kind: FieldKind
  boxes?: number
  rules?: string
  part?: FormPart
  group?: string
}

export type Call = <K extends keyof ContentApi>(
  kind: K,
  args: Parameters<ContentApi[K]>[0],
) => Promise<Awaited<ReturnType<ContentApi[K]>>>

export interface Deps {
  doc: Document
  call: Call
  /** `chrome.runtime.getURL('src/menu/index.html')`. */
  pageUrl: string
  /**
   * The origin the menu frame really has. Chrome serves the frame from a per-session address
   * (`use_dynamic_url`), whose origin is not the frame's: the port goes to this one. Defaults to the page address's.
   */
  frameOrigin?: string
  /** The button's accessible name. */
  label: string
  /** This frame's origin as the browser has it (`window.origin`): a fill meant for another is refused. */
  origin: string
  /** Whether this is the page's top frame, which alone shows the save prompt. */
  isTop: boolean
  geometry?: Geometry
}

/** A press on a form's button that may be a send, until the page navigates or the form goes. */
interface Armed {
  sent: Sent
  at: number
  form: HTMLFormElement | null
  elements: FieldElement[]
}

export const armedForMs = 10_000
const scanDelayMs = 150
const sameSendMs = 3_000

export class Controller {
  private readonly deps: Deps
  private readonly doc: Document
  private readonly geometry: Geometry
  /** The page's geometry as it is, our own hosts included: what the view of the menu and buttons is judged on. */
  private readonly raw: Geometry
  private readonly nameOf = fieldNames()
  private readonly ownHosts = new Set<Element>()
  private readonly badges = new Map<string, Badge>()
  private registry: Registry = new Map()
  private newPasswords: HTMLInputElement[] = []
  private manual: Registered | null = null
  /** The field the person last opened a menu on: what a fill of a card or an identity is near. */
  private reach: string | null = null
  private lastContext: FieldElement | null = null
  private lastReports: string | null = null
  /** The secret of the passkey card on show, which the card is given and the page never is. */
  private cardToken: string | null = null
  private buttons = false
  private scanTimer: ReturnType<typeof setTimeout> | undefined
  private placeQueued = false
  private frame: MenuFrame | null = null
  private prompt: MenuFrame | null = null
  private who: Promise<{ tabId: number; frameId: number }> | null = null
  private armed: Armed | null = null
  private lastSent: { sent: Sent; at: number } | null = null
  private readonly cardCapture: CardCapture
  private readonly identityCapture: IdentityCapture
  private readonly watched = new WeakSet<ShadowRoot>()
  private stopped = false

  constructor(deps: Deps) {
    this.deps = deps
    this.doc = deps.doc
    const own = deps.geometry ?? pageGeometry(deps.doc)
    // The menu and the buttons sit over the page; they don't cover a field for the fill's test
    this.raw = own
    this.geometry = {
      rect: (element) => own.rect(element),
      elementsAt: (x, y) => own.elementsAt(x, y).filter((element) => !this.ownHosts.has(element)),
      viewport: () => own.viewport(),
    }
    this.cardCapture = new CardCapture(
      (sent) => void deps.call('cardSent', sent).catch(() => undefined),
      () => this.geometry,
    )
    this.identityCapture = new IdentityCapture(
      (sent) => void deps.call('identitySent', sent).catch(() => undefined),
      () => this.geometry,
    )
  }

  /* ------------------------------------------------------------------------------------------ */
  /* Finding fields                                                                              */
  /* ------------------------------------------------------------------------------------------ */

  /** Reads the frame, reports what changed, and keeps the buttons where the fields are. */
  async scan(asked = false): Promise<void> {
    if (this.stopped) return
    const scan = withForms(
      scanFrame(this.doc, this.nameOf, this.geometry),
      this.doc,
      this.nameOf,
      this.geometry,
    )
    this.registry = scan.registry
    this.newPasswords = scan.newPasswords
    this.watchShadowForms()
    const signature = signatureOfReports(scan.reports)
    if (signature !== this.lastReports && !(this.lastReports === null && signature === '')) {
      this.lastReports = signature
      try {
        const answer = await this.deps.call('fields', {
          fields: scan.reports,
          ...(asked ? { asked: true } : {}),
        })
        this.buttons = answer.buttons
      } catch {
        this.buttons = false
      }
    } else if (this.lastReports === null) this.lastReports = ''
    this.syncBadges()
    this.flushIfGone()
    this.cardCapture.afterScan()
    this.identityCapture.afterScan()
  }

  /**
   * A `submit` is not composed: the document never hears one from a form in an open shadow root. So each root that holds a field
   * gets its own listener, once.
   */
  private watchShadowForms(): void {
    for (const entry of this.registry.values()) {
      let root: Node | undefined = entry.elements[0]?.getRootNode()
      while (root instanceof ShadowRoot) {
        if (!this.watched.has(root)) {
          this.watched.add(root)
          root.addEventListener('submit', (event) => this.submitted(event), {
            capture: true,
            passive: true,
          })
        }
        root = root.host.getRootNode()
      }
    }
  }

  /**
   * Reports the frame's fields again, whether or not they changed: the background forgot what this frame reported (a second
   * injection asks for it) and waits to hear it.
   */
  reportAgain(asked = false): Promise<void> {
    this.lastReports = null
    return this.scan(asked)
  }

  /** A rescan soon: forms that appear later, a field that changes, a page that moves. */
  schedule(): void {
    if (this.stopped || this.scanTimer !== undefined) return
    this.scanTimer = setTimeout(() => {
      this.scanTimer = undefined
      void this.scan()
    }, scanDelayMs)
  }

  /** The box of a field in the viewport (a code in boxes: from its first box to its last). */
  private boxOf(entry: Registered): Box | null {
    const boxes = entry.elements.filter((e) => e.isConnected).map((e) => this.geometry.rect(e))
    if (boxes.length !== entry.elements.length) return null
    return boundsOf(boxes)
  }

  private syncBadges(): void {
    for (const [id, badge] of this.badges) {
      const entry = this.registry.get(id)
      if (!this.buttons || entry === undefined || !this.wantsBadge(entry)) {
        this.ownHosts.delete(badge.host)
        badge.host.remove()
        this.badges.delete(id)
      }
    }
    if (!this.buttons) return
    for (const [id, entry] of this.registry) {
      if (this.badges.has(id) || !this.wantsBadge(entry)) continue
      const badge = new Badge(this.doc, this.deps.label, (event) => this.pressed(id, event))
      this.badges.set(id, badge)
      this.ownHosts.add(badge.host)
      this.attach(badge.host)
    }
    this.place()
  }

  /**
   * Whether a field gets a button. A sign-in or code field always does; a card or identity form has many fields, so its button is
   * on the first text field of the block (a select's own arrow is where the button would go) and on the field the person is in,
   * not on all of them.
   */
  private wantsBadge(entry: Registered): boolean {
    if (entry.kind !== 'card' && entry.kind !== 'identity') return true
    const active = this.doc.activeElement
    if (active !== null && (entry.elements as Element[]).includes(active)) return true
    const block = [...this.registry.values()].filter(
      (other) => other.kind === entry.kind && other.group === entry.group,
    )
    const first = block.find((other) => other.elements[0] instanceof HTMLInputElement) ?? block[0]
    return first === entry
  }

  private attach(host: Element): void {
    ;(this.doc.body ?? this.doc.documentElement).append(host)
  }

  /** Moves every button to its field (scroll, resize, layout changes). */
  place(): void {
    const { width, height } = this.geometry.viewport()
    for (const [id, badge] of this.badges) {
      const entry = this.registry.get(id)
      const box = entry === undefined ? null : this.boxOf(entry)
      let at: Box | null = null
      if (box !== null && box.left + box.width > 0 && box.top + box.height > 0)
        if (box.left < width && box.top < height)
          at = placeBadge(box, entry !== undefined && entry.elements.length > 1)
      badge.place(at)
      if (!badge.host.isConnected) this.attach(badge.host)
    }
  }

  /** `place` at most once per frame of the page's drawing. */
  queuePlace(): void {
    if (this.placeQueued || this.badges.size === 0) return
    this.placeQueued = true
    const view = this.doc.defaultView
    const run = () => {
      this.placeQueued = false
      this.place()
    }
    if (view !== null && typeof view.requestAnimationFrame === 'function')
      view.requestAnimationFrame(run)
    else setTimeout(run, 16)
  }

  /** Whether a mutation record is about Kemlock's own elements, which must not trigger a rescan. */
  ownMutation(record: MutationRecord): boolean {
    if (this.ownHosts.has(record.target as Element)) return true
    if (record.type !== 'childList') return false
    const nodes = [...record.addedNodes, ...record.removedNodes]
    return nodes.length > 0 && nodes.every((node) => this.ownHosts.has(node as Element))
  }

  /* ------------------------------------------------------------------------------------------ */
  /* The menu                                                                                    */
  /* ------------------------------------------------------------------------------------------ */

  private identity(): Promise<{ tabId: number; frameId: number }> {
    if (this.who === null) {
      const who = this.deps.call('frame', {})
      who.catch(() => {
        if (this.who === who) this.who = null
      })
      this.who = who
    }
    return this.who
  }

  /** A press on a button: a person's, on a button in plain view. */
  private pressed(id: string, event: MouseEvent): void {
    if (!event.isTrusted) return
    const badge = this.badges.get(id)
    if (badge === undefined) return
    const small = { width: 8, height: 8 }
    const plain = pressableAt(badge.host, event.clientX, event.clientY, this.raw, small)
    if (!plain.ok) return
    void this.openMenu(id, 'click')
  }

  /**
   * Opens the menu on a field: by the button, the down arrow, or the background asking, each of which the person did and
   * which takes the focus, or by itself ('auto', a field being selected), which takes none from the page.
   */
  async openMenu(id: string, via: 'click' | 'key' | 'auto'): Promise<boolean> {
    const entry = this.registry.get(id) ?? (this.manual?.id === id ? this.manual : null)
    if (entry === null || this.stopped) return false
    this.reach = id
    this.closeMenu(false)
    let who: { tabId: number; frameId: number }
    let token: string
    try {
      who = await this.identity()
      token = await this.menuToken(id)
      if (token === '') return false
    } catch {
      return false
    }
    if (this.frame !== null || this.stopped) {
      void this.deps.call('closeMenu', { token }).catch(() => undefined)
      return false
    }
    const siteRules = entry.kind === 'newPassword' ? siteRulesOf(this.newPasswords) : undefined
    const frame = this.frameFor(
      'menu',
      who,
      id,
      siteRules,
      () => {
        const current = this.registry.get(id) ?? (this.manual?.id === id ? this.manual : null)
        return current === null ? null : this.boxOf(current)
      },
      token,
      via === 'auto',
    )
    if (frame === null) {
      void this.deps.call('closeMenu', { token }).catch(() => undefined)
      return false
    }
    this.frame = frame
    if (via !== 'auto') frame.focus()
    return true
  }

  /**
   * The background's token for a menu on the field [id]. When it doesn't know the field (it forgot the frame's report, as when a
   * single-page site changes its address), the frame reports again and asks once more.
   */
  private async menuToken(id: string): Promise<string> {
    try {
      return (await this.deps.call('openMenu', { fieldId: id }))?.token ?? ''
    } catch {
      await this.reportAgain()
      if (this.stopped || !this.registry.has(id)) return ''
      return (await this.deps.call('openMenu', { fieldId: id }))?.token ?? ''
    }
  }

  private frameFor(
    mode: FrameMode,
    who: { tabId: number; frameId: number },
    fieldId: string,
    siteRules: string | undefined,
    anchor: () => Box | null,
    token?: string,
    auto = false,
  ): MenuFrame | null {
    try {
      const frame: MenuFrame = new MenuFrame(
        {
          doc: this.doc,
          geometry: this.raw,
          pageUrl: this.deps.pageUrl,
          ...(this.deps.frameOrigin !== undefined ? { frameOrigin: this.deps.frameOrigin } : {}),
          ownHosts: this.ownHosts,
        },
        {
          mode,
          tabId: who.tabId,
          frameId: who.frameId,
          fieldId,
          ...(siteRules !== undefined ? { siteRules } : {}),
          ...(token !== undefined ? { token } : {}),
          ...(auto ? { auto } : {}),
          anchor,
          onClose: (refocus) => {
            if (this.frame === frame) this.frame = null
            if (this.prompt === frame) {
              this.prompt = null
              this.cardToken = null
            }
            // A save prompt the page took away was not closed by the person: it is shown again on the next page
            if ((mode === 'menu' || (mode === 'save' && !frame.lost)) && token !== undefined) {
              void this.deps.call('closeMenu', { token }).catch(() => undefined)
            }
            if (refocus) this.refocus(fieldId)
          },
        },
      )
      return frame
    } catch {
      return null
    }
  }

  private refocus(id: string): void {
    const entry = this.registry.get(id) ?? this.manual
    entry?.elements[0]?.focus({ preventScroll: true })
  }

  closeMenu(refocus: boolean): void {
    this.frame?.close(refocus)
  }

  get menuOpen(): boolean {
    return this.frame !== null
  }

  /** Whether an event's path runs through one of Kemlock's own elements. */
  isOwn(path: EventTarget[]): boolean {
    return path.some((node) => this.ownHosts.has(node as Element))
  }

  /** The down arrow in a recognised field, with buttons on, opens its menu (spec). */
  arrowDown(event: KeyboardEvent): void {
    if (!event.isTrusted) return
    if (!this.buttons || event.defaultPrevented) return
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const target = event.composedPath()[0]
    // A select and a text area use the arrow for what they are: choosing an option, moving between lines
    if (!(target instanceof HTMLInputElement)) return
    for (const entry of this.registry.values()) {
      if (entry.elements[0] !== target) continue
      event.preventDefault()
      void this.openMenu(entry.id, 'key')
      return
    }
  }

  /** Notes the field a right-click is on, for the background's `contextTarget` that follows. */
  contextMenu(event: MouseEvent): void {
    const target = event.composedPath()[0]
    this.lastContext =
      target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : null
  }

  /**
   * The field the right-click menu was used on: a registered one, or any other text field, which
   * becomes fillable (spec "Any field fills from the right-click menu"). Null when it was on none.
   */
  contextTarget(focusOnly = false): ContextTarget | null {
    // A shortcut is answered by the frame the person is in: another frame of the page, whose own field has focus, says nothing
    if (focusOnly && !this.doc.hasFocus()) return null
    // A shortcut asks about the field the person is in, never about the last right-click
    const element =
      (focusOnly ? null : this.lastContext) ??
      (this.doc.activeElement instanceof HTMLInputElement ||
      this.doc.activeElement instanceof HTMLTextAreaElement
        ? this.doc.activeElement
        : null)
    if (element === null || !element.isConnected) return null
    if (['hidden', 'checkbox', 'radio', 'file', 'submit', 'button', 'image'].includes(element.type))
      return null
    for (const entry of this.registry.values()) {
      if (entry.kind === 'manual' || !entry.elements.includes(element)) continue
      this.reach = entry.id
      // A card's or an identity's field says what it asks for, and the format it shows, instead of a site's password rules
      const rules =
        entry.kind === 'newPassword'
          ? siteRulesOf(this.newPasswords)
          : entry.format === '' || entry.format === undefined
            ? undefined
            : entry.format
      return {
        fieldId: entry.id,
        kind: entry.kind,
        ...(entry.elements.length > 1 ? { boxes: entry.elements.length } : {}),
        ...(rules !== undefined ? { rules } : {}),
        ...(entry.part === undefined ? {} : { part: entry.part }),
        ...(entry.group === undefined ? {} : { group: entry.group }),
      }
    }
    // Any other field is a login's, and only a plain input is one
    if (!(element instanceof HTMLInputElement)) return null
    const id = this.nameOf(element)
    this.manual = { id, kind: 'manual', elements: [element] }
    const kind: FieldKind = element.type === 'password' ? 'password' : 'username'
    const rules = element.type === 'password' ? siteRulesOf([element]) : undefined
    return { fieldId: id, kind, ...(rules !== undefined ? { rules } : {}) }
  }

  /* ------------------------------------------------------------------------------------------ */
  /* The background's messages                                                                   */
  /* ------------------------------------------------------------------------------------------ */

  /** The answer to a message from the background, or undefined for one that isn't ours. */
  handle(message: unknown): unknown {
    if (typeof message !== 'object' || message === null) return undefined
    const { kind } = message as { kind?: unknown }
    switch (kind) {
      case 'fill': {
        const { fieldId, value, origin, alt } = message as Incoming & { kind: 'fill' }
        if (typeof fieldId !== 'string' || typeof value !== 'string') return { ok: false }
        // The page may have gone to another site since the background matched the item
        if (origin !== undefined && origin !== this.deps.origin) return { ok: false }
        return { ok: this.fill(fieldId, value, alternatives(alt)) }
      }
      case 'openMenu': {
        const { fieldId } = message as Incoming & { kind: 'openMenu' }
        if (typeof fieldId !== 'string') return { ok: false }
        // The person asked (the right-click menu, a shortcut) or it is the code after their password: the menu takes the keyboard
        return this.openMenu(fieldId, 'key').then((ok) => ({ ok }))
      }
      case 'ping':
        return { ok: true }
      case 'report':
        return this.reportAgain(true).then(() => ({ ok: true }))
      case 'closeMenus':
        this.frame?.close(false)
        this.prompt?.close(false)
        return { ok: true }
      case 'contextTarget':
        return this.contextTarget()
      case 'focusTarget':
        return this.contextTarget(true)
      case 'hideButtons':
        // The person hid the button on this site: it goes at once, and the next scan finds the answer is still no
        this.buttons = false
        this.syncBadges()
        return { ok: true }
      case 'imageData': {
        const { src } = message as Incoming & { kind: 'imageData' }
        if (typeof src !== 'string') return { ok: false }
        return imageDataUrl(this.doc, src).then((dataUrl) =>
          dataUrl === null ? { ok: false } : { ok: true, dataUrl },
        )
      }
      case 'imageRect': {
        // Only the top frame's pictures: a frame's own coordinates are not the screenshot's
        const { src } = message as Incoming & { kind: 'imageRect' }
        if (typeof src !== 'string' || !this.deps.isTop) return { ok: false }
        const found = findImage(this.doc, src)
        if (found === null) return { ok: false }
        const box = found.getBoundingClientRect()
        const ratio = this.doc.defaultView?.devicePixelRatio ?? 1
        return box.width < 1 || box.height < 1
          ? { ok: false }
          : {
              ok: true,
              rect: { x: box.left, y: box.top, width: box.width, height: box.height },
              ratio,
            }
      }
      case 'fillCustom': {
        const { fields, origin } = message as Incoming & { kind: 'fillCustom' }
        if (origin !== undefined && origin !== this.deps.origin) return { ok: false }
        return { ok: true, filled: this.fillCustomFields(customEntries(fields)) }
      }
      case 'savePrompt': {
        const { token } = message as Incoming & { kind: 'savePrompt' }
        if (typeof token !== 'string' || token === '') return { ok: false }
        return this.showPrompt(token).then((ok) => ({ ok }))
      }
      case 'promptOpen':
        return { ok: this.deps.isTop && this.prompt?.isOpen === true }
      case 'passkeyPrompt': {
        const { token } = message as Incoming & { kind: 'passkeyPrompt' }
        if (typeof token !== 'string' || token === '') return { ok: false }
        return this.showPasskeyCard(token).then((ok) => ({ ok }))
      }
      case 'passkeyClose': {
        const { token } = message as Incoming & { kind: 'passkeyClose' }
        if (this.cardToken !== null && token === this.cardToken) this.prompt?.close(false)
        return { ok: true }
      }
      case 'frameVisible': {
        const { origin } = message as { origin?: unknown }
        return { ok: this.deps.isTop && typeof origin === 'string' && this.frameVisible(origin) }
      }
      default:
        return undefined
    }
  }

  /** Whether [frame]'s live document is cross-origin with this document (throws on cross-origin access). */
  private liveFrameOrigin(frame: HTMLIFrameElement): {
    threw: boolean
    cross: boolean
    origin: string | null
  } {
    const win = frame.contentWindow
    if (win === null) return { threw: false, cross: false, origin: null }
    try {
      const href = win.location.href
      if (href === '' || href === 'about:blank' || href === 'about:srcdoc')
        return { threw: false, cross: false, origin: null }
      const url = new URL(href)
      if (url.protocol !== 'https:' && url.protocol !== 'http:')
        return { threw: false, cross: false, origin: null }
      return { threw: false, cross: url.origin !== this.deps.origin, origin: url.origin }
    } catch {
      return { threw: true, cross: true, origin: null }
    }
  }

  /**
   * Whether the iframes of [origin] in this document are all in plain view, AND the page has no
   * hidden cross-origin or redirectable iframe that could host [origin] behind a visible decoy.
   */
  private frameVisible(origin: string): boolean {
    let targetOrigin: string
    try {
      const parsed = new URL(origin)
      if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.origin !== origin)
        return false
      targetOrigin = parsed.origin
    } catch {
      return false
    }
    const frames = iframesOf(this.doc)
    let hasCandidate = false
    for (const frame of frames) {
      const live = this.liveFrameOrigin(frame)
      const rawSrc = frame.getAttribute('src')
      let staticOrigin: string | null = null
      if (rawSrc !== null && rawSrc.trim() !== '') {
        try {
          const parsed = new URL(rawSrc, this.doc.baseURI)
          if (parsed.protocol === 'https:' || parsed.protocol === 'http:')
            staticOrigin = parsed.origin
        } catch {
          staticOrigin = null
        }
      }
      const sameOriginOnly =
        !live.cross &&
        staticOrigin !== null &&
        staticOrigin === this.deps.origin &&
        targetOrigin !== this.deps.origin
      if (!sameOriginOnly && !strictlyVisible(frame, this.geometry)) return false
      if (live.origin === targetOrigin || staticOrigin === targetOrigin || live.threw)
        hasCandidate = true
    }
    return hasCandidate
  }

  /** Where the field of the last menu is, when it is still on the page. */
  private reachBox(): Box | undefined {
    const element = this.reach === null ? undefined : this.registry.get(this.reach)?.elements[0]
    return element === undefined || !element.isConnected ? undefined : this.geometry.rect(element)
  }

  /** Decision 4's last steps: the field is the registered one, still there and in view; set it. */
  fill(fieldId: string, value: string, alt: string[] = []): boolean {
    if (value.length === 0 || value.length > longestValue) return false
    const entry = this.registry.get(fieldId) ?? (this.manual?.id === fieldId ? this.manual : null)
    if (entry === null) return false
    const done =
      entry.kind === 'card' || entry.kind === 'identity'
        ? fillFormEntry(entry, value, alt, this.geometry, this.reachBox())
        : fillEntry(entry, value, this.geometry, this.reachBox())
    if (!done) this.schedule()
    return done
  }

  /** A login's custom fields into the page fields they name (src/content/custom-fill.ts); how many were filled. */
  private fillCustomFields(entries: CustomEntry[]): number {
    if (entries.length === 0) return 0
    const taken = new Set<Element>()
    for (const entry of this.registry.values())
      for (const element of entry.elements) taken.add(element)
    if (this.manual !== null) for (const element of this.manual.elements) taken.add(element)
    return fillCustom(this.doc, entries, taken, this.geometry, this.reachBox())
  }

  private async showPrompt(token: string): Promise<boolean> {
    if (!this.deps.isTop || this.stopped) return false
    this.prompt?.close(false)
    let who: { tabId: number; frameId: number }
    try {
      who = await this.identity()
    } catch {
      return false
    }
    this.prompt = this.frameFor('save', who, '', undefined, () => null, token)
    return this.prompt !== null
  }

  /**
   * The passkey card (docs/plans/add-passkeys.md): a page of this tab asked for a passkey, and the person is asked in a frame the page
   * can't read, in the top frame as the save prompt is, whichever frame asked. It takes the prompt's place.
   */
  private async showPasskeyCard(token: string): Promise<boolean> {
    if (!this.deps.isTop || this.stopped) return false
    // A save prompt it takes the place of was not closed by the person: it is shown again on the next page
    if (this.prompt !== null) this.prompt.lost = true
    this.prompt?.close(false)
    let who: { tabId: number; frameId: number }
    try {
      who = await this.identity()
    } catch {
      return false
    }
    this.prompt = this.frameFor('passkey', who, '', undefined, () => null, token)
    this.cardToken = this.prompt === null ? null : token
    // Never takes the keyboard: a page can ask while the person types, and their next Space or Enter must not answer the card.
    // The person clicks into it, or tabs to it, to answer.
    return this.prompt !== null
  }

  /* ------------------------------------------------------------------------------------------ */
  /* Forms being sent                                                                            */
  /* ------------------------------------------------------------------------------------------ */

  /** A form was submitted, by the person or by the browser on their behalf (never by a page's own `dispatchEvent`): send what it holds. */
  submitted(event: Event): void {
    if (this.stopped || !event.isTrusted) return
    const form = event.target
    if (!(form instanceof HTMLFormElement)) return
    this.send(readSent(this.registry, form))
    this.armed = null
    this.cardCapture.submitted(event, this.registry)
    this.identityCapture.submitted(event, this.registry)
  }

  /** A press on a button: a send, if the page then navigates or the form goes. */
  pressedPage(event: MouseEvent): void {
    // A page can click its own buttons; only a person's press is a send. A script's click that answers the person's own key press
    // or click (a sign-in button the page clicks on Enter) is theirs too: the browser's user activation says so.
    if (this.stopped) return
    if (!event.isTrusted && this.doc.defaultView?.navigator.userActivation?.isActive !== true)
      return
    const target = event.composedPath()[0]
    if (!(target instanceof Element)) return
    const button = sendsForm(target)
    if (button === null) return
    this.cardCapture.pressed(event, this.registry, this.doc)
    this.identityCapture.pressed(event, this.registry, this.doc)
    const form = formOf(button)
    const scope: ParentNode | null = form ?? this.doc
    const sent = readSent(this.registry, scope)
    if (sent === null) return
    const elements = [...this.registry.values()]
      .filter((entry) => entry.kind !== 'code')
      .map((entry) => entry.elements[0])
      .filter((input) => form === null || within(form, input))
    this.armed = { sent, at: Date.now(), form, elements }
  }

  /** The page is leaving, or navigated: an armed press was a send. */
  navigated(): void {
    this.flushArmed()
    this.cardCapture.navigated()
    this.identityCapture.navigated()
  }

  /** After a rescan: an armed press whose form is gone or hidden was a send. */
  private flushIfGone(): void {
    const armed = this.armed
    if (armed === null) return
    if (Date.now() - armed.at > armedForMs) {
      this.armed = null
      return
    }
    const gone =
      (armed.form !== null && !armed.form.isConnected) ||
      armed.elements.every((input) => !input.isConnected || !isVisible(input, this.geometry))
    if (gone && armed.elements.length > 0) this.flushArmed()
  }

  private flushArmed(): void {
    const armed = this.armed
    this.armed = null
    if (armed === null || Date.now() - armed.at > armedForMs) return
    this.send(armed.sent)
  }

  private send(sent: Sent | null): void {
    if (sent === null) return
    const now = Date.now()
    if (
      this.lastSent !== null &&
      now - this.lastSent.at < sameSendMs &&
      sameSent(this.lastSent.sent, sent)
    )
      return
    this.lastSent = { sent, at: now }
    this.deps.call('sent', sent).catch(() => undefined)
  }

  /** The extension went away (reloaded or removed): leave the page as it was. */
  stop(): void {
    this.stopped = true
    clearTimeout(this.scanTimer)
    this.frame?.close(false)
    this.prompt?.close(false)
    for (const badge of this.badges.values()) badge.host.remove()
    this.badges.clear()
  }
}

/** The other values a fill offers a select to choose from: a few short texts, nothing else a message could carry. */
function alternatives(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((item): item is string => typeof item === 'string' && item.length <= longestAlternative)
    .slice(0, mostAlternatives)
}

/** The custom fields a message carries: a few names and values of text, nothing else a message could hold. */
function customEntries(raw: unknown): CustomEntry[] {
  if (!Array.isArray(raw)) return []
  const out: CustomEntry[] = []
  for (const item of raw.slice(0, 50)) {
    const { name, value } = (item ?? {}) as { name?: unknown; value?: unknown }
    if (
      typeof name === 'string' &&
      typeof value === 'string' &&
      name.length <= 200 &&
      value.length > 0 &&
      value.length <= longestValue
    )
      out.push({ name, value })
  }
  return out
}

/** Every iframe of [root], inside open shadow roots too. */
function iframesOf(root: Document | ShadowRoot): HTMLIFrameElement[] {
  const out: HTMLIFrameElement[] = Array.from(root.querySelectorAll('iframe'))
  for (const element of Array.from(root.querySelectorAll('*')))
    if (element.shadowRoot) out.push(...iframesOf(element.shadowRoot))
  return out
}
