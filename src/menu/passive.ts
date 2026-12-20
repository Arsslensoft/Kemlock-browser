// A menu the page opened by itself (the person only selected a field) must not take the keyboard: their
// next key is for the field, and a focused row would turn Enter or Space into a fill. Until the person
// moves into the menu (a click, a key, the focus arriving by Tab) its screens leave the focus alone;
// from then on they focus their first row as they do in a menu the person asked for.

let passive = false
let stop: (() => void) | null = null

/** The menu was opened without the focus: no screen focuses anything until the person acts in it. */
export function beginPassive(win: Window = window): void {
  endPassive()
  passive = true
  const doc = win.document
  const events = ['pointerdown', 'keydown', 'focusin'] as const
  const end = () => endPassive()
  // A click on the card's background, or the window taking the focus, leaves nothing focused: the arrows then reach no row
  const endAndFocus = () => {
    endPassive()
    setTimeout(() => {
      if (doc.activeElement === null || doc.activeElement === doc.body) focusFirstRow(doc)
    }, 0)
  }
  for (const type of events)
    doc.addEventListener(type, type === 'pointerdown' ? endAndFocus : end, true)
  win.addEventListener('focus', endAndFocus)
  stop = () => {
    for (const type of events)
      doc.removeEventListener(type, type === 'pointerdown' ? endAndFocus : end, true)
    win.removeEventListener('focus', endAndFocus)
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
