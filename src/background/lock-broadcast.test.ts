import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lockedMessage, lockWatchPort, unlockedMessage } from '../shared/vault-lock'
import {
  content,
  harness,
  menuFrame,
  popup,
  self,
  setup,
  useClock,
  type Harness,
} from './test/harness'
import { acceptLockWatchPort } from './vault'

let h: Harness
beforeEach(async () => {
  useClock()
  h = await harness({ unlocked: true })
})
afterEach(() => {
  vi.useRealTimers()
  h.done()
})

describe('telling the pages the vault locked', () => {
  it('broadcasts it when the vault locks, so a page wipes what it holds', async () => {
    h.mock.runtimeMessages.length = 0
    await h.ok({ kind: 'lock' })
    expect(h.mock.runtimeMessages).toContainEqual(lockedMessage)
    expect(h.mock.runtimeMessages.filter((m) => 'kemlock' in (m as object))).toHaveLength(1)
  })

  it('broadcasts it when the vault is removed from the browser', async () => {
    h.mock.runtimeMessages.length = 0
    await h.ok({ kind: 'removeVault' })
    expect(h.mock.runtimeMessages).toContainEqual(lockedMessage)
  })

  it('says nothing while the vault stays open', async () => {
    expect(h.mock.runtimeMessages).not.toContainEqual(lockedMessage)
  })

  it('broadcasts unlocked when the vault opens so pages re-attach their watch port', async () => {
    await h.ok({ kind: 'lock' })
    h.mock.runtimeMessages.length = 0
    await h.ok({ kind: 'unlock', password: 'correct horse' })
    expect(h.mock.runtimeMessages).toContainEqual(unlockedMessage)
  })
})

describe('the lock-watch port', () => {
  const portFrom = (sender: chrome.runtime.MessageSender | undefined, name = lockWatchPort) => {
    const listeners: (() => void)[] = []
    return {
      port: {
        name,
        sender,
        disconnect: vi.fn(),
        onMessage: { addListener: (listener: () => void) => listeners.push(listener) },
      } as unknown as chrome.runtime.Port,
      listeners,
    }
  }

  it('is kept for extension pages so a worker restart prompts a lock re-check (B-1)', () => {
    const keysPage = {
      id: 'kemlockid',
      url: 'chrome-extension://kemlockid/src/keys/index.html',
      origin: 'chrome-extension://kemlockid',
    }
    for (const sender of [popup, setup, keysPage]) {
      const { port, listeners } = portFrom(sender)
      acceptLockWatchPort(port, self)
      expect(port.disconnect).not.toHaveBeenCalled()
      expect(listeners).toHaveLength(1)
    }
  })

  it('is closed for menu, offscreen, web pages, another port name, no sender, or another extension (B-1)', () => {
    const offscreen = {
      id: 'kemlockid',
      url: 'chrome-extension://kemlockid/src/offscreen/index.html',
      origin: 'chrome-extension://kemlockid',
    }
    for (const sender of [menuFrame, offscreen, content('https://evil.example/'), undefined]) {
      const { port, listeners } = portFrom(sender)
      acceptLockWatchPort(port, self)
      expect(port.disconnect).toHaveBeenCalledTimes(1)
      expect(listeners).toHaveLength(0)
    }
    const wrongName = portFrom(popup, 'something-else')
    acceptLockWatchPort(wrongName.port, self)
    expect(wrongName.port.disconnect).toHaveBeenCalledTimes(1)
    const otherExt = portFrom({ ...popup, id: 'another-extension' })
    acceptLockWatchPort(otherExt.port, self)
    expect(otherExt.port.disconnect).toHaveBeenCalledTimes(1)
  })
})
