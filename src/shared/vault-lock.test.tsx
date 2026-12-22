// @vitest-environment jsdom
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import {
  fromExtension,
  isLockedMessage,
  isUnlockedMessage,
  lockedMessage,
  lockWatchPort,
  unlockedMessage,
  useVaultLock,
} from './vault-lock'

type Listener = (message: unknown, sender: { id?: string; url?: string }) => unknown

let listeners: Listener[]
let onLocked: Mock<() => void>

beforeEach(() => {
  listeners = []
  onLocked = vi.fn()
  Object.assign(globalThis, {
    chrome: {
      runtime: {
        id: 'kemlock',
        getURL: (path: string) => `chrome-extension://kemlock/${path}`,
        onMessage: {
          addListener: (listener: Listener) => listeners.push(listener),
          removeListener: (listener: Listener) => {
            listeners = listeners.filter((other) => other !== listener)
          },
        },
      },
    },
  })
})

// Each test's probe is taken down after it, so its listeners don't hear the next test's events
const mounted: HTMLElement[] = []

afterEach(() => {
  vi.useRealTimers()
  // Inside act, so the effects' cleanups run now: left to Preact's timer, they can run once the test's document is gone
  void act(() => {
    for (const root of mounted.splice(0)) render(null, root)
  })
  document.body.replaceChildren()
})

const background = { id: 'kemlock', url: 'chrome-extension://kemlock/background.js' }
const web = { id: 'kemlock', url: 'https://evil.example/page' }

function Probe(props: { isOpen?: () => Promise<boolean> }) {
  useVaultLock(() => onLocked(), props.isOpen)
  return h('p', null, 'open')
}

async function mountProbe(isOpen?: () => Promise<boolean>): Promise<HTMLElement> {
  const root = document.createElement('div')
  document.body.append(root)
  mounted.push(root)
  await act(() => {
    render(h(Probe, { isOpen }), root)
  })
  return root
}

const visible = async (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
  await act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

describe('the lock message', () => {
  it('is exactly the one message, from the extension and not from a web page', () => {
    expect(isLockedMessage(lockedMessage)).toBe(true)
    for (const raw of [null, 'locked', {}, { kemlock: 'unlocked' }, { kemlock: 'locked', x: 1 }])
      expect(isLockedMessage(raw), JSON.stringify(raw)).toBe(false)
    expect(isUnlockedMessage(unlockedMessage)).toBe(true)
    for (const raw of [null, 'unlocked', {}, { kemlock: 'locked' }, { kemlock: 'unlocked', x: 1 }])
      expect(isUnlockedMessage(raw), JSON.stringify(raw)).toBe(false)
    expect(fromExtension(background)).toBe(true)
    expect(fromExtension(web)).toBe(false)
    expect(fromExtension({ id: 'other', url: background.url })).toBe(false)
    expect(fromExtension({ id: 'kemlock' })).toBe(false)
  })
})

describe('useVaultLock', () => {
  it('calls back when the background says the vault locked, and only then', async () => {
    await mountProbe()
    expect(listeners).toHaveLength(1)
    await act(() => {
      listeners[0]!({ kemlock: 'locked' }, background)
    })
    expect(onLocked).toHaveBeenCalledTimes(1)
    // A web page's message, or another message, locks nothing
    listeners[0]!({ kemlock: 'locked' }, web)
    listeners[0]!({ kind: 'keys' }, background)
    expect(onLocked).toHaveBeenCalledTimes(1)
  })

  it('answers nothing, so the sender is not kept waiting', async () => {
    await mountProbe()
    expect(listeners[0]!({ kemlock: 'locked' }, background)).toBe(false)
  })

  it('asks again when the page becomes visible, and calls back only if the vault is not open', async () => {
    let open = true
    await mountProbe(async () => open)
    await visible('hidden')
    await visible('visible')
    expect(onLocked).not.toHaveBeenCalled()
    open = false
    await visible('hidden')
    expect(onLocked).not.toHaveBeenCalled()
    await visible('visible')
    await act(async () => {
      await Promise.resolve()
    })
    expect(onLocked).toHaveBeenCalledTimes(1)
  })

  it('takes a failing check as a lock, and listens no more once the page is gone', async () => {
    const root = await mountProbe(async () => {
      throw new Error('locked')
    })
    await visible('visible')
    await act(async () => {
      await Promise.resolve()
    })
    expect(onLocked).toHaveBeenCalledTimes(1)
    await act(() => {
      render(null, root)
    })
    expect(listeners).toHaveLength(0)
    await visible('visible')
    expect(onLocked).toHaveBeenCalledTimes(1)
  })

  function installConnect() {
    interface MockPort {
      name: string
      disconnect: Mock<() => void>
      onDisconnect: {
        addListener: (listener: () => void) => void
        removeListener: (listener: () => void) => void
      }
      drop: () => void
    }
    const ports: MockPort[] = []
    const connect = vi.fn((info: { name: string }) => {
      let onDisconnectListeners: (() => void)[] = []
      const port: MockPort = {
        name: info.name,
        disconnect: vi.fn(),
        onDisconnect: {
          addListener: (listener) => {
            onDisconnectListeners.push(listener)
          },
          removeListener: (listener) => {
            onDisconnectListeners = onDisconnectListeners.filter((other) => other !== listener)
          },
        },
        drop: () => {
          for (const listener of [...onDisconnectListeners]) listener()
        },
      }
      ports.push(port)
      return port
    })
    Object.assign(chrome.runtime, { connect })
    return { connect, ports }
  }

  it('re-checks when the watch port drops and transitions to locked (B-1)', async () => {
    vi.useFakeTimers()
    const { connect, ports } = installConnect()
    let open = true
    await mountProbe(async () => open)
    expect(connect).toHaveBeenCalledTimes(1)
    expect(connect).toHaveBeenCalledWith({ name: lockWatchPort })

    open = false
    await act(async () => {
      ports[0]!.drop()
      await Promise.resolve()
    })
    expect(onLocked).toHaveBeenCalledTimes(1)

    // Locked pages do not keep reconnecting in a loop
    await vi.advanceTimersByTimeAsync(120_000)
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('takes a failing check on port drop as a lock without reconnecting (B-1)', async () => {
    vi.useFakeTimers()
    const { connect, ports } = installConnect()
    await mountProbe(async () => {
      throw new Error('worker gone')
    })
    expect(ports).toHaveLength(1)
    await act(async () => {
      ports[0]!.drop()
      await Promise.resolve()
    })
    expect(onLocked).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(connect).toHaveBeenCalledTimes(1)
  })

  it('reconnects with back-off while the vault stays open, then locks on a later drop (B-1)', async () => {
    vi.useFakeTimers()
    const { connect, ports } = installConnect()
    let open = true
    await mountProbe(async () => open)
    expect(connect).toHaveBeenCalledTimes(1)

    // First disconnect while open: waits 1s before reconnecting
    await act(async () => {
      ports[0]!.drop()
      await Promise.resolve()
    })
    expect(onLocked).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(999)
    expect(connect).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(connect).toHaveBeenCalledTimes(2)

    // Immediate second disconnect: backs off to 2s instead of spinning
    await act(async () => {
      ports[1]!.drop()
      await Promise.resolve()
    })
    expect(onLocked).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1999)
    expect(connect).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(connect).toHaveBeenCalledTimes(3)

    // Later disconnect once the vault locked: transitions to locked and stops reconnecting
    open = false
    await act(async () => {
      ports[2]!.drop()
      await Promise.resolve()
    })
    expect(onLocked).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(connect).toHaveBeenCalledTimes(3)
  })

  const dropped = async (port: { drop: () => void }) => {
    await act(async () => {
      port.drop()
      await Promise.resolve()
    })
  }

  it('does not take a port an idle worker dropped for a steady one', async () => {
    vi.useFakeTimers()
    const { connect, ports } = installConnect()
    await mountProbe(async () => true)

    await vi.advanceTimersByTimeAsync(31_000)
    await dropped(ports[0]!)
    await vi.advanceTimersByTimeAsync(1000)
    expect(connect).toHaveBeenCalledTimes(2)

    await vi.advanceTimersByTimeAsync(31_000)
    await dropped(ports[1]!)
    await vi.advanceTimersByTimeAsync(1999)
    expect(connect).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(connect).toHaveBeenCalledTimes(3)
  })

  it('reconnects only while the page is visible, and at once when it becomes so', async () => {
    vi.useFakeTimers()
    const { connect, ports } = installConnect()
    await mountProbe(async () => true)
    await visible('hidden')
    await dropped(ports[0]!)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(connect).toHaveBeenCalledTimes(1)

    await visible('visible')
    await vi.advanceTimersByTimeAsync(0)
    expect(connect).toHaveBeenCalledTimes(2)
  })

  it('disconnects the watch port on unmount and ignores later drops (B-1)', async () => {
    const { ports } = installConnect()
    const isOpen = vi.fn(async () => false)
    const root = await mountProbe(isOpen)
    expect(ports).toHaveLength(1)
    await act(() => {
      render(null, root)
    })
    expect(ports[0]!.disconnect).toHaveBeenCalledTimes(1)
    await act(async () => {
      ports[0]!.drop()
      await Promise.resolve()
    })
    expect(isOpen).not.toHaveBeenCalled()
    expect(onLocked).not.toHaveBeenCalled()
  })

  it('re-establishes the watch port when the vault unlocks in-place after a locked disconnect (B-1)', async () => {
    vi.useFakeTimers()
    const { connect, ports } = installConnect()
    let open = false
    await mountProbe(async () => open)
    expect(connect).toHaveBeenCalledTimes(1)

    // Worker stops while vault is locked: transitions to locked and stops reconnecting
    await act(async () => {
      ports[0]!.drop()
      await Promise.resolve()
    })
    expect(onLocked).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(120_000)
    expect(connect).toHaveBeenCalledTimes(1)

    // A spoofed unlocked message from a web page does not reconnect
    await act(() => {
      listeners[0]!(unlockedMessage, web)
    })
    expect(connect).toHaveBeenCalledTimes(1)

    // Vault unlocks in-place (no visibilitychange): watch port reconnects immediately
    open = true
    await act(() => {
      listeners[0]!(unlockedMessage, background)
    })
    expect(connect).toHaveBeenCalledTimes(2)

    // Subsequent worker stop after expiry is caught and triggers onLocked
    open = false
    await act(async () => {
      ports[1]!.drop()
      await Promise.resolve()
    })
    expect(onLocked).toHaveBeenCalledTimes(2)
  })
})
