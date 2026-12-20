// When a tab strip shows its words and when it falls back to icons. The decisions are plain functions so they can be tested without a
// layout; `Tabs` does the measuring.

/** Do labels that need `needed` px fit in a strip `available` px wide? */
export function fits(available: number, needed: number): boolean {
  return needed <= available
}

/**
 * Whether the strip should be in its compact (icon only) form, given the form it is in, the width it has and the width its labels were
 * last measured to need. Going compact needs the labels not to fit; coming back needs the width the labels needed when they were last
 * shown to be there again, so a strip near the limit settles instead of flapping. Nothing is decided without a width (a hidden page has
 * none), and a strip that never measured its labels shows them to measure.
 */
export function chooseCompact(
  compact: boolean,
  available: number,
  needed: number | undefined,
): boolean {
  if (available <= 0) return compact
  if (needed === undefined) return false
  return !fits(available, needed)
}

/** A count that cannot spill out of a narrow tab: 1000 and more read "999+". */
export function capCount(count: number): string {
  return count > 999 ? '999+' : String(count)
}

const px = (value: string): number => {
  const n = Number.parseFloat(value)
  return Number.isFinite(n) ? n : 0
}

/**
 * The width a strip needs to show every tab's words on one row, its tabs sharing the row evenly: the widest tab's own width times the
 * number of tabs, with the gaps and the strip's padding. Read while the words are shown.
 */
export function neededWidth(strip: HTMLElement): number {
  const tabs = [...strip.querySelectorAll<HTMLElement>('.tab')]
  if (tabs.length === 0) return 0
  let widest = 0
  for (const tab of tabs) {
    const style = getComputedStyle(tab)
    const parts = [...tab.children].filter((child) => !child.classList.contains('visually-hidden'))
    // scrollWidth is a whole number, up to a pixel short of the text's width: a pixel more for each part, or the last letter is cut
    const content = parts.reduce((sum, child) => sum + (child as HTMLElement).scrollWidth + 1, 0)
    const gaps = Math.max(0, parts.length - 1) * px(style.columnGap)
    const own =
      px(style.paddingLeft) +
      px(style.paddingRight) +
      px(style.borderLeftWidth) +
      px(style.borderRightWidth)
    widest = Math.max(widest, content + gaps + own)
  }
  const style = getComputedStyle(strip)
  return Math.ceil(
    widest * tabs.length +
      (tabs.length - 1) * px(style.columnGap) +
      px(style.paddingLeft) +
      px(style.paddingRight),
  )
}
