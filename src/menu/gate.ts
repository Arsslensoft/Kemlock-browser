// The menu's own click gate (design decision 9; spec "A click counts only on a menu in plain view").
// The frame takes a click or a key only after it has been fully visible and uncovered for half a
// second, as two witnesses say: the browser's IntersectionObserver v2 (where it has one: Chrome and
// Edge) and the content script, which reads the page's styles around the frame. Any change in
// either, or the frame moving, starts the half second again. Otherwise the input is ignored, and
// the menu says why.

/** What the content script says of the frame, many times a second (src/content/frame.ts). */
export interface PageState {
  plain: boolean
  why?: 'detached' | 'hidden' | 'faded' | 'tiny' | 'clipped' | 'covered'
  /** Changes when the frame moves or is resized. */
  signature: string
  /** The frame is only changing size because the person came into it: the time in plain view goes on. */
  arrived?: boolean
}

/** Why input was ignored. `wait` is the half second; the others are what hid the menu. */
export type Ignored = 'wait' | 'hidden' | 'faded' | 'covered' | 'silent'

export type Verdict = { ok: true } | { ok: false; why: Ignored }

export interface GateOptions {
  /** How long the menu must have been in plain view, in milliseconds. */
  delay?: number
  /** How old the content script's last word may be before it counts as silence. */
  stale?: number
  /** Whether IntersectionObserver v2 is there to be asked. */
  tracked: boolean
}

export const defaultDelay = 500
export const defaultStale = 700
/** A click on a menu that opened by itself waits this long in plain view, and for the pointer to have moved in it. */
export const autoClickDelay = 1000

export class Gate {
  private readonly delay: number
  private readonly stale: number
  private readonly tracked: boolean
  private seen = false
  private page: PageState | null = null
  private pageAt = 0
  // Until the observer has said so, a tracked menu is not known to be visible
  private visible: boolean | null
  private since: number | null = null
  // A menu the page's field opened by itself is no choice of the person's: a click counts only after the pointer was moved over it
  private needMove = false
  private movedAt: number | null = null

  constructor(options: GateOptions) {
    this.delay = options.delay ?? defaultDelay
    this.stale = options.stale ?? defaultStale
    this.tracked = options.tracked
    this.visible = options.tracked ? false : null
  }

  /** The menu opened by itself: its clicks (not its keys) count only after [moved], and after a longer time in plain view. */
  expectMove(): void {
    this.needMove = true
  }

  /**
   * The person moved into the menu with the down arrow in its field (a trusted key the content script saw): from here it is a menu
   * they asked for, whose clicks wait the usual time and no move.
   */
  cameIn(): void {
    this.needMove = false
  }

  /** The pointer really moved over the menu (not a stationary pointer the browser re-reports when a menu appears under it). */
  moved(at: number): void {
    this.movedAt ??= at
  }

  /**
   * A press of a finger or a pen in the menu. Neither sends a move before it, so for these the press is the move, but only when
   * the menu has been in plain view for the second a click waits already: the press can't be the first thing the person sees.
   */
  tapped(at: number): void {
    if (this.since !== null && at - this.since >= autoClickDelay) this.moved(at)
  }

  /** IntersectionObserver v2's word: fully visible, or not. */
  intersection(visible: boolean, at: number): void {
    if (!this.tracked) return
    this.visible = visible
    this.update(at, false)
  }

  /** The content script's word on the frame. */
  pageSays(state: PageState, at: number): void {
    const moved =
      this.page !== null && this.page.signature !== state.signature && state.arrived !== true
    this.page = state
    this.pageAt = at
    this.seen = true
    this.update(at, moved)
  }

  private ok(): boolean {
    return this.page !== null && this.page.plain && this.visible !== false
  }

  private update(at: number, moved: boolean): void {
    if (!this.ok()) this.since = null
    else if (this.since === null || moved) this.since = at
  }

  /** The half second starts again from [at], if the menu is in plain view now. */
  restart(at: number): void {
    if (this.ok()) this.since = at
  }

  /** Whether a press counts now: [click] is a press of the pointer, as against a key. */
  verdict(at: number, click = false): Verdict {
    if (!this.seen || this.page === null || at - this.pageAt > this.stale)
      return { ok: false, why: 'silent' }
    if (!this.page.plain) {
      const why = this.page.why
      if (why === 'faded') return { ok: false, why: 'faded' }
      if (why === 'covered') return { ok: false, why: 'covered' }
      return { ok: false, why: 'hidden' }
    }
    if (this.visible === false) return { ok: false, why: 'hidden' }
    const waits = this.needMove && click
    if (waits && this.movedAt === null) return { ok: false, why: 'wait' }
    const delay = waits ? Math.max(this.delay, autoClickDelay) : this.delay
    if (this.since === null || at - this.since < delay) return { ok: false, why: 'wait' }
    return { ok: true }
  }
}

/** Whether this browser has IntersectionObserver v2's visibility tracking. */
export function canTrackVisibility(): boolean {
  return (
    typeof IntersectionObserver !== 'undefined' &&
    typeof IntersectionObserverEntry !== 'undefined' &&
    'isVisible' in IntersectionObserverEntry.prototype
  )
}

/**
 * Watches [target] with IntersectionObserver v2 and tells [gate]. Returns a function that stops.
 */
export function trackVisibility(target: Element, gate: Gate, now: () => number): () => void {
  const observer = new IntersectionObserver(
    (entries) => {
      const entry = entries[entries.length - 1]
      if (entry === undefined) return
      const visible = (entry as IntersectionObserverEntry & { isVisible?: boolean }).isVisible
      gate.intersection(visible === true && entry.intersectionRatio >= 0.99, now())
    },
    // `trackVisibility` and `delay` are v2's: occlusion, opacity, filters and transforms count
    { threshold: [0, 0.99, 1], trackVisibility: true, delay: 100 } as IntersectionObserverInit,
  )
  observer.observe(target)
  return () => observer.disconnect()
}
