// The content script, in every frame it is let into (design decision 3): it finds fields, places the
// button and the menu frame, fills, and watches forms being sent. It holds no item (decision 4).
// A classic script: the build bundles what it imports into one file.
import type { Answer, ContentApi } from '../shared/api'
import { Controller, type Call } from './controller'
import { originOfUrl } from './frame'

const marker = Symbol.for('kemlock.content')
/** Set by the first instance of a frame, called by a later one: report the frame's fields again. */
const reportKey = Symbol.for('kemlock.content.report')

type Marked = typeof globalThis & { [marker]?: boolean; [reportKey]?: () => void }

/** A request to the background, whose answer is `{ ok, value }` or `{ ok: false, error }`. */
const call: Call = async (kind, args) => {
  const answer = (await chrome.runtime.sendMessage({ kind, ...(args as object) })) as
    Answer<Awaited<ReturnType<ContentApi[typeof kind]>>> | { ok: false; error: string } | undefined
  if (answer === undefined || !answer.ok) throw new Error(answer?.error ?? 'no answer')
  return answer.value as never
}

function start(): void {
  const scope = globalThis as Marked
  // Injected twice (registered, then by the popup's activeTab): the first stays. The background injects again when it forgot
  // what the frame reported (the tab's other frames went), so the one that stays tells it its fields again
  if (scope[marker] === true) {
    scope[reportKey]?.()
    return
  }
  scope[marker] = true
  const doc = document
  const label = chrome.i18n.getMessage('content_button_label') || 'Fill with Klavidor'
  const controller = new Controller({
    doc,
    call,
    pageUrl: chrome.runtime.getURL('src/menu/index.html'),
    // The frame's own origin is the extension's, built from scheme and host (the URL standard's
    // origin of a moz-extension address is "null"), the same way the background reads senders
    frameOrigin: originOfUrl(chrome.runtime.getURL('')),
    label,
    origin: window.origin || location.origin,
    isTop: window === window.top,
  })

  const report = () => {
    if (chrome.runtime?.id) void controller.reportAgain(true)
  }
  scope[reportKey] = report

  // The extension was reloaded or removed: the orphaned script lets go of the page
  const guard =
    <A extends unknown[]>(fn: (...args: A) => void) =>
    (...args: A) => {
      if (!chrome.runtime?.id) {
        controller.stop()
        // Let a script injected after the extension came back start: this frame's guard is its own, not a newer one's
        if (scope[reportKey] === report) {
          delete scope[marker]
          delete scope[reportKey]
        }
        return
      }
      fn(...args)
    }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return false
    const reply = controller.handle(message)
    if (reply === undefined) return false
    Promise.resolve(reply).then(sendResponse, () => sendResponse({ ok: false }))
    return true
  })

  const options = { capture: true, passive: true } as const
  window.addEventListener(
    'message',
    guard((event: MessageEvent) => controller.heardMessage(event)),
    true,
  )
  doc.addEventListener(
    'scroll',
    guard(() => controller.queuePlace()),
    options,
  )
  window.addEventListener(
    'resize',
    guard(() => controller.queuePlace()),
    options,
  )
  doc.addEventListener(
    'focusin',
    guard((event: Event) => {
      controller.schedule()
      controller.focused(event)
    }),
    options,
  )
  doc.addEventListener(
    'focusout',
    guard((event: Event) => controller.blurred(event)),
    options,
  )
  doc.addEventListener(
    'input',
    guard((event: Event) => controller.typed(event)),
    options,
  )
  window.addEventListener(
    'blur',
    guard(() => controller.windowBlurred()),
  )
  doc.addEventListener(
    'visibilitychange',
    guard(() => controller.visibilityChanged()),
  )
  doc.addEventListener(
    'keydown',
    guard((event: KeyboardEvent) => {
      controller.keyed(event)
      if (event.key === 'ArrowDown') controller.arrowDown(event)
    }),
    true,
  )
  // On the window, ahead of the page's listeners on the document and below it
  for (const type of ['keydown', 'keyup'] as const)
    window.addEventListener(
      type,
      guard((event: KeyboardEvent) => controller.escaped(event)),
      true,
    )
  doc.addEventListener(
    'pointerdown',
    guard((event: PointerEvent) => controller.pointerDown(event)),
    options,
  )
  doc.addEventListener(
    'contextmenu',
    guard((event: MouseEvent) => controller.contextMenu(event)),
    options,
  )
  doc.addEventListener(
    'submit',
    guard((event: Event) => controller.submitted(event)),
    options,
  )
  doc.addEventListener(
    'click',
    guard((event: MouseEvent) => {
      controller.clicked(event)
      controller.pressedPage(event)
    }),
    options,
  )
  window.addEventListener(
    'pagehide',
    guard(() => controller.navigated()),
  )
  window.addEventListener(
    'popstate',
    guard(() => controller.navigated()),
  )
  window.addEventListener(
    'hashchange',
    guard(() => controller.navigated()),
  )
  const navigation = (window as unknown as { navigation?: EventTarget }).navigation
  navigation?.addEventListener(
    'navigate',
    // It fires before the address changes: the one it goes to is the event's
    guard((event: Event) =>
      controller.navigated((event as Event & { destination?: { url?: string } }).destination?.url),
    ),
  )

  const observer = new MutationObserver(
    guard((records: MutationRecord[]) => {
      if (records.every((record) => controller.ownMutation(record))) return
      // A hidden tab is read when it is shown (visibilityChanged), unless a send has to be seen now
      if (doc.visibilityState === 'hidden' && !controller.waiting) return
      if (controller.concerns(records)) controller.schedule()
      // The fields are the same ones, and may have moved
      else controller.queuePlace()
    }),
  )
  observer.observe(doc, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: [
      'style',
      'class',
      'hidden',
      'disabled',
      'readonly',
      'type',
      'name',
      'id',
      'autocomplete',
      'maxlength',
      'aria-hidden',
      'aria-label',
    ],
  })
  // Fields in open shadow roots and layout the observer can't see
  let beats = 0
  setInterval(
    guard(() => {
      if (doc.visibilityState !== 'visible') return
      controller.queuePlace()
      // A page with no field, and nowhere for one to appear unseen, is read a quarter as often
      if (controller.quiet && ++beats % 4 !== 0) return
      controller.schedule()
    }),
    1500,
  )
  void controller.scan()
}

start()
