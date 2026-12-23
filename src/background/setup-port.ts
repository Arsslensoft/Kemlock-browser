// The port the setup tab holds while a sign-in waits for its next answer (src/shared/setup-port.ts).
import { setupKeepAlivePort } from '../shared/setup-port'
import { identifySender, type Identity } from './senders'

export function acceptSetupPort(port: chrome.runtime.Port, self: Identity): void {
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
}
