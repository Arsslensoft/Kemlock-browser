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
  for (const type of events) doc.addEventListener(type, end, true)
  win.addEventListener('focus', end)
  stop = () => {
    for (const type of events) doc.removeEventListener(type, end, true)
    win.removeEventListener('focus', end)
  }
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
