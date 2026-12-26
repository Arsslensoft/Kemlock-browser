// The port the setup tab holds while a sign-in is under way or waits for its next answer (src/shared/setup-port.ts).
import { setupKeepAlivePort } from '../shared/setup-port'
import { identifySender, type Identity } from './senders'

const held = new Set<chrome.runtime.Port>()

/** `abandoned` runs when the last setup page holding one lets go: a sign-in still waiting then has nobody to answer it. */
export function acceptSetupPort(
  port: chrome.runtime.Port,
  self: Identity,
  abandoned: () => void,
): void {
  const sender =
    port.name === setupKeepAlivePort && port.sender !== undefined
      ? identifySender(port.sender, self)
      : null
  if (sender === null || sender.from !== 'page' || sender.page !== 'setup') {
    port.disconnect()
    return
  }
  // Each ping is a message, which starts the worker's idle time over; there is nothing to answer
  port.onMessage.addListener(() => undefined)
  held.add(port)
  port.onDisconnect.addListener(() => {
    held.delete(port)
    if (held.size === 0) abandoned()
  })
}
