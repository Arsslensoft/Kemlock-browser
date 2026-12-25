import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { keepDraft, readDraft } from '../shared/drafts'
import { FakeCore } from './core/fake'
import { approvalsAlarm } from './account'
import { SyncScheduler, syncAlarm, syncSoonAlarm } from './sync'
import { installChromeMock, type ChromeMock } from './test/chrome-mock'
import { useClock } from './test/harness'
import { Toolbar } from './toolbar'

let mock: ChromeMock
let core: FakeCore
let sync: SyncScheduler
const syncRuns = () => core.calls.filter((call) => call === 'syncNow').length

beforeEach(async () => {
  mock = installChromeMock()
  useClock()
  core = new FakeCore({ sample: true })
  await core.unlock('correct horse')
  await core.signInKemlock({ server: 'https://k.example', email: 'a@b.c', password: 'p' })
  sync = new SyncScheduler(core, new Toolbar())
})
afterEach(() => {
  vi.useRealTimers()
  mock.uninstall()
})

describe('SyncScheduler', () => {
  it('moves a form kept under an old id when the vault opens again after the worker stopped', async () => {
    await keepDraft({ form: 'login', id: 'l1', values: { name: 'Orbit' } })
    Object.assign(core, { takeRenamedIds: async () => ({ l1: 'l9' }) })
    await sync.restored()
    await vi.waitFor(async () => expect(await readDraft()).toMatchObject({ id: 'l9' }))
  })

  it('syncs on opening and every five minutes while unlocked, and not once locked', async () => {
    await sync.opened()
    await sync.idle()
    expect(syncRuns()).toBe(1)
    expect(mock.alarms.get(syncAlarm)).toEqual({ periodInMinutes: 5 })
    await sync.alarm(syncAlarm)
    expect(syncRuns()).toBe(2)
    await core.lock()
    await sync.closed()
    expect(mock.alarms.has(syncAlarm)).toBe(false)
    await sync.alarm(syncAlarm)
    expect(syncRuns()).toBe(2)
  })

  it('syncs ten seconds after a change, once for several', async () => {
    await sync.changed()
    await vi.advanceTimersByTimeAsync(4_000)
    await sync.changed()
    await vi.advanceTimersByTimeAsync(9_000)
    expect(syncRuns()).toBe(0)
    await vi.advanceTimersByTimeAsync(2_000)
    await sync.idle()
    expect(syncRuns()).toBe(1)
    // The first change's timer finds nothing due any more
    await vi.advanceTimersByTimeAsync(10_000)
    expect(syncRuns()).toBe(1)
    expect(mock.alarms.has(syncSoonAlarm)).toBe(false)
  })

  it('syncs again once the wait is over when the server refused one request too many', async () => {
    const real = core.syncNow.bind(core)
    core.syncNow = async () => ({ ...(await real()), problem: 'server', retryAfter: 20 })
    await sync.alarm(syncAlarm)
    expect(syncRuns()).toBe(1)
    core.syncNow = real
    await vi.advanceTimersByTimeAsync(20_000)
    expect(syncRuns()).toBe(1)
    await vi.advanceTimersByTimeAsync(1_500)
    await sync.idle()
    expect(syncRuns()).toBe(2)
    // It went through: nothing is left to wait for
    await vi.advanceTimersByTimeAsync(60_000)
    expect(syncRuns()).toBe(2)
    expect(mock.alarms.has(syncSoonAlarm)).toBe(false)
  })

  it('syncs a second after a change while the live socket is open', async () => {
    sync.live = { start: vi.fn(), stop: vi.fn(), state: 'open' }
    await sync.changed()
    await vi.advanceTimersByTimeAsync(900)
    expect(syncRuns()).toBe(0)
    await vi.advanceTimersByTimeAsync(200)
    await sync.idle()
    expect(syncRuns()).toBe(1)
  })

  it('syncs and starts the live socket over when the browser is online again, unless the vault is locked', async () => {
    const live = { start: vi.fn(), stop: vi.fn(), state: 'off' as const }
    sync.live = live
    await sync.online()
    expect([live.stop.mock.calls.length, live.start.mock.calls.length, syncRuns()]).toEqual([
      1, 1, 1,
    ])
    await core.lock()
    await sync.online()
    expect([live.start.mock.calls.length, syncRuns()]).toEqual([1, 1])
  })

  it('starts the live socket over after a sign-in, and syncs', async () => {
    const said: string[] = []
    sync.live = {
      start: () => void said.push('start'),
      stop: () => void said.push('stop'),
      state: 'off',
    }
    await sync.signedIn()
    expect(said).toEqual(['stop', 'start'])
    expect(syncRuns()).toBe(1)
  })

  it('runs once more for what was asked while a run was under way', async () => {
    const syncNow = core.syncNow.bind(core)
    let finish = () => {}
    const held = new Promise<void>((resolve) => {
      finish = resolve
    })
    core.syncNow = async () => {
      const status = await syncNow()
      await held
      return status
    }
    const first = sync.run()
    await vi.advanceTimersByTimeAsync(0)
    expect(syncRuns()).toBe(1)
    // A change saved during the run, and Sync now pressed: one more run for both
    await sync.changed()
    await vi.advanceTimersByTimeAsync(11_000)
    const second = sync.run(true)
    finish()
    await Promise.all([first, second])
    expect(syncRuns()).toBe(2)
  })

  it('says to the core whether a run only follows a change', async () => {
    const asked: unknown[] = []
    const syncNow = core.syncNow.bind(core)
    let finish = () => {}
    let held: Promise<void> | undefined
    core.syncNow = async (args?: { changed?: boolean }) => {
      asked.push(args?.changed)
      const status = await syncNow()
      await held
      return status
    }
    await sync.changed()
    await vi.advanceTimersByTimeAsync(11_000)
    await sync.run(false, true)
    await sync.alarm(syncAlarm)
    await sync.run(true)
    expect(asked).toEqual([true, true, false, false])

    // Sync now pressed beside a change, while a run is under way: the run after it is not one for a change alone
    asked.length = 0
    held = new Promise<void>((resolve) => {
      finish = resolve
    })
    const first = sync.run(false, true)
    await vi.advanceTimersByTimeAsync(0)
    void sync.run(true)
    void sync.run(false, true)
    held = undefined
    finish()
    await first
    expect(asked).toEqual([true, false])
  })

  it('runs again when the core owes a run that reads every shared space', async () => {
    const real = core.syncNow.bind(core)
    core.syncNow = async () => ({ ...(await real()), againIn: 20 })
    await sync.run(false, true)
    core.syncNow = real
    await vi.advanceTimersByTimeAsync(19_000)
    expect(syncRuns()).toBe(1)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(syncRuns()).toBe(2)
  })

  it('does not wait for a run due later than the one the core owes', async () => {
    const real = core.syncNow.bind(core)
    core.syncNow = async () => ({ ...(await real()), retryAfter: 120 })
    await sync.run(false, true)
    core.syncNow = async () => ({ ...(await real()), againIn: 20 })
    await sync.run(false, true)
    core.syncNow = real
    expect(syncRuns()).toBe(2)
    await vi.advanceTimersByTimeAsync(22_000)
    expect(syncRuns()).toBe(3)
  })

  it('syncs from the alarm when the timer was lost with a stopped worker', async () => {
    await sync.changed()
    vi.setSystemTime(Date.now() + 31_000)
    await new SyncScheduler(core, new Toolbar()).alarm(syncSoonAlarm)
    expect(syncRuns()).toBe(1)
  })

  it('puts the warning dot on the icon while stopped, and takes it off', async () => {
    core.syncProblem = 'sessionEnded'
    await sync.run(true)
    expect(mock.icons.at(-1)).toBe('icons/sync-stopped-16.png')
    core.syncProblem = undefined
    await sync.run(true)
    expect(mock.icons.at(-1)).toBe('icons/unlocked-16.png')
  })

  it('does not go on by itself after a problem that needs the person, but Sync now does', async () => {
    core.syncProblem = 'sessionEnded'
    await sync.run(true)
    core.syncProblem = undefined
    const before = syncRuns()
    await sync.alarm(syncAlarm)
    expect(syncRuns()).toBe(before)
    await sync.run(true)
    expect(syncRuns()).toBe(before + 1)
  })

  it('tries again by itself after a network problem', async () => {
    const real = core.syncNow.bind(core)
    core.syncNow = async () => {
      throw new Error('offline')
    }
    expect(await sync.run(true)).toMatchObject({ problem: 'network' })
    core.syncNow = real
    await sync.run(true)
    expect((await core.syncStatus())?.problem).toBeUndefined()
  })

  it('makes only the alarms that are missing when the vault is restored', async () => {
    const kept = { when: 1 }
    mock.alarms.set(syncAlarm, kept)
    await sync.restored()
    expect(mock.alarms.get(syncAlarm)).toBe(kept)
    expect(mock.alarms.get(approvalsAlarm)).toEqual({ periodInMinutes: 1 })
  })

  it('looks for a missing sync file again at the next run', async () => {
    core.syncProblem = 'missing'
    await sync.alarm(syncAlarm)
    await sync.alarm(syncAlarm)
    expect(syncRuns()).toBe(2)
  })

  it('runs one at a time, and not at all when locked or not set up', async () => {
    const first = sync.run()
    expect(sync.run()).toBe(first)
    await first
    await core.signOut()
    expect(await sync.run(true)).toBeNull()
    await core.lock()
    expect(await sync.run(true)).toBeNull()
  })
})

describe('SyncScheduler with the live socket', () => {
  const socket = () => {
    const calls: string[] = []
    return {
      calls,
      start: () => calls.push('start'),
      stop: () => void calls.push('stop'),
      state: 'off' as const,
    }
  }

  it('starts it when the vault opens or is restored, and stops it when it locks', async () => {
    const live = socket()
    sync.live = live
    await sync.opened()
    await sync.restored()
    expect(live.calls).toEqual(['start', 'start'])
    await sync.closed()
    expect(live.calls).toEqual(['start', 'start', 'stop'])
  })

  it('asks it to start again on the one-minute alarm, and not on the five-minute one', async () => {
    const live = socket()
    sync.live = live
    await sync.alarm(approvalsAlarm)
    expect(live.calls).toEqual(['start'])
    await sync.alarm(syncAlarm)
    expect(live.calls).toEqual(['start'])
  })

  it('still polls on the five-minute alarm with no socket', async () => {
    await sync.alarm(syncAlarm)
    expect(syncRuns()).toBe(1)
  })
})
