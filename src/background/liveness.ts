// Whether a frame the background stored fields for still has its content script. The browser tells the background nothing when a
// tab's document is replaced without a new address in the change (a reload, or a real navigation within a site, and no `url` at all
// without host access to the tab), so what a tab's frames reported is checked before it is trusted.
import type { ToContent } from '../shared/messages'
import type { FrameRecord } from './tabs'

/** How long a frame has to answer a ping: one that hangs must not stall a fill. */
export const pingTimeoutMs = 500

/**
 * Whether the content script of this document answers. A frame whose document was replaced has none, so the message is refused; a
 * frame that doesn't answer in time counts as gone. The record's `documentId`, when known, makes a replaced document in the same
 * frame refuse too.
 */
export async function pingFrame(
  tabId: number,
  frameId: number,
  documentId?: string,
  timeoutMs = pingTimeoutMs,
): Promise<boolean> {
  const message: ToContent = { kind: 'ping' }
  const options = documentId === undefined ? { frameId } : { frameId, documentId }
  let timer: ReturnType<typeof setTimeout> | undefined
  const gone = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), timeoutMs)
  })
  const answered = chrome.tabs.sendMessage(tabId, message, options).then(
    () => true,
    () => false,
  )
  try {
    return await Promise.race([answered, gone])
  } finally {
    clearTimeout(timer)
  }
}

/** The ids of the frames, of those stored, whose script doesn't answer (all asked at once). */
export async function deadFrames(
  tabId: number,
  frames: [number, FrameRecord][],
  timeoutMs = pingTimeoutMs,
): Promise<number[]> {
  const alive = await Promise.all(
    frames.map(([frameId, frame]) => pingFrame(tabId, frameId, frame.documentId, timeoutMs)),
  )
  return frames.filter((_, index) => !alive[index]).map(([frameId]) => frameId)
}
