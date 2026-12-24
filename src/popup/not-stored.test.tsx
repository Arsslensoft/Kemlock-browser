// @vitest-environment jsdom
// A save the browser didn't store (a full disk) leaves the change in the vault: the form that made it must not stay to make it again.
import { h } from 'preact'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ToastProvider } from '../shared/ui/components'
import { App } from './app'
import {
  background,
  button,
  change,
  click,
  input,
  installChrome,
  message,
  mount,
  submit,
  text,
  unlockedHandlers,
  unmountAll,
  vaultState,
} from './testing'

/** `ask` as it is, over a background answering in the extension's `Answer` shape. */
function answerMessages(): void {
  const runtime = chrome.runtime as unknown as {
    sendMessage: (sent: { kind: string }) => Promise<unknown>
  }
  runtime.sendMessage = async ({ kind, ...args }) => {
    try {
      return { ok: true, value: await background.ask(kind, args) }
    } catch (error) {
      return { ok: false, error: (error as Error).message }
    }
  }
}

beforeEach(() => {
  installChrome()
  answerMessages()
  background.reset()
})

afterEach(() => {
  unmountAll()
})

describe('a save the browser did not store', () => {
  it('closes the form, so it can not add the item twice, and says why on Home', async () => {
    let refused = false
    background.reset({
      ...unlockedHandlers(),
      popup: () => ({ state: vaultState(refused ? { storageFailed: true } : {}) }),
      saveLogin: () => {
        refused = true
        throw new Error('notStored')
      },
    })
    const root = await mount(h(ToastProvider, null, h(App, null)))
    await click(button(root, 'New item'))
    await click(button(root, message('en', 'extras_kind_login')))
    await change(input(root, 'Username or email'), 'sam')
    await change(input(root, 'Password'), 'p4ss')
    await submit(root.querySelector('form'))

    expect(background.of('saveLogin')).toHaveLength(1)
    expect(root.querySelector('form.form')).toBeNull()
    expect(text(root)).toContain(message('en', 'popup_notStored'))
  })
})
