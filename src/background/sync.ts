// When sync runs (design decision 12): an alarm every five minutes while the vault is unlocked, on
// unlock, ten seconds after a change made in the browser, and Sync now. A problem stops the runs
// that nobody asked for, and puts the warning dot on the toolbar icon.
import type { CoreApi, SyncStatus } from '../shared/api'
import { renameDraft } from '../shared/drafts'
import { approvalsAlarm } from './account'
import type { Toolbar } from './toolbar'

export const syncAlarm = 'kemlock-sync'
export const syncSoonAlarm = 'kemlock-sync-soon'
const dueKey = 'kemlock_sync_due'
const everyMinutes = 5
const afterChangeMs = 10_000
/** With the live socket open the other devices hear of a change at once, so it is not kept waiting: only long enough for several to go together. */
const afterChangeLiveMs = 1_000
/** Problems that may pass by themselves, so the five-minute run tries again; the others wait for the person. */
const passing = new Set(['network', 'server', 'missing'])

/** The live socket (live.ts), which the scheduler starts and stops with the open vault. */
export interface LiveSocketControl {
  start(): void
  stop(): void
  readonly state: 'off' | 'connecting' | 'open'
}

export class SyncScheduler {
  private running: Promise<SyncStatus | null> | undefined
  /** Set by a run asked for while one is under way, to what it was asked with: one more run follows. */
  private again: { asked: boolean; changed: boolean } | undefined
  /** Set by the background: the socket that nudges a sync at once, with the alarms as the floor. */
  live: LiveSocketControl | undefined

  constructor(
    private readonly core: CoreApi,
    private readonly toolbar: Toolbar,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** The vault opened: the five-minute alarm, and a run now (not waited for). */
  async opened(): Promise<void> {
    await chrome.alarms.create(syncAlarm, { periodInMinutes: everyMinutes })
    await chrome.alarms.create(approvalsAlarm, { periodInMinutes: 1 })
    this.live?.start()
    // What a worker stopped midway left, which the core finished on opening
    void this.followRenames()
    void this.run()
  }

  /**
   * The vault is open again after the worker was stopped: the alarms are usually still there. One made again starts its period
   * over, and would never go off with a worker that wakes more often, so only a missing one is made.
   */
  async restored(): Promise<void> {
    for (const [name, periodInMinutes] of [
      [syncAlarm, everyMinutes],
      [approvalsAlarm, 1],
    ] as const) {
      if ((await chrome.alarms.get(name)) === undefined)
        await chrome.alarms.create(name, { periodInMinutes })
    }
    this.live?.start()
    void this.followRenames()
    await this.showIcon()
  }

  /** The vault locked: no sync while it is. */
  async closed(): Promise<void> {
    await chrome.alarms.clear(syncAlarm)
    await chrome.alarms.clear(syncSoonAlarm)
    await chrome.alarms.clear(approvalsAlarm)
    await chrome.storage.session.remove(dueKey)
    this.live?.stop()
  }

  /**
   * Signed in: the first sync runs now. The socket's last try may have been before, when there was no server to connect to, and
   * its next one minutes away, so it starts over.
   */
  async signedIn(): Promise<SyncStatus | null> {
    this.live?.stop()
    this.live?.start()
    return this.run(true)
  }

  /** The browser is online again: sync now, and open the socket without waiting out what it backed off by meanwhile. */
  async online(): Promise<void> {
    if (!(await this.core.state()).unlocked) return
    this.live?.stop()
    this.live?.start()
    await this.run()
  }

  /** Something changed in the browser: sync in ten seconds, or in one while the live socket is open. */
  async changed(): Promise<void> {
    await this.runIn(this.live?.state === 'open' ? afterChangeLiveMs : afterChangeMs)
  }

  private async runIn(wait: number): Promise<void> {
    const due = this.now() + wait
    await chrome.storage.session.set({ [dueKey]: due })
    // A timer for the wait, and an alarm for a worker stopped meanwhile (never sooner than
    // half a minute)
    setTimeout(() => void this.runDue(), wait)
    await chrome.alarms.create(syncSoonAlarm, { when: due })
  }

  async alarm(name: string): Promise<void> {
    if (name === syncAlarm) await this.run()
    else if (name === syncSoonAlarm) await this.runDue()
    // The one-minute alarm also brings back a socket the browser took with a stopped worker
    else if (name === approvalsAlarm) this.live?.start()
  }

  private async runDue(): Promise<void> {
    const due = (await chrome.storage.session.get(dueKey))[dueKey]
    if (typeof due !== 'number' || this.now() < due - 500) return
    await chrome.storage.session.remove(dueKey)
    await chrome.alarms.clear(syncSoonAlarm)
    await this.run(false, true)
  }

  /**
   * One run at a time. `asked` is Sync now (or a sign-in): it runs even after a problem. `changed` is a
   * run that only follows a change, here or on the server: the core leaves out the shared spaces it
   * didn't touch. Null when the vault is locked or sync isn't set up.
   *
   * The run under way may be past what a request made meanwhile is for (a change saved, word of
   * one from the server), so it is followed by one more, and the answer is the last one's.
   */
  run(asked = false, changed = false): Promise<SyncStatus | null> {
    if (this.running !== undefined) {
      this.again = {
        asked: asked || this.again?.asked === true,
        changed: changed && this.again?.changed !== false,
      }
      return this.running
    }
    this.running = this.runUntilDone(asked, changed).finally(() => {
      this.running = undefined
      this.again = undefined
    })
    return this.running
  }

  private async runUntilDone(asked: boolean, changed: boolean): Promise<SyncStatus | null> {
    let status = await this.runOnce(asked, changed)
    while (this.again !== undefined) {
      const next = this.again
      this.again = undefined
      status = await this.runOnce(next.asked, next.changed)
    }
    return status
  }

  /** Waits for the run in progress, if any. */
  async idle(): Promise<void> {
    await this.running?.catch(() => undefined)
  }

  private async runOnce(asked: boolean, changed: boolean): Promise<SyncStatus | null> {
    const state = await this.core.state()
    if (!state.unlocked) return null
    const status = await this.core.syncStatus()
    if (status === null) return null
    if (!asked && status.problem !== undefined && !passing.has(status.problem)) {
      await this.setOpenIcon('sync-stopped')
      return status
    }
    let result: SyncStatus
    try {
      result = await this.core.syncNow({ changed })
    } catch {
      result = { ...status, running: false, problem: 'network' }
    }
    // A run may give an entry a new id
    await this.followRenames()
    await this.setOpenIcon(result.problem === undefined ? 'unlocked' : 'sync-stopped')
    // Not left to the five-minute alarm: what another device just changed would show that much later
    if (result.retryAfter !== undefined && (await this.core.state()).unlocked)
      await this.runIn((result.retryAfter + 1) * 1000)
    // A change none of the shared spaces explained: all of them are read, a moment after they last were
    else if (result.againIn !== undefined && (await this.core.state()).unlocked) {
      // A run that is due sooner finds out itself
      const wait = (result.againIn + 1) * 1000
      const due = (await chrome.storage.session.get(dueKey))[dueKey]
      if (typeof due !== 'number' || due > this.now() + wait) await this.runIn(wait)
    }
    return result
  }

  /** What a form kept of an entry that was given a new id follows it. */
  private async followRenames(): Promise<void> {
    const renamed = await this.core.takeRenamedIds?.().catch(() => undefined)
    for (const [from, to] of Object.entries(renamed ?? {})) await renameDraft(from, to)
  }

  /** The icon for an open vault: with the dot while sync is stopped. */
  async showIcon(): Promise<void> {
    const status = await this.core.syncStatus().catch(() => null)
    await this.setOpenIcon(status?.problem === undefined ? 'unlocked' : 'sync-stopped')
  }

  /** An icon of the open vault, unless it locked while the sync ran: the lock does not wait for a run. */
  private async setOpenIcon(icon: 'unlocked' | 'sync-stopped'): Promise<void> {
    const open = await this.core.state().then(
      (state) => state.unlocked,
      () => false,
    )
    await this.toolbar.setIcon(open ? icon : 'locked')
  }
}
