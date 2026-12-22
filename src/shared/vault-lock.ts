// Telling the extension's open pages that the vault locked, so a page that holds decrypted text (a revealed key, a decrypted
// message) wipes it. The background broadcasts `lockedMessage` whenever the vault locks or goes: auto-lock, sleep, the lock
// button, removal. A page listens with `useVaultLock`, holds a quiet port to notice when the background worker restarts, and
// asks again on port disconnect or when the page becomes visible, as a page that was in the background (or whose worker was
// stopped) may have missed the message.
import { useEffect, useRef } from 'preact/hooks'

/** What the background sends the extension's pages when the vault locks. */
export const lockedMessage = { kemlock: 'locked' } as const

/** What the background sends the extension's pages when the vault opens, so pages watching for a worker restart reconnect. */
export const unlockedMessage = { kemlock: 'unlocked' } as const

/** The quiet port an extension page holds so a worker stop or restart prompts a lock re-check. */
export const lockWatchPort = 'kemlock-lock-watch'

const initialReconnectMs = 1000
const maxReconnectMs = 60_000
/**
 * A port that stayed up this long resets reconnect back-off if it later drops. Well over the 30 seconds after which the
 * browser stops an idle worker, or every such stop would bring the worker (and its core) back a second later.
 */
const steadyPortMs = 120_000

export function isLockedMessage(raw: unknown): boolean {
  if (typeof raw !== 'object' || raw === null) return false
  const keys = Object.keys(raw)
  return keys.length === 1 && (raw as { kemlock?: unknown }).kemlock === 'locked'
}

export function isUnlockedMessage(raw: unknown): boolean {
  if (typeof raw !== 'object' || raw === null) return false
  const keys = Object.keys(raw)
  return keys.length === 1 && (raw as { kemlock?: unknown }).kemlock === 'unlocked'
}

/**
 * Whether a message came from the extension itself and not from a web page: a content script's message reaches every extension
 * page too, and its sender is the page's address. (Only a page of the extension, or its background, has the extension's own.)
 */
export function fromExtension(sender: { id?: string; url?: string }): boolean {
  return (
    sender.id === chrome.runtime.id &&
    typeof sender.url === 'string' &&
    sender.url.startsWith(chrome.runtime.getURL(''))
  )
}

/** The background's side: tells every open page of the extension that the vault locked. It never fails. */
export async function broadcastLocked(): Promise<void> {
  try {
    await chrome.runtime.sendMessage(lockedMessage)
  } catch {
    // No page is open to hear it
  }
}

/** The background's side: tells every open page of the extension that the vault opened. It never fails. */
export async function broadcastUnlocked(): Promise<void> {
  try {
    await chrome.runtime.sendMessage(unlockedMessage)
  } catch {
    // No page is open to hear it
  }
}

/**
 * Calls `onLocked` when the background says the vault locked, when the watch port to the background disconnects and `isOpen`
 * answers that the vault is not open (or fails), and when the page becomes visible with the same result. A hidden page does
 * not reconnect the port: it asks, and watches again, once it is seen.
 */
export function useVaultLock(onLocked: () => void, isOpen?: () => Promise<boolean>): void {
  const latest = useRef({ onLocked, isOpen })
  latest.current = { onLocked, isOpen }
  useEffect(() => {
    let disposed = false
    let port: chrome.runtime.Port | undefined
    let connectedAt = 0
    let reconnectDelay = initialReconnectMs
    let reconnectTimer: ReturnType<typeof setTimeout> | undefined

    const hidden = () => document.visibilityState === 'hidden'

    const clearReconnect = () => {
      if (reconnectTimer !== undefined) {
        clearTimeout(reconnectTimer)
        reconnectTimer = undefined
      }
    }

    const check = (): Promise<boolean> => {
      const ask = latest.current.isOpen
      if (ask === undefined) return Promise.resolve(false)
      return ask().then(
        (open) => {
          if (!open && !disposed) latest.current.onLocked()
          return open
        },
        () => {
          if (!disposed) latest.current.onLocked()
          return false
        },
      )
    }

    const scheduleReconnect = () => {
      if (disposed || port !== undefined || reconnectTimer !== undefined || hidden()) return
      const delay = reconnectDelay
      reconnectDelay = Math.min(reconnectDelay * 2, maxReconnectMs)
      reconnectTimer = setTimeout(() => {
        reconnectTimer = undefined
        if (!hidden()) watch()
      }, delay)
    }

    const onDisconnect = () => {
      // Reading lastError clears Chrome's console warning when the worker stops underneath a port
      void chrome.runtime.lastError
      port = undefined
      if (disposed) return
      if (Date.now() - connectedAt >= steadyPortMs) reconnectDelay = initialReconnectMs
      void check().then((open) => {
        if (open && !disposed) scheduleReconnect()
      })
    }

    const watch = () => {
      if (disposed || port !== undefined || latest.current.isOpen === undefined) return
      if (typeof chrome.runtime?.connect !== 'function') return
      try {
        const next = chrome.runtime.connect({ name: lockWatchPort })
        if (typeof next?.onDisconnect?.addListener !== 'function') return
        port = next
        connectedAt = Date.now()
        next.onDisconnect.addListener(onDisconnect)
      } catch {
        // Extension context gone or background unavailable: re-check without spinning on connect()
        void check()
      }
    }

    const listener = (message: unknown, sender: chrome.runtime.MessageSender) => {
      if (!fromExtension(sender)) return false
      if (isLockedMessage(message)) {
        latest.current.onLocked()
      } else if (isUnlockedMessage(message) && !disposed && !hidden() && port === undefined) {
        clearReconnect()
        reconnectDelay = initialReconnectMs
        watch()
      }
      // Nothing to answer: the background and the other pages are not waiting on this one
      return false
    }

    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      void check().then((open) => {
        if (open && !disposed && port === undefined) {
          clearReconnect()
          reconnectDelay = initialReconnectMs
          watch()
        }
      })
    }

    chrome.runtime.onMessage.addListener(listener)
    document.addEventListener('visibilitychange', onVisible)
    watch()
    return () => {
      disposed = true
      clearReconnect()
      chrome.runtime.onMessage.removeListener(listener)
      document.removeEventListener('visibilitychange', onVisible)
      const current = port
      port = undefined
      if (current !== undefined) {
        current.onDisconnect?.removeListener?.(onDisconnect)
        try {
          current.disconnect()
        } catch {
          // Closed already
        }
      }
    }
  }, [])
}
