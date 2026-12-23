// Keeps what was typed in a form for when the popup is opened again (shared/drafts.ts).
import { useEffect, useRef } from 'preact/hooks'
import { dropDraft, keepDraft, type DraftForm } from '../shared/drafts'

/** The members of [now] that differ from what the form started with. */
export function changedFrom<T extends object>(now: T, start: object): Partial<T> {
  const before = start as Record<string, unknown>
  return Object.fromEntries(
    Object.entries(now).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(before[key]),
    ),
  ) as Partial<T>
}

/**
 * [rows], a list as a draft left it, over [now], what the entry holds by now; [base] is what it held as the form opened. A
 * row the person did not touch is as the entry holds it, one added elsewhere stays and one removed elsewhere goes, so that
 * what a save sends never undoes what another device did.
 */
export function overNow<T>(
  rows: T[],
  base: T[],
  now: T[],
  of: {
    /** The row of [base] that [mine] was made from, if it wasn't added here. */
    made: (mine: T) => T | undefined
    /** The row of [now] that holds what [was] did. */
    held: (was: T) => T | undefined
    changed: (mine: T, was: T) => boolean
    /** A row changed here, over the row [at] of now, or with none left there. */
    moved: (mine: T, at: T | undefined) => T | undefined
  },
): T[] {
  const out: T[] = []
  for (const mine of rows) {
    const was = of.made(mine)
    if (was === undefined) {
      out.push(mine)
      continue
    }
    const at = of.held(was)
    const next = of.changed(mine, was) ? of.moved(mine, at) : at
    if (next !== undefined) out.push(next)
  }
  const known = new Set(base.map(of.held))
  return [...out, ...now.filter((row) => !known.has(row))]
}

/**
 * Keeps [changes] as the form's draft while it has any. The answer ends it, when the entry is saved or the person cancels;
 * a form that was never typed into leaves another form's draft where it is.
 */
export function useDraft(form: DraftForm, id: string | null, changes: object): () => void {
  const text = JSON.stringify(changes)
  const state = useRef({ wrote: false, done: false })
  useEffect(() => {
    if (state.current.done) return
    if (text !== '{}') {
      state.current.wrote = true
      void keepDraft({ form, id, values: JSON.parse(text) as Record<string, unknown> })
    } else if (state.current.wrote) {
      state.current.wrote = false
      void dropDraft()
    }
  }, [form, id, text])
  return () => {
    state.current.done = true
    if (state.current.wrote) void dropDraft()
  }
}
