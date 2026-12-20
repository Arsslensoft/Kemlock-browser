// A menu the page opened by itself (the person only selected a field) must not take the keyboard: their
// next key is for the field, and a focused row would turn Enter or Space into a fill. Until the person
// moves into the menu (a click, a key, the focus arriving by Tab) its screens leave the focus alone;
// from then on they focus their first row as they do in a menu the person asked for.

let passive = false
let stop: (() => void) | null = null

/**
 * The menu was opened without the focus: no screen focuses anything until the person acts in it. Only a trusted press or key in the
 * menu's own document ends this (or the content script's `focus` message, which `endPassive` answers): not the window taking the
 * focus, and not a focus event, which a page that can reach the frame's window could cause.
 */
export function beginPassive(
  win: Window = window,
  trusted: (event: Event) => boolean = (event) => event.isTrusted,
): void {
  endPassive()
  passive = true
  const doc = win.document
  // A click on the card's background leaves nothing focused: the arrows then reach no row
  const onPress = (event: Event) => {
    if (!trusted(event)) return
    endPassive()
    setTimeout(() => {
      if (doc.activeElement === null || doc.activeElement === doc.body) focusFirstRow(doc)
    }, 0)
  }
  const onKey = (event: Event) => {
    if (trusted(event)) endPassive()
  }
  doc.addEventListener('pointerdown', onPress, true)
  doc.addEventListener('keydown', onKey, true)
  stop = () => {
    doc.removeEventListener('pointerdown', onPress, true)
    doc.removeEventListener('keydown', onKey, true)
  }
}

/** The first row (or field) of the screen: where the arrows start. */
export function focusFirstRow(doc: Document = document): void {
  doc.querySelector<HTMLElement>('[data-row], input')?.focus()
}

/** The person is in the menu. */
export function endPassive(): void {
  passive = false
  stop?.()
  stop = null
}

/** Whether a screen may move the focus to its own first control. */
export function mayFocus(): boolean {
  return !passive
}
