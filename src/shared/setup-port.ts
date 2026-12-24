// A sign-in waiting for its next answer (a second step, an approval, the master password, the first sync) is held in the background's
// memory only. The setup tab holds a port and pings it while one waits, so a service worker that stops when it has nothing to do
// (Chrome, after half a minute) is kept until the person has answered.

/** The port's name; the background takes it from the setup page only. */
export const setupKeepAlivePort = 'setup-alive'

/** How often the setup tab pings it, in milliseconds. */
export const setupPingMs = 15_000

/** Holds the port and pings it; the returned function lets go. */
export function holdSignIn(): () => void {
  let port: chrome.runtime.Port
  try {
    port = chrome.runtime.connect({ name: setupKeepAlivePort })
  } catch {
    // No background to hold: the next answer will say so
    return () => undefined
  }
  const timer = setInterval(() => {
    try {
      port.postMessage({ kind: 'ping' })
    } catch {
      // The port closed with the background: the next answer says what was lost
    }
  }, setupPingMs)
  return () => {
    clearInterval(timer)
    try {
      port.disconnect()
    } catch {
      // Closed already
    }
  }
}
