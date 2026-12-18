// Whether a frame the background stored fields for still has its content script. The browser tells the background nothing when a
// tab's document is replaced without a new address in the change (a reload, or a real navigation within a site, and no `url` at all
// without host access to the tab), so what a tab's frames reported is checked before it is trusted.
import type { ToContent } from '../shared/messages'
import type { FrameRecord } from './tabs'

/** How long a frame has to answer a ping: one that hangs must not stall a fill. */
export const pingTimeoutMs = 500

/**
 * What a ping found: the script `alive`; `gone`, the message refused or answered by nothing (the document was replaced); or
 * `unknown`, no answer in time, as from a page whose main thread is busy: its script may well be there, so what it reported stays.
 */
export type Liveness = 'alive' | 'gone' | 'unknown'

/**
 * Asks the content script of this document whether it is there. The record's `documentId`, when known, makes a replaced document
 * in the same frame refuse too. Only an `{ ok: true }` answer is life: a browser that resolves with nothing when no one answered
 * (Firefox) is not one.
 */
export async function pingFrame(
  tabId: number,
  frameId: number,
  documentId?: string,
  timeoutMs = pingTimeoutMs,
): Promise<Liveness> {
  const message: ToContent = { kind: 'ping' }
  const options = documentId === undefined ? { frameId } : { frameId, documentId }
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'unknown'>((resolve) => {
    timer = setTimeout(() => resolve('unknown'), timeoutMs)
  })
  // A throw before the promise exists counts as a refusal too
  const answered = Promise.resolve()
    .then(() => chrome.tabs.sendMessage(tabId, message, options))
    .then(
      (answer): Liveness =>
        (answer as { ok?: unknown } | undefined)?.ok === true ? 'alive' : 'gone',
      (): Liveness => 'gone',
    )
  try {
    return await Promise.race([answered, late])
  } finally {
    clearTimeout(timer)
  }
}

/** The stored frames that are not alive: those that are gone, and those that gave no answer in time (all asked at once). */
export async function checkFrames(
  tabId: number,
  frames: [number, FrameRecord][],
  timeoutMs = pingTimeoutMs,
): Promise<{ gone: [number, FrameRecord][]; unknown: [number, FrameRecord][] }> {
  const found = await Promise.all(
    frames.map(([frameId, frame]) => pingFrame(tabId, frameId, frame.documentId, timeoutMs)),
  )
  return {
    gone: frames.filter((_, index) => found[index] === 'gone'),
    unknown: frames.filter((_, index) => found[index] === 'unknown'),
  }
}
