// Watches a menu that opened by itself for the person coming into it. The page can't send an event into this frame, but it can put
// the frame under a pointer that is not moving: the browser then reports the pointer again as a trusted move. And it can move the
// frame under a pointer that is: its coordinates in the frame change. So a move counts only when the pointer went somewhere on
// the screen, measured in the screen's coordinates. A press or a key of the person's, in the frame, is "in" at once.

/** The pointer has to travel this far (in pixels) from where it was first seen to count as moved. */
export const leastTravel = 4

export interface PersonWatch {
  /** The pointer went somewhere over the menu. */
  moved(): void
  /** The person is in the menu: a move, a press or a key of theirs. */
  entered(): void
  /** A finger or a pen pressed the menu: they send no move first, so the gate counts the press itself. */
  tapped?(): void
}

/** Starts watching [win]'s document; returns the function that stops. [trusted] is `isTrusted`, which a test can't make. */
export function watchPerson(
  win: Window,
  watch: PersonWatch,
  trusted: (event: Event) => boolean = (event) => event.isTrusted,
): () => void {
  const doc = win.document
  let origin: { x: number; y: number } | null = null
  const onMove = (event: Event) => {
    if (!trusted(event)) return
    const { screenX: x, screenY: y } = event as PointerEvent
    if (origin === null) {
      origin = { x, y }
      return
    }
    if (Math.hypot(x - origin.x, y - origin.y) < leastTravel) return
    watch.moved()
    watch.entered()
  }
  const onPress = (event: Event) => {
    if (!trusted(event)) return
    const type = (event as PointerEvent).pointerType
    if (type === 'touch' || type === 'pen') watch.tapped?.()
    watch.entered()
  }
  const onKey = (event: Event) => {
    if (trusted(event)) watch.entered()
  }
  doc.addEventListener('pointermove', onMove, true)
  doc.addEventListener('pointerdown', onPress, true)
  doc.addEventListener('keydown', onKey, true)
  return () => {
    doc.removeEventListener('pointermove', onMove, true)
    doc.removeEventListener('pointerdown', onPress, true)
    doc.removeEventListener('keydown', onKey, true)
  }
}
