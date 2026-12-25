// Klavidor Server's live socket, `/kem/v1/live` (docs/plans/add-browser-account.md): while the vault is open the server tells the
// browser at once that another device changed the vault, so a sync runs without waiting for the five-minute alarm. A frame carries only
// its type (`sync`, or `approval` for a device asking to sign in), never what changed.
//
// A `WebSocket` can't set headers, and no `declarativeNetRequest` rule reaches one that a service worker opens (Chrome 160), so the
// access token and the DPoP proof go as subprotocols, which the server (0.5.1 and later) reads as the `Authorization` and `DPoP`
// headers. An older one refuses the upgrade, and the alarms do the work. The core makes the token and the proof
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

const firstDelayMs = 2_000
const maxDelayMs = 5 * 60_000
/** The failure in a row at which a sync runs once: only a sync finds out that the server is down, and moves to the vault's next one. */
const syncAtFailure = 2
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
  /** Whether this browser has a `WebSocket` and the core can make the upgrade. */
  capable(): boolean
  now(): number
  /** Opens the socket; the global `WebSocket` by default. */
  connect?: (url: string, protocols: string[]) => WebSocket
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

/** The token and the proof as the subprotocols the server reads them from, or null for ones that can't be written as such. */
export function liveProtocols(upgrade: LiveUpgrade): string[] | null {
  const access = /^DPoP ([\w.~+-]+)$/.exec(upgrade.headers.Authorization)?.[1]
  const proof = /^[\w.-]+$/.exec(upgrade.headers.DPoP)?.[0]
  if (access === undefined || proof === undefined) return null
  return ['kemlock-live', `kemlock-access.${access}`, `kemlock-proof.${proof}`]
}

/** An upgrade is only used for the server's own live route, over `wss`, so a token is never offered to another address. */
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
  stop(): void {
    this.wanted = false
    this.round += 1
    this.connecting = false
    this.failures = 0
    this.nextAttemptAt = 0
    clearTimeout(this.retry)
    this.retry = undefined
    this.release()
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
      const protocols = liveProtocols(upgrade)
      if (url === null || protocols === null) throw new Error('address')
      socket =
        this.d.connect === undefined
          ? new WebSocket(url.href, protocols)
          : this.d.connect(url.href, protocols)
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
    if (this.failures === syncAtFailure) this.nudge('sync')
    const wait = soon ? firstDelayMs : delayAfter(this.failures)
    this.nextAttemptAt = this.d.now() + wait
    clearTimeout(this.retry)
    // A worker that is stopped meanwhile loses the timer; the one-minute alarm asks again
    this.retry = setTimeout(() => this.start(), wait)
  }
}
