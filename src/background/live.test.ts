import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveUpgrade } from '../shared/api'
import { delayAfter, liveAddress, liveRuleId, LiveManager, parseFrame, type LiveDeps } from './live'

const upgrade: LiveUpgrade = {
  url: 'wss://km.example/kem/v1/live',
  headers: { Authorization: 'DPoP access-token', DPoP: 'proof-jwt' },
}

class FakeSocket {
  readyState = 0
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  closed = false
  constructor(readonly url: string) {}
  open(): void {
    this.readyState = 1
    this.onopen?.()
  }
  say(data: unknown): void {
    this.onmessage?.({ data })
  }
  end(): void {
    this.readyState = 3
    this.onclose?.()
  }
  fail(): void {
    this.onerror?.()
  }
  close(): void {
    this.closed = true
    this.readyState = 3
  }
}

interface Rules {
  added: { id: number; action: unknown; condition: Record<string, unknown> }[]
  removed: number[][]
  present: boolean
}

let sockets: FakeSocket[]
let rules: Rules
let calls: { sync: number; approval: number; ping: number; upgrades: number }
let next: LiveUpgrade | null
let capable: boolean

const deps = (extra: Partial<LiveDeps> = {}): LiveDeps => ({
  upgrade: async () => {
    calls.upgrades += 1
    return next
  },
  onSync: () => {
    calls.sync += 1
  },
  onApproval: () => {
    calls.approval += 1
  },
  capable: () => capable,
  now: () => Date.now(),
  connect: (url) => {
    const socket = new FakeSocket(url)
    sockets.push(socket)
    // The browser opens it once the upgrade is on its way
    queueMicrotask(() => {
      if (socket.readyState === 0 && !autoFail) socket.open()
      else if (autoFail) socket.fail()
    })
    return socket as unknown as WebSocket
  },
  ping: () => {
    calls.ping += 1
  },
  ...extra,
})
let autoFail = false

const settle = async () => {
  for (let i = 0; i < 5; i += 1) await vi.advanceTimersByTimeAsync(0)
}
/** Lets [ms] pass, then lets what the timers started finish. */
const advance = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms)
  await settle()
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
  sockets = []
  rules = { added: [], removed: [], present: false }
  calls = { sync: 0, approval: 0, ping: 0, upgrades: 0 }
  next = upgrade
  capable = true
  autoFail = false
  vi.stubGlobal('chrome', {
    // As Firefox has it: the add-on's id is not the host of its pages
    runtime: {
      id: 'kemlock@arsslensoft.com',
      getURL: (path: string) => `moz-extension://kemlock-extension-id/${path}`,
    },
    declarativeNetRequest: {
      updateSessionRules: async (update: {
        removeRuleIds?: number[]
        addRules?: Rules['added']
      }) => {
        if (update.removeRuleIds !== undefined) {
          rules.removed.push(update.removeRuleIds)
          rules.present = false
        }
        for (const rule of update.addRules ?? []) {
          rules.added.push(rule)
          rules.present = true
        }
      },
    },
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the live frames', () => {
  it('are a bare word or a JSON object with a type, and only sync or approval', () => {
    expect(parseFrame('sync')).toBe('sync')
    expect(parseFrame(' approval ')).toBe('approval')
    expect(parseFrame('{"type":"sync"}')).toBe('sync')
    expect(parseFrame('{"type":"approval","id":"x"}')).toBe('approval')
  })

  it('are nothing else', () => {
    for (const bad of [
      null,
      7,
      '',
      'delete',
      '{"type":"delete"}',
      '{"type":7}',
      '{bad json',
      '[]',
      'x'.repeat(2000),
    ])
      expect(parseFrame(bad), String(bad)).toBeNull()
  })
})

describe('the wait after a failure', () => {
  it('starts at two seconds, doubles, and stops at five minutes', () => {
    expect([1, 2, 3, 4].map(delayAfter)).toEqual([2_000, 4_000, 8_000, 16_000])
    expect(delayAfter(8)).toBe(256_000)
    expect(delayAfter(9)).toBe(300_000)
    expect(delayAfter(100)).toBe(300_000)
  })
})

describe('the live address', () => {
  it('is the server wss route with a DPoP authorization, and nothing else', () => {
    expect(liveAddress(upgrade)?.href).toBe('wss://km.example/kem/v1/live')
    const bad = (extra: Partial<LiveUpgrade>) => liveAddress({ ...upgrade, ...extra })
    expect(bad({ url: 'ws://km.example/kem/v1/live' })).toBeNull()
    expect(bad({ url: 'https://km.example/kem/v1/live' })).toBeNull()
    expect(bad({ url: 'wss://km.example/other' })).toBeNull()
    expect(bad({ url: 'wss://km.example/kem/v1/live?x=1' })).toBeNull()
    expect(bad({ url: 'wss://user:pw@km.example/kem/v1/live' })).toBeNull()
    expect(bad({ url: 'nonsense' })).toBeNull()
    expect(bad({ headers: { Authorization: 'Bearer x', DPoP: 'p' } })).toBeNull()
    expect(bad({ headers: { Authorization: 'DPoP x\r\nX: y', DPoP: 'p' } })).toBeNull()
    expect(bad({ headers: { Authorization: 'DPoP x', DPoP: 'p\n' } })).toBeNull()
  })
})

describe('the live socket', () => {
  it('removes a rule left by an earlier worker when the worker starts', async () => {
    rules.present = true
    await new LiveManager(deps()).clearStale()
    expect(rules.present).toBe(false)
    expect(rules.removed).toEqual([[liveRuleId]])
  })

  it('connects with a rule that sets the headers of that one upgrade, and removes it after', async () => {
    const live = new LiveManager(deps())
    live.start()
    await settle()
    expect(sockets.map((s) => s.url)).toEqual(['wss://km.example/kem/v1/live'])
    expect(rules.added).toHaveLength(1)
    const rule = rules.added[0]!
    expect(rule.id).toBe(liveRuleId)
    expect(rule.condition).toMatchObject({
      resourceTypes: ['websocket'],
      tabIds: [-1],
      // Only the extension's own requests, and only to the server's host
      initiatorDomains: ['kemlock-extension-id'],
      requestDomains: ['km.example'],
      urlFilter: '|wss://km.example/kem/v1/live|',
    })
    expect(rule.action).toMatchObject({
      type: 'modifyHeaders',
      requestHeaders: [
        { header: 'Authorization', operation: 'set', value: 'DPoP access-token' },
        { header: 'DPoP', operation: 'set', value: 'proof-jwt' },
      ],
    })
    expect(rules.present).toBe(false)
    expect(live.state).toBe('open')
  })

  it('syncs at once when it opens and on every sync frame, and reads the approvals on an approval frame', async () => {
    const live = new LiveManager(deps())
    live.start()
    await settle()
    expect(calls.sync).toBe(1)
    sockets[0]!.say('{"type":"sync"}')
    await settle()
    expect(calls.sync).toBe(2)
    sockets[0]!.say('approval')
    await settle()
    expect(calls.approval).toBe(1)
    expect(calls.sync).toBe(2)
    sockets[0]!.say('something else')
    await settle()
    expect(calls.sync).toBe(2)
    expect(calls.approval).toBe(1)
  })

  it('runs one sync at a time, and one more after when a frame came during the run', async () => {
    let release: () => void = () => undefined
    let started = 0
    const live = new LiveManager(
      deps({
        onSync: () => {
          started += 1
          return started === 1 ? new Promise<void>((r) => (release = r)) : undefined
        },
      }),
    )
    live.start()
    await settle()
    expect(started).toBe(1)
    sockets[0]!.say('sync')
    sockets[0]!.say('sync')
    await settle()
    expect(started).toBe(1)
    release()
    await settle()
    expect(started).toBe(2)
  })

  it('keeps the worker awake every 25 seconds while open, and no longer once stopped', async () => {
    const live = new LiveManager(deps())
    live.start()
    await settle()
    await advance(76_000)
    expect(calls.ping).toBe(3)
    await live.stop()
    expect(sockets[0]!.closed).toBe(true)
    await advance(60_000)
    expect(calls.ping).toBe(3)
    expect(live.state).toBe('off')
  })

  it('is not started twice while open or connecting', async () => {
    const live = new LiveManager(deps())
    live.start()
    live.start()
    await settle()
    live.start()
    await settle()
    expect(sockets).toHaveLength(1)
    expect(calls.upgrades).toBe(1)
  })

  it('does nothing where the browser cannot set the headers', async () => {
    capable = false
    const live = new LiveManager(deps())
    live.start()
    await settle()
    expect(calls.upgrades).toBe(0)
    expect(sockets).toEqual([])
    expect(live.state).toBe('off')
  })

  it('leaves the vault that does not sync with Klavidor Server alone for five minutes', async () => {
    next = null
    const live = new LiveManager(deps())
    live.start()
    await settle()
    expect(calls.upgrades).toBe(1)
    expect(sockets).toEqual([])
    // The one-minute alarm asks again, and is let off until the five minutes pass
    vi.setSystemTime(Date.now() + 60_000)
    live.start()
    await settle()
    expect(calls.upgrades).toBe(1)
    vi.setSystemTime(Date.now() + 5 * 60_000)
    live.start()
    await settle()
    expect(calls.upgrades).toBe(2)
  })

  it('refuses an address that is not the live route, and sets no rule for it', async () => {
    next = { ...upgrade, url: 'wss://km.example/somewhere/else' }
    const live = new LiveManager(deps())
    live.start()
    await settle()
    expect(sockets).toEqual([])
    expect(rules.added).toEqual([])
    expect(live.failed).toBe(1)
  })

  it('backs off after a failed attempt and tries again by itself, with a fresh proof each time', async () => {
    autoFail = true
    const live = new LiveManager(deps())
    live.start()
    await settle()
    expect(live.failed).toBe(1)
    expect(rules.present).toBe(false)
    // Asked again before the wait is over: nothing
    live.start()
    await settle()
    expect(calls.upgrades).toBe(1)
    await advance(2_000)
    expect(calls.upgrades).toBe(2)
    expect(live.failed).toBe(2)
    await advance(3_999)
    expect(calls.upgrades).toBe(2)
    autoFail = false
    await advance(1)
    expect(calls.upgrades).toBe(3)
    expect(live.state).toBe('open')
  })

  it('tries again soon when a socket that stayed open ends, and starts the back-off over', async () => {
    const live = new LiveManager(deps())
    live.start()
    await settle()
    await advance(61_000)
    sockets[0]!.end()
    expect(live.state).toBe('off')
    await advance(2_000)
    expect(sockets).toHaveLength(2)
    expect(live.state).toBe('open')
    expect(live.failed).toBe(1)
  })

  it('backs off a socket that ends at once, so a server that closes it is not hammered', async () => {
    const live = new LiveManager(deps())
    live.start()
    await settle()
    sockets[0]!.end()
    expect(live.failed).toBe(1)
    await advance(2_000)
    sockets[1]!.end()
    expect(live.failed).toBe(2)
    await advance(2_000)
    expect(sockets).toHaveLength(2)
    await advance(2_000)
    expect(sockets).toHaveLength(3)
  })

  it('does not come back after stop, even from a retry that was waiting', async () => {
    autoFail = true
    const live = new LiveManager(deps())
    live.start()
    await settle()
    await live.stop()
    autoFail = false
    await advance(10 * 60_000)
    expect(calls.upgrades).toBe(1)
    expect(rules.present).toBe(false)
    expect(rules.removed.at(-1)).toEqual([liveRuleId])
  })

  it('lets go of an attempt that finishes after stop, and keeps no socket', async () => {
    let answer: (value: LiveUpgrade) => void = () => undefined
    const live = new LiveManager(
      deps({ upgrade: () => new Promise<LiveUpgrade>((r) => (answer = r)) }),
    )
    live.start()
    await settle()
    await live.stop()
    answer(upgrade)
    await settle()
    expect(sockets).toEqual([])
    expect(rules.added).toEqual([])
    expect(live.state).toBe('off')
    // A new start is not stuck behind the old attempt
    live.start()
    await settle()
    answer(upgrade)
    await settle()
    expect(sockets).toHaveLength(1)
  })
})
