import { describe, expect, it, vi } from 'vitest'
import { setupKeepAlivePort } from '../shared/setup-port'
import { acceptSetupPort } from './setup-port'
import type { Identity } from './senders'

const self: Identity = { id: 'abc', origins: ['chrome-extension://abc'] }

const port = (name: string, path: string) =>
  ({
    name,
    sender: { id: 'abc', url: `chrome-extension://abc${path}` },
    disconnect: vi.fn(),
    onMessage: { addListener: vi.fn() },
    onDisconnect: { addListener: vi.fn() },
  }) as unknown as chrome.runtime.Port

const letGo = (held: chrome.runtime.Port): void =>
  vi.mocked(held.onDisconnect.addListener).mock.calls[0]?.[0](held)

describe('the port that keeps a waiting sign-in', () => {
  it('is held for the setup page', () => {
    const held = port(setupKeepAlivePort, '/src/setup/index.html')
    acceptSetupPort(held, self, vi.fn())
    expect(held.disconnect).not.toHaveBeenCalled()
    expect(held.onMessage.addListener).toHaveBeenCalled()
    letGo(held)
  })

  it('says the sign-in is abandoned once the last setup page lets go', () => {
    const abandoned = vi.fn()
    const first = port(setupKeepAlivePort, '/src/setup/index.html')
    const second = port(setupKeepAlivePort, '/src/setup/index.html')
    acceptSetupPort(first, self, abandoned)
    acceptSetupPort(second, self, abandoned)
    letGo(first)
    expect(abandoned).not.toHaveBeenCalled()
    letGo(second)
    expect(abandoned).toHaveBeenCalledOnce()
  })

  it('is refused to any other page or name', () => {
    for (const other of [
      port(setupKeepAlivePort, '/src/popup/index.html'),
      port('other', '/src/setup/index.html'),
    ]) {
      acceptSetupPort(other, self, vi.fn())
      expect(other.disconnect).toHaveBeenCalled()
    }
  })
})
