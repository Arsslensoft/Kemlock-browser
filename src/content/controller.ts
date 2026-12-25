// The content script's whole job in one frame (design decisions 3, 4, 7, 9, 10): find fields and say
// so, place the button in each, open the menu frame, fill the one field the background names, and
// watch forms being sent. It holds no item. Everything it needs from the page and the browser comes
// in through `Deps`, so the tests run it over a jsdom page with a stand-in background.

import type { ContentApi, FormPart } from '../shared/api'
import { shadowRootOf } from '../shared/capabilities'
import type { FieldKind } from '../shared/messages'
import { Badge } from './badge'
import { readSent, sameSent, sendsForm, formOf, within, type Sent } from './capture'
import {
  controlsIn,
  fieldNames,
  isVisible,
  mayChangeFields,
  pageGeometry,
  type FieldElement,
  type Geometry,
} from './dom'
import { fillCustom, type CustomEntry } from './custom-fill'
import { fillEntry, longestValue } from './fill'
import { CardCapture, IdentityCapture } from './form-capture'
import { fillFormEntry, longestAlternative, mostAlternatives } from './form-fill'
import { MenuFrame, type FrameMode } from './frame'
import { findImage, imageDataUrl } from './image'
import { containerOf, coveredFrame, pageModal, pressableAt } from './gate'
import { boundsOf, placeBadge, type Box } from './place'
import { siteRulesOf } from './rules'
import { strictlyVisible } from './strict'
import { scanFrame, signatureOfReports, type Registered, type Registry } from './scan'
import { withForms } from './scan-forms'

/** What the background sends a frame of its tab (ToContent in src/shared/messages.ts). */
export type Incoming =
  | { kind: 'fill'; fieldId: string; value: string; origin?: string; alt?: unknown }
  | { kind: 'openMenu'; fieldId: string; via?: 'key' | 'auto' }
  | { kind: 'closeMenus' }
  | { kind: 'unlocked' }
  | { kind: 'contextTarget' }
  | { kind: 'savePrompt'; token: string }
  | { kind: 'promptOpen' }
  | { kind: 'passkeyPrompt'; token: string }
  | { kind: 'passkeyClose'; token: string }
  | { kind: 'challengeFrames'; origin: string; token: string }
  | { kind: 'frameIndex'; token: string }
  | { kind: 'frameVisible'; origin: string; token: string; at: number }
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
/** How often one prompt or card is opened again because the page's dialog came or went. */
const mostMoves = 3
const scanDelayMs = 150
/** A scan longer than this is one of a page too large to read after every change: the next waits ten times as long as it took. */
const slowScanMs = 50
const slowestScanMs = 10_000
/** As long as a slow page waits while a send has to be seen: well inside the time it stays armed. */
const armedScanMs = 2_000
const sameSendMs = 3_000
/** After a fill, or after the menu hands the focus back to its field, the focus and input events that follow are ours: they open nothing. */
const quietMs = 500
/** How long a frame waits for the top frame's challenge, and how many it keeps. */
const challengeWaitMs = 500
const mostChallenges = 8
/** How long after a field or the window loses the focus to look where it went: into the menu's frame, or away. */
const blurCheckMs = 100
/** A trusted press or key makes a focus in the next second the person's. */
const activeMs = 1_000
/** The most lists that open by themselves in this document between two presses or keys of the person's. */
const mostAutoOpens = 3
/** A field that has the focus as the document loads may open its list without a press only in this long after the script started. */
const loadWindowMs = 3_000
/** A form a page draws after a press (a fetch, a "Next" step) may take the focus this long after it: once for each press. */
const lateMs = 3_000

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
  private moves = { token: '', times: 0 }
  private buttons = false
  /** Whether the list opens by itself when a field is selected (the background's answer to a report). */
  private listOnFocus = false
  /** The fields the person dismissed with Escape: focus alone doesn't open their list again until the page reloads. */
  private dismissed = new WeakSet<Element>()
  /** The field the person last selected, once seen as one of ours: a rescan doesn't open its list a second time. */
  private handled: Element | null = null
  /** The field the person's last press found focused, which tells a click that comes back to a field from the one that first selected it. */
  private pressedOn: Element | null = null
  /** The field whose list is meant to open, from the moment it is asked for until the frame is there. */
  private wanted: string | null = null
  /** How many lists were asked for, and which of them is the person's own (a press, a key) and still waits for its token. */
  private openings = 0
  private pressing = 0
  /** The field of the menu on show. */
  private frameField: string | null = null
  /** Until when the focus and input events of what we just did open nothing. */
  private quietUntil = 0
  private filledAt = 0
  /** Which of the top frame's iframes this frame was said to be, by the challenge's token, and who waits for one. */
  private readonly challenges = new Map<string, number>()
  private readonly challengeWaits = new Map<string, () => void>()
  /** In the top frame: the iframes the last challenge went to, in the order it numbered them. */
  private challenged: { token: string; frames: HTMLIFrameElement[] } | null = null
  /** When the person last pressed or typed in this document: the page can't make a focus the person's. */
  private interactedAt = 0
  /** How many lists opened by themselves in this document since the person last pressed or typed, so a page's focus loop stops at a few. */
  private autoOpens = 0
  /** When this document's script started: the focus a field has as the page loads counts only soon after. */
  private readonly startedAt = Date.now()
  /**
   * A field that got the focus before a scan knew it (a form drawn after a fetch, a password step added by the page, a field in a
   * shadow root): the focus event had nothing to open, so the scan that finds the field decides. [after] is the person's last press or
   * key then, which is how near a press the focus was.
   */
  private late: { element: Element; at: number; after: number } | null = null
  /** The one late focus a press of the person's gives, until their next one. */
  private lateUsed = false
  /**
   * The person dismissed a list in this document: no late focus opens one until they press in a field themselves. A page can draw
   * a new element after any press, which a dismissal of one element doesn't reach.
   */
  private lateOff = false
  /** When a scan first registered each field: a field that was there before a press is not one the press made the page draw. */
  private readonly firstSeen = new WeakMap<Element, number>()
  /** The document's one list that opens with no press or key of the person's, for a field that had the focus as the page loaded. */
  private loadUsed = false
  private scanTimer: ReturnType<typeof setTimeout> | undefined
  private scanDue = 0
  /** How long the last scan took to read the page. */
  private readMs = 0
  private bare = false
  /** Whether the Escape that is held down dismissed the list. */
  private escaping = false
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
  /** The address the page is at, without its query: a site that keeps `?email=` up to date in it has not moved. */
  private at = ''

  constructor(deps: Deps) {
    this.deps = deps
    this.doc = deps.doc
    this.at = this.placeOf()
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
    const started = performance.now()
    const controls = controlsIn(this.doc)
    const scan = withForms(
      scanFrame(this.doc, this.nameOf, this.geometry, controls),
      this.doc,
      this.nameOf,
      this.geometry,
      controls,
    )
    this.bare = controls.fields.length === 0 && !controls.shadowed
    this.readMs = performance.now() - started
    this.registry = scan.registry
    this.newPasswords = scan.newPasswords
    const seenAt = Date.now()
    for (const entry of this.registry.values()) {
      for (const element of entry.elements) {
        if (!this.firstSeen.has(element)) this.firstSeen.set(element, seenAt)
      }
    }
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
        this.listOnFocus = answer.listOnFocus === true
      } catch {
        this.buttons = false
        this.listOnFocus = false
      }
    } else if (this.lastReports === null) this.lastReports = ''
    this.syncBadges()
    this.offerActive()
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
    const slowest = this.waiting ? armedScanMs : slowestScanMs
    this.scanIn(this.readMs > slowScanMs ? Math.min(this.readMs * 10, slowest) : scanDelayMs)
  }

  /** A scan without the wait of a slow page, for a field the person went to. */
  private scheduleSoon(): void {
    // Only a longer wait is cut short, so that focus moving over and over never puts the scan off
    if (this.stopped || (this.scanTimer !== undefined && this.scanDue - Date.now() <= scanDelayMs))
      return
    clearTimeout(this.scanTimer)
    this.scanIn(scanDelayMs)
  }

  private scanIn(wait: number): void {
    this.scanDue = Date.now() + wait
    this.scanTimer = setTimeout(() => {
      this.scanTimer = undefined
      void this.scan()
    }, wait)
  }

  /** Whether a send waits for a scan to see its form go. */
  get waiting(): boolean {
    return this.armed !== null || this.cardCapture.waiting || this.identityCapture.waiting
  }

  /** Whether the last scan found no field, and no shadow root one could appear in unseen. */
  get quiet(): boolean {
    return this.bare
  }

  /** Whether what the page changed can change its fields. */
  concerns(records: readonly MutationRecord[]): boolean {
    return mayChangeFields(
      records,
      [...this.registry.values()].flatMap((entry) => entry.elements),
    )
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
        badge.remove()
        this.badges.delete(id)
      }
    }
    if (!this.buttons) return
    for (const [id, entry] of this.registry) {
      if (this.badges.has(id) || !this.wantsBadge(entry)) continue
      const badge = new Badge(this.doc, this.deps.label, (event) => this.pressed(id, event))
      this.badges.set(id, badge)
      this.ownHosts.add(badge.host)
      this.attach(badge, entry)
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

  private attach(badge: Badge, entry: Registered | undefined): void {
    badge.attach(this.containerFor(entry), this.doc.body ?? this.doc.documentElement)
  }

  /** The dialog or popover a field's button and menu belong in. */
  private containerFor(entry: Registered | { elements: readonly Element[] } | undefined | null) {
    const field = entry?.elements[0]
    return field === undefined ? null : containerOf(field)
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
      if (!badge.attachedTo(this.containerFor(entry))) this.attach(badge, entry)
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

  /** Whether a mutation record is about Klavidor's own elements, which must not trigger a rescan. */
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
    const plain = pressableAt(
      badge.host,
      event.clientX,
      event.clientY,
      this.raw,
      small,
      this.ownHosts,
    )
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
    // The person's own is on its way: one that opens by itself doesn't take its place
    if (via === 'auto' && this.pressing !== 0) return false
    this.reach = id
    if (via !== 'auto') this.wanted = null
    this.closeMenu(false)
    const turn = ++this.openings
    this.pressing = via === 'auto' ? 0 : turn
    let who: { tabId: number; frameId: number }
    let token: string
    try {
      who = await this.identity()
      token = await this.menuToken(id, via)
      if (token === '') return false
    } catch {
      return false
    } finally {
      if (this.pressing === turn) this.pressing = 0
    }
    // The background knows the last token it gave out only: of two asked for at once the last is shown, or its list would be refused.
    // A list that opens by itself is for the field the person is in: if they went on while the token was asked for, it is not wanted
    if (
      turn !== this.openings ||
      this.frame !== null ||
      this.stopped ||
      (via === 'auto' && this.wanted !== id)
    ) {
      void this.deps.call('closeMenu', { token }).catch(() => undefined)
      return false
    }
    this.wanted = null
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
      {
        into: () =>
          this.containerFor(this.registry.get(id) ?? (this.manual?.id === id ? this.manual : null)),
      },
    )
    if (frame === null) {
      void this.deps.call('closeMenu', { token }).catch(() => undefined)
      return false
    }
    this.frame = frame
    this.frameField = id
    if (via !== 'auto') frame.focus()
    return true
  }

  /**
   * The background's token for a menu on the field [id]. When it doesn't know the field (it forgot the frame's report, as when a
   * single-page site changes its address), the frame reports again and asks once more.
   */
  private async menuToken(id: string, via: 'click' | 'key' | 'auto'): Promise<string> {
    try {
      return (await this.deps.call('openMenu', { fieldId: id, via }))?.token ?? ''
    } catch {
      // The background asked for nothing: it is the same document, whose fill on page load is done
      await this.reportAgain(true)
      if (this.stopped || !this.registry.has(id)) return ''
      return (await this.deps.call('openMenu', { fieldId: id, via }))?.token ?? ''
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
    place: { into?: () => Element | null; onMoved?: () => void } = {},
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
          ...place,
          onClose: (refocus, picked) => {
            if (this.frame === frame) {
              this.frame = null
              this.frameField = null
            }
            if (this.prompt === frame) {
              this.prompt = null
              this.cardToken = null
            }
            // A save prompt the page took away was not closed by the person: it is shown again on the next page
            if ((mode === 'menu' || (mode === 'save' && !frame.lost)) && token !== undefined) {
              void this.deps.call('closeMenu', { token }).catch(() => undefined)
            }
            if (refocus) {
              // The person closed the list (Escape, "Don't fill") or picked from it: the field takes the focus back, and that is not
              // a new selection. A close by a pick is no dismissal
              if (mode === 'menu' && !picked && Date.now() - this.filledAt > quietMs) {
                this.dismiss(fieldId)
                this.lateOff = true
              }
              this.quietUntil = Date.now() + quietMs
              this.refocus(fieldId)
            }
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

  /** Whether an event's path runs through one of Klavidor's own elements. */
  isOwn(path: EventTarget[]): boolean {
    return path.some((node) => this.ownHosts.has(node as Element))
  }

  /** The down arrow in a recognised field, with buttons or the list on focus on, opens its menu with the focus (spec). */
  arrowDown(event: KeyboardEvent): void {
    if (!event.isTrusted) return
    if (!(this.buttons || this.listOnFocus) || event.defaultPrevented) return
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const target = event.composedPath()[0]
    // A select and a text area use the arrow for what they are: choosing an option, moving between lines
    if (!(target instanceof HTMLInputElement)) return
    for (const entry of this.registry.values()) {
      if (entry.elements[0] !== target) continue
      event.preventDefault()
      this.undismiss(entry)
      // Its list is already there, drawn without the focus: the person moves into that one
      if (this.frame !== null && this.frameField === entry.id) this.frame.takeFocus()
      else void this.openMenu(entry.id, 'key')
      return
    }
  }

  /* ------------------------------------------------------------------------------------------ */
  /* The list on focus (docs/plans/add-focus-menu-and-save.md, A)                                */
  /* ------------------------------------------------------------------------------------------ */

  /** The element with the focus, looking into open shadow roots. */
  private activeField(): Element | null {
    let active = this.doc.activeElement
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement
    return active
  }

  /** The sign-in or code field [element] is one of, or null: a card's or an identity's fields, many to a form, don't open a list by themselves. */
  private listable(element: EventTarget | null | undefined): Registered | null {
    if (!(element instanceof Element)) return null
    for (const entry of this.registry.values()) {
      if (entry.kind === 'card' || entry.kind === 'identity') continue
      if ((entry.elements as Element[]).includes(element)) return entry
    }
    return null
  }

  /** Chrome keeps the value of a field it autofilled out of the page's reach until the person acts: such a field is not empty. */
  private empty(entry: Registered): boolean {
    return entry.elements.every((element) => element.value === '' && !autofilled(element))
  }

  private dismiss(fieldId: string): void {
    const entry = this.registry.get(fieldId)
    for (const element of entry?.elements ?? []) this.dismissed.add(element)
  }

  private undismiss(entry: Registered): void {
    for (const element of entry.elements) this.dismissed.delete(element)
  }

  /**
   * Whether a focus now is the person's doing: a trusted press or key of theirs in this document within the last second. The
   * browser's `userActivation` is not asked: it stays true for seconds after any press, a press in Klavidor's own frame included.
   */
  private activated(): boolean {
    return Date.now() - this.interactedAt < activeMs
  }

  /** A trusted press or key: the person is using the page, and what a loop of focus events did before no longer counts. */
  private touched(): void {
    this.interactedAt = Date.now()
    this.autoOpens = 0
    this.lateUsed = false
  }

  /** A key the person pressed (the page can't make one trusted). */
  keyed(event: Event): void {
    if (!event.isTrusted) return
    this.touched()
    if ((event as KeyboardEvent).key === 'Enter') this.enterPressed(event)
  }

  /**
   * The Escape that dismisses the list is Klavidor's alone, its repeats and its release included: a page closes its own sign-in
   * dialog on it, and what was typed there goes with it.
   */
  escaped(event: KeyboardEvent): void {
    if (!event.isTrusted || event.key !== 'Escape') return
    if (event.type === 'keydown') {
      const dismisses = this.menuOpen
      if (!dismisses && !(this.escaping && event.repeat)) {
        this.escaping = false
        return
      }
      this.escaping = true
      this.touched()
      if (dismisses) this.closeMenu(true)
    } else {
      if (!this.escaping) return
      this.escaping = false
    }
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  /**
   * Enter in a sign-in field sends the form as a press on its button does, and a page may answer it with a script's own click on
   * the button (which is not a person's press): the person's key, in the field, is what arms the send then.
   */
  private enterPressed(event: Event): void {
    if (this.stopped) return
    // An Enter that picks a candidate of an input method editor sends nothing: the composition ends, the form stays
    const { isComposing, keyCode } = event as KeyboardEvent
    if (isComposing || keyCode === 229) return
    const target = event.composedPath()[0]
    if (!(target instanceof HTMLInputElement)) return
    if (this.listable(target) === null) return
    const form = target.form
    const sent = readSent(this.registry, form ?? this.doc)
    if (sent === null) return
    const elements = [...this.registry.values()]
      .filter((entry) => entry.kind !== 'code')
      .map((entry) => entry.elements[0])
      .filter((input) => form === null || within(form, input))
    this.armed = { sent, at: Date.now(), form, elements }
  }

  /**
   * Opens the list of [entry] by itself, when the person's selecting [element] is a reason to: a field that is empty, that can be
   * typed in, that they didn't dismiss, in a window that has the focus. The selecting has to be theirs (a trusted press or key just
   * before), as a page's own `focus()` makes a focus event as trusted as theirs. There are two exceptions: a field that has the
   * focus as the page loads, once for the document in its first seconds, and a field the page drew and focused after a press of
   * the person's (a form that waits for a fetch, a "Next" step), once for each press and within a few seconds of it. Both are
   * still counted against the cap. A click on the field only undoes a dismissal ([asked]).
   */
  private offer(
    element: Element,
    entry: Registered,
    how: 'focus' | 'load' | 'late' | 'asked' = 'focus',
  ): boolean {
    if (!this.listOnFocus || this.stopped || this.doc.visibilityState === 'hidden') return false
    // The window lost the focus (another window, the address bar, a toolbar popup): its field keeps being the active element
    if (!this.doc.hasFocus()) return false
    if (!(element instanceof HTMLInputElement) || element.readOnly || element.disabled) return false
    if (!this.empty(entry)) return false
    if (how !== 'asked') {
      if (Date.now() < this.quietUntil || this.dismissed.has(element)) return false
      if (how === 'load') {
        // No press or key is behind this one: once for the document, soon after it loaded
        if (this.loadUsed || Date.now() - this.startedAt > loadWindowMs) return false
        this.loadUsed = true
      } else if (how === 'late') {
        // The press was before the focus, as near as the page took to draw the field; the check was made when the focus came
        if (this.lateOff) return false
      } else if (!this.activated()) return false
      if (this.autoOpens >= mostAutoOpens) return false
      this.autoOpens++
    }
    if (this.frame !== null && this.frameField === entry.id) return false
    this.wanted = entry.id
    void this.openMenu(entry.id, 'auto')
    return true
  }

  /** A field was selected (`focusin`, a trusted one: the page can't select a field for the person). */
  focused(event: Event): void {
    if (!event.isTrusted) return
    const target = event.composedPath()[0]
    if (!(target instanceof Element)) return
    const entry = this.listable(target)
    if (entry === null) {
      // Not known yet: the rescan that finds it decides (offerActive)
      this.late = { element: target, at: Date.now(), after: this.interactedAt }
      if (target.matches('input, select, textarea')) this.scheduleSoon()
      return
    }
    this.handled = target
    // A page that draws a step after a press, animates it, and focuses its field 200 to 500 ms later: a scan knows the field by then,
    // so the press is older than a second. The first such focus for a press counts as a late one, when the scan first saw the field
    // after the press
    if (!this.activated() && this.drawnAfterPress(target)) {
      // The press's one late offer is used only when a list opened: a refusal (quiet, dismissed, the cap) leaves it
      if (this.offer(target, entry, 'late')) this.lateUsed = true
      return
    }
    this.offer(target, entry)
  }

  /** Whether [element] was first registered after the person's last press or key, which was less than [lateMs] ago, and that press has had no late focus yet. */
  private drawnAfterPress(element: Element): boolean {
    if (this.lateUsed || this.lateOff || this.interactedAt === 0) return false
    if (Date.now() - this.interactedAt >= lateMs) return false
    const first = this.firstSeen.get(element)
    return first !== undefined && first > this.interactedAt
  }

  /** The field already has the focus when a scan first knows it as one (a page that focuses its own field as it loads). */
  private offerActive(): void {
    if (!this.listOnFocus) return
    const active = this.activeField()
    if (active === null || active === this.handled) return
    const entry = this.listable(active)
    if (entry === null) return
    this.handled = active
    const late = this.late
    this.late = null
    // A focus the page made soon after a press of the person's, in a field it drew meanwhile, is the first of its kind for that press
    if (
      late !== null &&
      late.element === active &&
      late.at - late.after < lateMs &&
      Date.now() - late.at < lateMs &&
      !this.lateUsed &&
      !this.lateOff
    ) {
      if (this.offer(active, entry, 'late')) this.lateUsed = true
      return
    }
    this.offer(active, entry, 'load')
  }

  /** A field lost the focus: its list goes, unless the focus went into the menu itself. */
  blurred(event: Event): void {
    const target = event.composedPath()[0]
    // With the window out of focus its field is still the active one: it stays handled, so a rescan doesn't open its list
    if (target === this.handled && this.doc.hasFocus()) this.handled = null
    const entry = this.listable(target)
    if (entry === null) return
    if (this.wanted === entry.id) this.wanted = null
    const frame = this.frame
    if (frame === null || this.frameField !== entry.id) return
    // The focus is in neither place for a moment: when it goes into the menu's frame, the document's active element is
    // the frame's host once the move is done, so look again then
    setTimeout(() => this.closeUnlessInMenu(frame), blurCheckMs)
  }

  /** The window lost the focus: the list goes, unless what took it is the menu's own frame (which a click or the arrow focuses). */
  windowBlurred(): void {
    const frame = this.frame
    if (frame === null) return
    setTimeout(() => this.closeUnlessInMenu(frame), blurCheckMs)
  }

  private closeUnlessInMenu(frame: MenuFrame): void {
    if (this.frame !== frame) return
    // Through shadow roots: a menu in a dialog of a web component is inside that component's root
    let active = this.doc.activeElement
    while (active !== null && !this.ownHosts.has(active))
      active = shadowRootOf(active)?.activeElement ?? null
    if (active !== null) return
    // Another box of the same split code is the same field: its list stays
    // (but not when the window itself lost the focus, which leaves the same box the active one)
    const now = this.listable(this.activeField())
    if (this.doc.hasFocus() && now !== null && now.id === this.frameField) return
    this.closeMenu(false)
  }

  /** The tab was hidden. */
  visibilityChanged(): void {
    if (this.doc.visibilityState === 'hidden') this.closeMenu(false)
    // What changed while the tab was hidden was not read
    else this.schedule()
  }

  /** What the person types in a field takes its list away; emptying it brings the list back. */
  typed(event: Event): void {
    if (!event.isTrusted) return
    const target = event.composedPath()[0]
    const entry = this.listable(target)
    if (entry === null || !(target instanceof Element)) return
    if (!this.empty(entry)) {
      if (this.wanted === entry.id) this.wanted = null
      if (this.frame !== null && this.frameField === entry.id) this.closeMenu(false)
      return
    }
    if (this.activeField() === target) this.offer(target, entry)
  }

  /** A press: it closes the menu unless it is on the menu or on the field the menu is for, and notes which field had the focus. */
  pointerDown(event: Event): void {
    if (event.isTrusted) this.touched()
    this.pressedOn = this.activeField()
    // A press of the person's in a field is theirs to start from again: late lists may open after a dismissal
    if (event.isTrusted && this.listable(event.composedPath()[0]) !== null) this.lateOff = false
    if (this.frame === null) return
    const path = event.composedPath()
    if (this.isOwn(path)) return
    const entry = this.listable(path[0])
    if (entry !== null && entry.id === this.frameField) return
    this.closeMenu(false)
  }

  /** A click on a field that had the focus, and has no list on show, brings its list back (the way back after Escape). */
  clicked(event: Event): void {
    if (!event.isTrusted || !this.listOnFocus || this.frame !== null) return
    const target = event.composedPath()[0]
    const entry = this.listable(target)
    if (entry === null || !(target instanceof Element)) return
    if (this.pressedOn !== target || this.activeField() !== target) return
    this.undismiss(entry)
    this.offer(target, entry, 'asked')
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
        const { fieldId, via } = message as Incoming & { kind: 'openMenu' }
        if (typeof fieldId !== 'string') return { ok: false }
        // The right-click menu and a shortcut are the person's and take the keyboard; the code after their password
        // arrives by itself, as the list on focus does, and leaves it where it is
        const how = via === 'key' ? 'key' : 'auto'
        if (how === 'auto') this.wanted = fieldId
        return this.openMenu(fieldId, how).then((ok) => ({ ok }))
      }
      case 'ping':
        return { ok: true }
      case 'report':
        return this.reportAgain(true).then(() => ({ ok: true }))
      case 'closeMenus':
        this.frame?.close(false)
        this.prompt?.close(false)
        return { ok: true }
      case 'unlocked':
        // What the person closed or turned away while the vault was locked (the list that asked them to unlock) is not a dismissal
        this.dismissed = new WeakSet()
        this.autoOpens = 0
        return { ok: true }
      case 'contextTarget':
        return this.contextTarget()
      case 'focusTarget':
        return this.contextTarget(true)
      case 'hideButtons':
        // The person hid the button on this site: it goes at once, and the next scan finds the answer is still no
        this.buttons = false
        this.listOnFocus = false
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
      case 'challengeFrames': {
        const { origin, token } = message as { origin?: unknown; token?: unknown }
        if (!this.deps.isTop || typeof origin !== 'string' || typeof token !== 'string')
          return { ok: false }
        return { ok: this.challengeFrames(origin, token) }
      }
      case 'frameIndex': {
        const { token } = message as { token?: unknown }
        if (this.deps.isTop || typeof token !== 'string') return { at: null }
        return this.frameIndex(token).then((at) => ({ at }))
      }
      case 'frameVisible': {
        const { token, at } = message as { token?: unknown; at?: unknown }
        return {
          ok:
            this.deps.isTop &&
            typeof token === 'string' &&
            typeof at === 'number' &&
            this.frameVisible(token, at),
        }
      }
      default:
        return undefined
    }
  }

  /**
   * Says [token] to every iframe of this document, so the one to be filled can tell which it is. Only a document of [origin]
   * gets it, so neither the page nor a frame of another site can answer in its place.
   */
  private challengeFrames(origin: string, token: string): boolean {
    try {
      const parsed = new URL(origin)
      if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.origin !== origin)
        return false
    } catch {
      return false
    }
    const frames = iframesOf(this.doc)
    this.challenged = { token, frames }
    frames.forEach((frame, at) =>
      frame.contentWindow?.postMessage({ kemlockFrame: token, at }, origin),
    )
    return frames.length > 0
  }

  /** A message of the page's window: the top frame's challenge, which says which of its iframes this frame is. */
  heardMessage(event: MessageEvent): void {
    if (this.deps.isTop || !event.isTrusted) return
    const data = event.data as { kemlockFrame?: unknown; at?: unknown } | null
    if (typeof data?.kemlockFrame !== 'string' || typeof data.at !== 'number') return
    // The first one counts: the page reads the token from the same message, and could say another after it
    if (this.challenges.has(data.kemlockFrame)) return
    if (this.challenges.size >= mostChallenges)
      this.challenges.delete(this.challenges.keys().next().value!)
    this.challenges.set(data.kemlockFrame, data.at)
    this.challengeWaits.get(data.kemlockFrame)?.()
  }

  /** Where the top frame's challenge of [token] said this frame is, waiting a moment for it; null when none came. */
  private async frameIndex(token: string): Promise<number | null> {
    if (!this.challenges.has(token)) {
      await new Promise<void>((done) => {
        const timer = setTimeout(done, challengeWaitMs)
        this.challengeWaits.set(token, () => {
          clearTimeout(timer)
          done()
        })
      })
      this.challengeWaits.delete(token)
    }
    const at = this.challenges.get(token) ?? null
    this.challenges.delete(token)
    return at
  }

  /** Whether the iframe the challenge of [token] went to as number [at] is in plain view, with nothing of the page's over it. */
  private frameVisible(token: string, at: number): boolean {
    const challenged = this.challenged
    if (challenged === null || challenged.token !== token) return false
    this.challenged = null
    const frame = challenged.frames[at]
    return (
      frame !== undefined &&
      frame.isConnected &&
      strictlyVisible(frame, this.geometry) &&
      !coveredFrame(frame, this.geometry, this.ownHosts)
    )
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
    // The fill focuses, types and sends events in the field: none of it is the person selecting it
    this.filledAt = Date.now()
    this.quietUntil = this.filledAt + quietMs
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

  /**
   * Opens the prompt or card of [token] again, inside the dialog now open or back in the page. A few times only: a page that opens
   * and closes a dialog without end doesn't get the frame loaded without end.
   */
  private moved(token: string, again: () => Promise<boolean>): void {
    if (this.moves.token !== token) this.moves = { token, times: 0 }
    if (this.moves.times >= mostMoves) return
    this.moves.times += 1
    void again()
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
    this.prompt = this.frameFor('save', who, '', undefined, () => null, token, false, {
      into: () => pageModal(this.doc),
      onMoved: () => this.moved(token, () => this.showPrompt(token)),
    })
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
    this.prompt = this.frameFor('passkey', who, '', undefined, () => null, token, false, {
      into: () => pageModal(this.doc),
      onMoved: () => this.moved(token, () => this.showPasskeyCard(token)),
    })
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
    // is not: the browser's user activation lasts seconds and a press in Klavidor's own frame gives it, so it proves nothing.
    if (this.stopped || !event.isTrusted) return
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

  /** The page's address without its query. */
  private placeOf(to?: string): string {
    try {
      const url = new URL(to ?? this.doc.location?.href ?? '', this.doc.baseURI)
      return `${url.origin}${url.pathname}${url.hash}`
    } catch {
      return ''
    }
  }

  /** The page is leaving, or navigated: an armed press was a send. */
  navigated(to?: string): void {
    // A single-page site's next screen is another page: its list goes, and the field in it is a new selection. The same
    // address with another query (a sign-in that keeps `?email=` up to date) is the same screen
    const next = this.placeOf(to)
    if (next !== this.at) {
      this.at = next
      this.closeMenu(false)
      this.handled = null
    }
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
    for (const badge of this.badges.values()) badge.remove()
    this.badges.clear()
  }
}

/** Whether the browser filled [element] itself: it keeps the value from the page until the person acts. */
function autofilled(element: Element): boolean {
  for (const selector of [':autofill', ':-webkit-autofill']) {
    try {
      if (element.matches(selector)) return true
    } catch {
      // A browser that doesn't know the selector
    }
  }
  return false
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
  for (const element of Array.from(root.querySelectorAll('*'))) {
    const shadow = shadowRootOf(element)
    if (shadow !== null) out.push(...iframesOf(shadow))
  }
  return out
}
