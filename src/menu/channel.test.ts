// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { beginPassive, endPassive, mayFocus } from './passive'
import { connect, parseHash, type Channel, type Init } from './channel'

const nonce = '0123456789abcdef0123456789abcdef'
const later = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms))

describe('parseHash', () => {
  it('reads the mode and the secret the content script put in the address', () => {
    expect(parseHash(`#menu.${nonce}`)).toEqual({ mode: 'menu', nonce })
    expect(parseHash(`#save.${nonce}`)).toEqual({ mode: 'save', nonce })
    expect(parseHash(`#passkey.${nonce}`)).toEqual({ mode: 'passkey', nonce })
  })

  it('refuses an address without them: a page framing the menu on its own gets nothing', () => {
    expect(parseHash('')).toBeNull()
    expect(parseHash('#menu')).toBeNull()
    expect(parseHash(`#other.${nonce}`)).toBeNull()
    expect(parseHash('#menu.short')).toBeNull()
  })
})

describe('connect', () => {
  const toClose: MessagePort[] = []
  afterEach(() => {
    for (const port of toClose.splice(0)) port.close()
  })

  /** A window that only hears messages, and the content script's end of the port. */
  function setup(trusted?: (event: Event) => boolean) {
    const listeners = new Set<(event: MessageEvent) => void>()
    const win = {
      document,
      addEventListener: (_type: string, listener: (event: MessageEvent) => void) =>
        listeners.add(listener),
      removeEventListener: (_type: string, listener: (event: MessageEvent) => void) =>
        listeners.delete(listener),
    }
    const { port1, port2 } = new MessageChannel()
    toClose.push(port1, port2)
    const clock = { now: 0 }
    const connected = connect(nonce, win as unknown as Window, () => clock.now, trusted)
    const deliver = (data: unknown, ports: MessagePort[]) =>
      listeners.forEach((listener) => listener({ data, ports } as unknown as MessageEvent))
    return { port1, port2, clock, connected, deliver, listeners }
  }

  const initMessage = {
    kind: 'init',
    mode: 'menu',
    tabId: 4,
    frameId: 2,
    fieldId: 'f1',
    siteRules: 'maxlength: 16',
  }

  async function opened(): Promise<ReturnType<typeof setup> & { channel: Channel; init: Init }> {
    const parts = setup()
    parts.deliver({ kemlock: 'port', nonce }, [parts.port2])
    parts.port1.postMessage(initMessage)
    const { channel, init } = await parts.connected
    return { ...parts, channel, init }
  }

  it('gives the passkey card its secret, and only as text', async () => {
    for (const [token, expected] of [
      ['abc123', 'abc123'],
      [7, undefined],
      [undefined, undefined],
    ] as const) {
      const parts = setup()
      parts.deliver({ kemlock: 'port', nonce }, [parts.port2])
      parts.port1.postMessage({ ...initMessage, mode: 'passkey', token })
      const { init } = await parts.connected
      expect(init.mode).toBe('passkey')
      expect(init.token).toBe(expected)
    }
  })

  it('tells the menu it opened by itself only on a plain yes', async () => {
    for (const [auto, expected] of [
      [true, true],
      ['yes', undefined],
      [undefined, undefined],
    ] as const) {
      const parts = setup()
      parts.deliver({ kemlock: 'port', nonce }, [parts.port2])
      parts.port1.postMessage({ ...initMessage, auto })
      const { init } = await parts.connected
      expect(init.auto).toBe(expected)
    }
  })

  it('takes the port only with the secret from the address', async () => {
    const parts = setup()
    parts.deliver({ kemlock: 'port', nonce: 'f'.repeat(32) }, [parts.port2])
    parts.deliver({ kemlock: 'port', nonce }, [])
    parts.deliver('hello', [])
    expect(parts.listeners.size).toBe(1)
    parts.deliver({ kemlock: 'port', nonce }, [parts.port2])
    expect(parts.listeners.size).toBe(0)
    parts.port1.postMessage(initMessage)
    const { init } = await parts.connected
    expect(init).toEqual({
      mode: 'menu',
      tabId: 4,
      frameId: 2,
      fieldId: 'f1',
      siteRules: 'maxlength: 16',
    })
  })

  it('ignores input until the content script says the menu is in plain view for half a second', async () => {
    const { channel, port1, clock } = await opened()
    expect(await channel.permit(10, 10)).toEqual({ ok: false, why: 'silent' })
    port1.onmessage = (event) => {
      const data = event.data as { kind: string; id: number }
      if (data.kind === 'check') port1.postMessage({ kind: 'checked', id: data.id, ok: true })
    }
    port1.postMessage({ kind: 'state', plain: true, signature: '1,1,320,200' })
    await later()
    clock.now = 100
    expect(await channel.permit(10, 10)).toEqual({ ok: false, why: 'wait' })
    clock.now = 600
    expect(await channel.permit(10, 10)).toEqual({ ok: true })
  })

  describe('a menu that opened by itself (KB-3)', () => {
    const moveTo = (x: number) =>
      document.dispatchEvent(
        new MouseEvent('pointermove', { screenX: x, screenY: 5, bubbles: true }),
      )

    async function auto() {
      const parts = setup(() => true)
      parts.deliver({ kemlock: 'port', nonce }, [parts.port2])
      parts.port1.postMessage({ ...initMessage, auto: true })
      const { channel } = await parts.connected
      const heard: { kind: string }[] = []
      parts.port1.onmessage = (event) => {
        const data = event.data as { kind: string; id: number }
        heard.push(data)
        if (data.kind === 'check')
          parts.port1.postMessage({ kind: 'checked', id: data.id, ok: true })
      }
      const plain = async (at: number) => {
        parts.clock.now = at
        parts.port1.postMessage({ kind: 'state', plain: true, signature: 'a' })
        await later()
      }
      return { ...parts, channel, heard, plain }
    }

    it('takes a click only after the pointer went somewhere over it and a second in plain view', async () => {
      const { channel, plain } = await auto()
      await plain(0)
      await plain(600)
      expect(await channel.permit(10, 10)).toEqual({ ok: false, why: 'wait' })
      // The pointer the browser reports again where the menu appeared under it moves nothing
      moveTo(5)
      moveTo(5)
      await plain(1400)
      expect(await channel.permit(10, 10)).toEqual({ ok: false, why: 'wait' })
      moveTo(5 + 10)
      await plain(1500)
      expect(await channel.permit(10, 10)).toEqual({ ok: true })
    })

    it('takes the tap of a finger once the menu was in plain view for a second, though no move came before it', async () => {
      const { channel, plain } = await auto()
      const tap = () =>
        document.dispatchEvent(
          Object.assign(new Event('pointerdown', { bubbles: true }), { pointerType: 'touch' }),
        )
      await plain(0)
      await plain(500)
      tap()
      await plain(1500)
      expect(await channel.permit(10, 10)).toEqual({ ok: false, why: 'wait' })
    })

    it('counts a tap that came after the second', async () => {
      const { channel, plain } = await auto()
      const tap = () =>
        document.dispatchEvent(
          Object.assign(new Event('pointerdown', { bubbles: true }), { pointerType: 'touch' }),
        )
      await plain(0)
      await plain(1100)
      tap()
      await plain(1200)
      expect(await channel.permit(10, 10)).toEqual({ ok: true })
    })

    it('keeps the card at one size until the person is in', async () => {
      const { port1 } = await auto()
      const root = document.documentElement
      expect(root.classList.contains('waiting')).toBe(true)
      expect(port1).toBeDefined()
      document.dispatchEvent(new Event('keydown', { bubbles: true }))
      expect(root.classList.contains('waiting')).toBe(false)
    })

    it('takes a key after half a second, as the person had to move into the menu to have the focus in it', async () => {
      const { channel, plain } = await auto()
      await plain(0)
      await plain(600)
      expect(await channel.permit(null, null)).toEqual({ ok: true })
    })

    it('tells the frame when the person came in', async () => {
      const { heard } = await auto()
      moveTo(5)
      expect(heard.filter((m) => m.kind === 'moved')).toHaveLength(0)
      document.dispatchEvent(new Event('keydown', { bubbles: true }))
      await later()
      expect(heard.filter((m) => m.kind === 'moved')).toHaveLength(1)
    })

    it('tells the frame once, however many moves, presses and keys follow, and the gate still counts the travel', async () => {
      const { channel, heard, plain } = await auto()
      await plain(0)
      document.dispatchEvent(new Event('keydown', { bubbles: true }))
      moveTo(5)
      moveTo(20)
      moveTo(40)
      document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      await later()
      expect(heard.filter((m) => m.kind === 'moved')).toHaveLength(1)
      // The first message says nothing of the pointer's travel: the gate still wants the four pixels
      await plain(1500)
      expect(await channel.permit(10, 10)).toEqual({ ok: true })
    })

    it('does not count a pointer that stays within four pixels, though it was told once', async () => {
      const { channel, heard, plain } = await auto()
      await plain(0)
      document.dispatchEvent(new Event('keydown', { bubbles: true }))
      await plain(1500)
      await later()
      expect(heard.filter((m) => m.kind === 'moved')).toHaveLength(1)
      moveTo(5)
      moveTo(7)
      await plain(1600)
      expect(await channel.permit(10, 10)).toEqual({ ok: false, why: 'wait' })
    })

    it('hears nothing a page makes up', async () => {
      const parts = setup()
      parts.deliver({ kemlock: 'port', nonce }, [parts.port2])
      parts.port1.postMessage({ ...initMessage, auto: true })
      await parts.connected
      const heard: { kind: string }[] = []
      parts.port1.onmessage = (event) => heard.push(event.data as { kind: string })
      moveTo(5)
      moveTo(50)
      document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      await later()
      expect(heard).toEqual([])
    })
  })

  it('asks a menu the person asked for for half a second only, with no move needed', async () => {
    const { channel, port1, clock } = await opened()
    port1.onmessage = (event) => {
      const data = event.data as { kind: string; id: number }
      if (data.kind === 'check') port1.postMessage({ kind: 'checked', id: data.id, ok: true })
    }
    port1.postMessage({ kind: 'state', plain: true, signature: 'a' })
    await later()
    clock.now = 600
    expect(await channel.permit(10, 10)).toEqual({ ok: true })
  })

  it('asks the content script to check the click, and takes its no', async () => {
    const { channel, port1, clock } = await opened()
    const asked: unknown[] = []
    port1.onmessage = (event) => {
      const data = event.data as { kind: string; id: number }
      if (data.kind !== 'check') return
      asked.push(data)
      port1.postMessage({ kind: 'checked', id: data.id, ok: false, why: 'covered' })
    }
    port1.postMessage({ kind: 'state', plain: true, signature: 'a' })
    await later()
    clock.now = 600
    expect(await channel.permit(12, 34)).toEqual({ ok: false, why: 'covered' })
    expect(asked).toEqual([{ kind: 'check', id: 1, x: 12, y: 34 }])
  })

  it('does not ask while the content script says the menu is faded', async () => {
    const { channel, port1, clock } = await opened()
    let asked = 0
    port1.onmessage = () => asked++
    port1.postMessage({ kind: 'state', plain: false, why: 'faded', signature: 'a' })
    await later()
    clock.now = 600
    expect(await channel.permit(10, 10)).toEqual({ ok: false, why: 'faded' })
    expect(asked).toBe(0)
  })

  it('reports its height and closing to the content script', async () => {
    const { channel, port1 } = await opened()
    const heard: unknown[] = []
    port1.onmessage = (event) => heard.push(event.data)
    channel.size(180)
    channel.close(true)
    await later()
    expect(heard).toEqual([
      { kind: 'size', height: 180 },
      { kind: 'close', refocus: true },
    ])
  })

  it('says a close followed a pick only when it did', async () => {
    const { channel, port1 } = await opened()
    const heard: unknown[] = []
    port1.onmessage = (event) => heard.push(event.data)
    channel.close(true, true)
    channel.close(true, false)
    await later()
    expect(heard).toEqual([
      { kind: 'close', refocus: true, picked: true },
      { kind: 'close', refocus: true },
    ])
  })

  it('takes the focus when told the person moved into a menu that opened without it', async () => {
    const { port1 } = await opened()
    document.body.innerHTML = '<button data-row>One</button><button data-row>Two</button>'
    beginPassive()
    port1.postMessage({ kind: 'focus' })
    await later()
    expect(mayFocus()).toBe(true)
    expect(document.activeElement).toBe(document.querySelector('[data-row]'))
    endPassive()
  })
})
