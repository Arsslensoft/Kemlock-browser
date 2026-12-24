// Klavidor Server's live socket, `/kem/v1/live` (docs/plans/add-browser-account.md): while the vault is open the server tells the
// browser at once that another device changed the vault, so a sync runs without waiting for the five-minute alarm. A frame carries only
// its type (`sync`, or `approval` for a device asking to sign in), never what changed.
//
// The server authenticates the upgrade with `Authorization` and `DPoP` headers, which a `WebSocket` can't set. A session rule of
// `declarativeNetRequest` sets them on the one request: the rule names the exact `wss` address, only the extension's own requests
// (`tabIds: [-1]`, no tab), and goes as soon as the socket is open or the attempt failed. The core makes the token and the proof
// (`CoreApi.liveUpgrade`); a proof is good for one attempt, so each attempt asks for a fresh one.
//
// MV3 and the socket:
//  - A worker the browser stops takes its socket with it. The one-minute alarm that already reads the approvals asks `start()` again,
//    and so does every wake that restores the vault, so the socket comes back within a minute.
//  - Only while the socket is open the worker is kept awake: the server sends nothing between changes, and an idle worker is stopped
//    after about thirty seconds, which would end the socket as soon as it opened. A cheap extension API call every 25 seconds starts
//    the idle timer over. It stops with the socket, and the socket stops when the vault locks.
//  - The five-minute sync alarm is the floor: a missed frame only delays a sync. A failed attempt backs off from 2 seconds, doubling to
//    5 minutes, and the polling goes on whatever the socket does.
import type { LiveUpgrade } from '../shared/api'

/** The id of the one session rule the worker uses (the extension has no other). */
export const liveRuleId = 7101

const firstDelayMs = 2_000
const maxDelayMs = 5 * 60_000
/** How long a socket must have stayed open for the next failure to start the back-off over. */
const steadyMs = 60_000
const openTimeoutMs = 15_000
const keepAliveMs = 25_000
/** A frame is `{"type":"sync"}`; anything bigger isn't one of ours. */
const maxFrameChars = 1024

export type LiveFrame = 'sync' | 'approval'
export type LiveState = 'off' | 'connecting' | 'open'

/** What the manager takes from its surroundings (the background gives the real ones; the tests, fakes). */
export interface LiveDeps {
  /** The upgrade request for the next attempt, or null when the vault doesn't sync with Klavidor Server. */
  upgrade(): Promise<LiveUpgrade | null>
  /** Another device changed the vault: sync now. */
  onSync(): Promise<unknown> | void
  /** Another device asks to sign in: read the requests. */
  onApproval(): Promise<unknown> | void
  /** Whether this browser can set the upgrade's headers (`detect().liveHeaders`). */
  capable(): boolean
  now(): number
  /** Opens the socket; the global `WebSocket` by default. */
  connect?: (url: string) => WebSocket
  /** Starts the idle timer of the worker over. */
  ping?: () => void
}

/** The frame a text is, or null for one this version doesn't know. */
export function parseFrame(text: unknown): LiveFrame | null {
  if (typeof text !== 'string' || text.length > maxFrameChars) return null
  let type: unknown = text.trim()
  if (typeof type === 'string' && type.startsWith('{')) {
    try {
      const json = JSON.parse(type) as unknown
      type = typeof json === 'object' && json !== null ? (json as { type?: unknown }).type : null
    } catch {
      return null
    }
  }
  return type === 'sync' || type === 'approval' ? type : null
}

/** The wait before the next attempt after `failures` failures in a row. */
export function delayAfter(failures: number): number {
  let delay = firstDelayMs
  for (let i = 1; i < failures && delay < maxDelayMs; i += 1) delay *= 2
  return Math.min(delay, maxDelayMs)
}

/** An upgrade is only used for the server's own live route, over `wss`, so a rule can't be made to set a token on another address. */
export function liveAddress(upgrade: LiveUpgrade): URL | null {
  let url: URL
  try {
    url = new URL(upgrade.url)
  } catch {
    return null
  }
  if (url.protocol !== 'wss:' || url.username !== '' || url.password !== '') return null
  if (url.search !== '' || url.hash !== '' || !url.pathname.endsWith('/kem/v1/live')) return null
  const { Authorization: auth, DPoP: proof } = upgrade.headers
  if (typeof auth !== 'string' || !auth.startsWith('DPoP ') || typeof proof !== 'string')
    return null
  if (/[\r\n]/.test(auth) || /[\r\n]/.test(proof)) return null
  return url
}

export class LiveManager {
  private socket: WebSocket | undefined
  private wanted = false
  private connecting = false
  private failures = 0
  private nextAttemptAt = 0
  private openedAt = 0
  private keepAlive: ReturnType<typeof setInterval> | undefined
  private retry: ReturnType<typeof setTimeout> | undefined
  private syncing = false
  private again = false
  /** The attempt that is current: an older one that finishes late is let go. */
  private round = 0

  constructor(private readonly d: LiveDeps) {}

  get state(): LiveState {
    if (this.socket?.readyState === 1) return 'open'
    return this.connecting ? 'connecting' : 'off'
  }

  /** How many failures in a row there have been (0 after a socket stayed open). */
  get failed(): number {
    return this.failures
  }

  /**
   * The vault is open: connects now unless a socket is open or being opened, or the back-off hasn't passed. Safe to call again, which the
   * one-minute alarm does, so a socket the browser took with its worker comes back.
   */
  start(): void {
    this.wanted = true
    if (this.socket !== undefined || this.connecting) return
    if (!this.d.capable()) return
    if (this.d.now() < this.nextAttemptAt) return
    void this.attempt()
  }

  /** The vault locked or sync ended: the socket closes and nothing is tried again. */
  async stop(): Promise<void> {
    this.wanted = false
    this.round += 1
    this.connecting = false
    this.failures = 0
    this.nextAttemptAt = 0
    clearTimeout(this.retry)
    this.retry = undefined
    this.release()
    await this.removeRule()
  }

  private release(): void {
    clearInterval(this.keepAlive)
    this.keepAlive = undefined
    const socket = this.socket
    this.socket = undefined
    if (socket === undefined) return
    socket.onmessage = null
    socket.onclose = null
    socket.onerror = null
    try {
      socket.close()
    } catch {
      // Closed already
    }
  }

  /** The worker started: a rule left by one that stopped, or by a browser that kept it, goes before anything is wanted. */
  async clearStale(): Promise<void> {
    await this.removeRule()
  }

  private async removeRule(): Promise<void> {
    await chrome.declarativeNetRequest
      ?.updateSessionRules({ removeRuleIds: [liveRuleId] })
      .catch(() => undefined)
  }

  /** Puts the rule that sets the headers of this one upgrade. */
  private async setRule(url: URL, upgrade: LiveUpgrade): Promise<void> {
    // The host of the extension's own origin: its id in Chrome, an id made at install in Firefox, where `runtime.id` is no
    // domain at all
    const own = chrome.runtime?.getURL?.('')
    // The browser's own enums are plain strings on the wire
    const rule = {
      id: liveRuleId,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'Authorization', operation: 'set', value: upgrade.headers.Authorization },
          { header: 'DPoP', operation: 'set', value: upgrade.headers.DPoP },
        ],
      },
      condition: {
        urlFilter: `|${url.href}|`,
        resourceTypes: ['websocket'],
        // Only the extension's own requests, never a page's, and only to the server's own host
        tabIds: [-1],
        ...(own === undefined ? {} : { initiatorDomains: [new URL(own).hostname] }),
        requestDomains: [url.hostname],
      },
    } as unknown as chrome.declarativeNetRequest.Rule
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [liveRuleId],
      addRules: [rule],
    })
  }

  private opened(socket: WebSocket): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout')), openTimeoutMs)
      socket.onopen = () => {
        clearTimeout(timer)
        resolve()
      }
      socket.onerror = () => {
        clearTimeout(timer)
        reject(new Error('socket'))
      }
      socket.onclose = () => {
        clearTimeout(timer)
        reject(new Error('closed'))
      }
    })
  }

  private async attempt(): Promise<void> {
    const round = (this.round += 1)
    this.connecting = true
    let socket: WebSocket | undefined
    try {
      const upgrade = await this.d.upgrade()
      if (!this.wanted || round !== this.round) return
      if (upgrade === null) {
        // Not a Klavidor Server vault: nothing to connect to, and no point asking every minute
        this.nextAttemptAt = this.d.now() + maxDelayMs
        return
      }
      const url = liveAddress(upgrade)
      if (url === null) throw new Error('address')
      await this.setRule(url, upgrade)
      socket = this.d.connect === undefined ? new WebSocket(url.href) : this.d.connect(url.href)
      await this.opened(socket)
      if (!this.wanted || round !== this.round) {
        socket.close()
        return
      }
      this.attach(socket, round)
    } catch {
      socket?.close()
      if (round === this.round) this.fail()
    } finally {
      // The upgrade is over, one way or the other: no rule is left that carries a token
      await this.removeRule()
      if (round === this.round) this.connecting = false
    }
  }

  private attach(socket: WebSocket, round: number): void {
    this.socket = socket
    this.openedAt = this.d.now()
    socket.onerror = null
    socket.onmessage = (event) => this.received((event as MessageEvent).data)
    socket.onclose = () => this.dropped(round)
    this.keepAlive = setInterval(() => this.d.ping?.(), keepAliveMs)
    // Whatever happened while no socket was open
    this.nudge('sync')
  }

  private received(data: unknown): void {
    const frame = parseFrame(data)
    if (frame !== null) this.nudge(frame)
  }

  private nudge(frame: LiveFrame): void {
    if (frame === 'approval') {
      void Promise.resolve(this.d.onApproval()).catch(() => undefined)
      return
    }
    // A frame during a run asks for one more after it: the run may have read before the change
    if (this.syncing) {
      this.again = true
      return
    }
    this.syncing = true
    void (async () => {
      try {
        do {
          this.again = false
          await Promise.resolve(this.d.onSync()).catch(() => undefined)
        } while (this.again)
      } finally {
        this.syncing = false
      }
    })()
  }

  /** The open socket ended: the worker's idle timer is left alone, and the next try comes soon when it had been steady. */
  private dropped(round: number): void {
    if (round !== this.round) return
    const steady = this.d.now() - this.openedAt >= steadyMs
    this.release()
    if (steady) this.failures = 0
    this.fail(steady)
  }

  private fail(soon = false): void {
    if (!this.wanted) return
    this.failures += 1
    const wait = soon ? firstDelayMs : delayAfter(this.failures)
    this.nextAttemptAt = this.d.now() + wait
    clearTimeout(this.retry)
    // A worker that is stopped meanwhile loses the timer; the one-minute alarm asks again
    this.retry = setTimeout(() => this.start(), wait)
  }
}
