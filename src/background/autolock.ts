// When the open vault locks by itself (browser-vault spec): after the
// chosen time without Klavidor being used, when the screen locks, and when
// the computer sleeps. Times live in storage.session, so a background that
// the browser stopped and woke again still knows them (design decision 5).

/**
 * The idle times the person can choose, in minutes, then the two that have none: `lockOnRestart` (the vault stays open until the
 * browser closes, which ends the session it is kept in) and `lockNever` (no idle time, and the vault is reopened after a restart too:
 * see `VaultSession.keepOnDisk`).
 */
export const lockOnRestart = 0
export const lockNever = -1
export const idleChoices = [1, 5, 15, 60, 240, 480, lockOnRestart, lockNever] as const
export type IdleMinutes = (typeof idleChoices)[number]

/** How long the vault may sit unused, in milliseconds; infinite for "when the browser restarts" and "never". */
export const idleLimit = (idleMinutes: IdleMinutes): number =>
  idleMinutes > 0 ? idleMinutes * 60_000 : Number.POSITIVE_INFINITY
export const defaultIdleMinutes: IdleMinutes = 5

export interface AutoLockSettings {
  idleMinutes: IdleMinutes
  /** "Lock when the computer sleeps", on by default. */
  lockOnSleep: boolean
}

export const defaultAutoLockSettings: AutoLockSettings = {
  idleMinutes: defaultIdleMinutes,
  lockOnSleep: true,
}

export type LockReason = 'idle' | 'screen' | 'sleep'

/** What the browser gives the auto-lock: a clock, alarms and session storage. */
export interface AutoLockHost {
  now(): number
  /** An alarm at a time, or one each so many minutes. */
  setAlarm(name: string, alarm: { when: number } | { periodInMinutes: number }): Promise<void>
  clearAlarm(name: string): Promise<void>
  readSession(key: string): Promise<unknown>
  writeSession(key: string, value: unknown): Promise<void>
  removeSession(key: string): Promise<void>
  /**
   * Whether the screen is locked, for a browser with no `idle` API to say so (Safari asks the Mac app, src/background/native.ts).
   * Asked at each beat, so the lock follows within a minute.
   */
  screenLocked?(): Promise<boolean>
}

/** The alarm for the idle time, set again on each use. */
export const idleAlarm = 'kemlock-idle'
/** The alarm each minute that notices a sleep: it fires late after one. */
export const beatAlarm = 'kemlock-beat'
const stateKey = 'kemlock_autolock'
const minute = 60_000
/** A beat this late means the computer slept: it is due each minute. */
const sleepGap = 2.5 * minute

interface Times {
  lastUse: number
  lastBeat: number
  idleMinutes?: IdleMinutes
  lockOnSleep?: boolean
}

const isTimes = (value: unknown): value is Times =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Times).lastUse === 'number' &&
  typeof (value as Times).lastBeat === 'number'

export class AutoLock {
  private chain: Promise<unknown> = Promise.resolve()

  constructor(
    private readonly host: AutoLockHost,
    private readonly settings: () => Promise<AutoLockSettings>,
    private readonly lock: (reason: LockReason) => Promise<void>,
  ) {}

  /** Serializes storage read-modify-write operations so concurrent events cannot overwrite each other. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.chain.then(work, work)
    this.chain = next.catch(() => undefined)
    return next
  }

  /** The vault opened: the idle time starts, and the beat. */
  async unlocked(): Promise<void> {
    await this.serial(async () => {
      const now = this.host.now()
      const { idleMinutes, lockOnSleep } = await this.settings()
      await this.host.writeSession(stateKey, {
        lastUse: now,
        lastBeat: now,
        idleMinutes,
        lockOnSleep,
      } satisfies Times)
      await this.host.setAlarm(beatAlarm, { periodInMinutes: 1 })
      await this.setIdle(now + idleLimit(idleMinutes))
    })
  }

  /** The alarm for the idle time, or none when there is no idle time. */
  private async setIdle(when: number): Promise<void> {
    if (Number.isFinite(when)) await this.host.setAlarm(idleAlarm, { when })
    else await this.host.clearAlarm(idleAlarm)
  }

  /**
   * Whether the open vault's session has already expired (idle timeout, sleep gap, or locked screen),
   * checked before restoring a sealed session on service-worker startup or recording a new use.
   */
  async isExpired(): Promise<boolean> {
    return this.serial(async () => {
      const times = await this.times()
      if (times === null) return false
      return (await this.expiredReason(times)) !== null
    })
  }

  /** Klavidor was used (the popup, the menu, a fill): locks if already expired, else starts the idle time over. */
  async used(): Promise<void> {
    const reason = await this.serial(async (): Promise<LockReason | null> => {
      const times = await this.times()
      if (times === null) return null
      const expired = await this.expiredReason(times)
      if (expired !== null) {
        await this.clearState()
        return expired
      }
      const now = this.host.now()
      const { idleMinutes, lockOnSleep } = await this.settings()
      await this.host.writeSession(stateKey, {
        ...times,
        lastUse: now,
        idleMinutes,
        lockOnSleep,
      } satisfies Times)
      await this.setIdle(now + idleLimit(idleMinutes))
      return null
    })
    if (reason !== null) await this.lock(reason)
  }

  /** The vault locked, by itself or not: nothing more to watch. */
  async locked(): Promise<void> {
    await this.serial(() => this.clearState())
  }

  /** An alarm went off. */
  async alarm(name: string): Promise<void> {
    const reason = await this.serial(async (): Promise<LockReason | null> => {
      const times = await this.times()
      if (times === null) return null
      const now = this.host.now()
      const { idleMinutes, lockOnSleep } = await this.settings()
      if (name === beatAlarm) {
        if (lockOnSleep && now - times.lastBeat > sleepGap) {
          await this.clearState()
          return 'sleep'
        }
        if (lockOnSleep && (await this.screenIsLocked())) {
          await this.clearState()
          return 'screen'
        }
        await this.host.writeSession(stateKey, {
          ...times,
          lastBeat: now,
          idleMinutes,
          lockOnSleep,
        } satisfies Times)
      }
      if (now - times.lastUse >= idleLimit(idleMinutes)) {
        await this.clearState()
        return 'idle'
      }
      if (name === idleAlarm) await this.setIdle(times.lastUse + idleLimit(idleMinutes))
      return null
    })
    if (reason !== null) await this.lock(reason)
  }

  /** The system's idle state changed: `locked` is a locked screen. */
  async idleState(state: string): Promise<void> {
    const shouldLock = await this.serial(async () => {
      if (state !== 'locked' || (await this.times()) === null) return false
      if (!(await this.settings()).lockOnSleep) return false
      await this.clearState()
      return true
    })
    if (shouldLock) await this.lock('screen')
  }

  private async expiredReason(times: Times): Promise<LockReason | null> {
    const now = this.host.now()
    let idleMinutes = times.idleMinutes
    let lockOnSleep = times.lockOnSleep
    if (idleMinutes === undefined || lockOnSleep === undefined) {
      const current = await this.settings()
      idleMinutes ??= current.idleMinutes
      lockOnSleep ??= current.lockOnSleep
    }
    if (lockOnSleep && now - times.lastBeat > sleepGap) return 'sleep'
    if (lockOnSleep && (await this.screenIsLocked())) return 'screen'
    if (now - times.lastUse >= idleLimit(idleMinutes)) return 'idle'
    return null
  }

  private async clearState(): Promise<void> {
    await this.host.clearAlarm(idleAlarm)
    await this.host.clearAlarm(beatAlarm)
    await this.host.removeSession(stateKey)
  }

  /** The host's word that the screen is locked; no word, or a host that fails, is no. */
  private async screenIsLocked(): Promise<boolean> {
    try {
      return (await this.host.screenLocked?.()) === true
    } catch {
      return false
    }
  }

  private async times(): Promise<Times | null> {
    const value = await this.host.readSession(stateKey)
    return isTimes(value) ? value : null
  }
}

/** The browser's alarms and session storage, for the auto-lock. */
export const chromeAutoLockHost: AutoLockHost = {
  now: () => Date.now(),
  setAlarm: (name, alarm) => chrome.alarms.create(name, alarm),
  clearAlarm: async (name) => {
    await chrome.alarms.clear(name)
  },
  readSession: async (key) => (await chrome.storage.session.get(key))[key],
  writeSession: (key, value) => chrome.storage.session.set({ [key]: value }),
  removeSession: (key) => chrome.storage.session.remove(key),
}

/**
 * Hands the browser's alarms and idle changes to [autoLock]. The listeners
 * are added at the background's start, as a woken service worker must.
 */
export function listenForAutoLock(autoLock: AutoLock): void {
  chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === idleAlarm || alarm.name === beatAlarm) void autoLock.alarm(alarm.name)
  })
  chrome.idle.onStateChanged.addListener((state) => void autoLock.idleState(state))
}
