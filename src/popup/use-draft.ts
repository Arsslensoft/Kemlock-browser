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
