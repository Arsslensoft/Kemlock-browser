// The username generator's page requests (Klavidor-core docs/username-generator.md): the settings, a username or an alias, and the
// history of what the popup's generator gave. The settings and the history are the popup's alone, and the settings never carry a token
// back. The in-page menu may read the settings and ask for a username while a menu was opened for its tab with its one-time secret, and
// the website an alias is for is the one of the frame the menu belongs to, whatever the menu says.
import type { GeneratedPassword, PageRequest } from '../shared/api'
import type { UsernamePageApi } from '../shared/username-api'
import { BackgroundError } from './errors'
import type { Deps } from './deps'
import type { ExtensionPage, PageSender } from './senders'

/** What the generator takes from the background's own class. */
export interface UsernameContext {
  d: Deps
  check(sender: PageSender, allowed: readonly ExtensionPage[]): void
  /** The menu frame's one-time secret is live (a page other than the menu passes). */
  authorizeList(sender: PageSender, token: string | undefined): Promise<void>
  /** The menu was opened for this tab, frame and field, with this secret, and it is still live (the secret isn't used up). */
  authorizeMenu(
    sender: PageSender,
    tabId: number,
    frameId: number | undefined,
    fieldId: string | undefined,
    token: string | undefined,
  ): Promise<void>
  needOpen(): Promise<void>
  touch(): Promise<void>
  /** Keeps a value under Recently generated. */
  remember(password: GeneratedPassword): Promise<void>
}

export type UsernameImpl = {
  [K in keyof UsernamePageApi]: (
    message: Extract<PageRequest, { kind: K }>,
    sender: PageSender,
  ) => ReturnType<UsernamePageApi[K]>
}

const popupOnly: readonly ExtensionPage[] = ['popup']
const pagesAndMenu: readonly ExtensionPage[] = ['popup', 'setup', 'menu']

export function usernameHandlers(c: UsernameContext): UsernameImpl {
  const { core } = c.d
  return {
    usernameSettings: async ({ token }, sender) => {
      c.check(sender, pagesAndMenu)
      await c.authorizeList(sender, token)
      await c.needOpen()
      await c.touch()
      return core.usernameSettings()
    },
    saveUsernameSettings: async ({ patch }, sender) => {
      c.check(sender, popupOnly)
      await c.needOpen()
      await c.touch()
      return core.saveUsernameSettings(patch)
    },
    generateUsername: async ({ website, token, tabId, frameId, fieldId }, sender) => {
      c.check(sender, pagesAndMenu)
      await c.authorizeList(sender, token)
      await c.needOpen()
      await c.touch()
      if (sender.page !== 'menu')
        return core.generateUsername(website === undefined ? {} : { website })
      // The menu: its own tab, and the frame and field it was opened on. The site is that frame's, never the request's.
      if (tabId === undefined || frameId === undefined || fieldId === undefined)
        throw new BackgroundError('refused')
      await c.authorizeMenu(sender, tabId, frameId, fieldId, token)
      const frame = (await c.d.tabs.get(tabId)).frames[frameId]
      const field = frame?.fields.find((f) => f.id === fieldId)
      if (frame === undefined || field === undefined || field.kind !== 'username')
        throw new BackgroundError('unknownField')
      return core.generateUsername(frame.address === null ? {} : { website: frame.address })
    },
    rememberGenerated: async ({ value, what, site, via }, sender) => {
      c.check(sender, popupOnly)
      await c.needOpen()
      await c.remember({
        value,
        kind: what,
        at: c.d.now(),
        ...(site === undefined ? {} : { site }),
        ...(via === undefined ? {} : { via }),
      })
    },
  }
}
