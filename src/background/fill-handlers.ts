// The page requests of src/shared/fill-api.ts: Settings › Excluded sites, the in-field menu's "hide the button here", what the popup
// asks the person before it fills into a frame or an http page, and the code an image's right-click menu read. Each checks its sender
// (the extension's own pages, and the menu only with its one-time secret) and that the vault is open.
import type { PageRequest } from '../shared/api'
import type { FillPageApi } from '../shared/fill-api'
import type { ToContent } from '../shared/messages'
import type { Deps } from './deps'
import { BackgroundError } from './errors'
import { clearOlder, excludedSites, setExclusion } from './exclusions'
import type { Filler } from './fill'
import type { ImageCodes } from './image-code'
import { siteKey } from './passkey-prefs'
import type { ExtensionPage, PageSender } from './senders'
import { hostOf } from './site'

/** What these handlers take from the background's own class. */
export interface FillContext {
  d: Deps
  filler: Filler
  images: ImageCodes
  check(sender: PageSender, allowed: readonly ExtensionPage[]): void
  needOpen(): Promise<void>
  touch(): Promise<void>
  authorizeMenu(
    sender: PageSender,
    tabId: number,
    frameId: number | undefined,
    fieldId: string | undefined,
    token: string | undefined,
  ): Promise<void>
}

export type FillImpl = {
  [K in keyof FillPageApi]: (
    message: Extract<PageRequest, { kind: K }>,
    sender: PageSender,
  ) => ReturnType<FillPageApi[K]>
}

const pages: readonly ExtensionPage[] = ['popup', 'setup']
const popupOnly: readonly ExtensionPage[] = ['popup']
const menuOnly: readonly ExtensionPage[] = ['menu']
/** The popup adds a code from a link; the transfer tab imports a Google migration. */
const codePages: readonly ExtensionPage[] = ['popup', 'transfer']

export function fillHandlers(c: FillContext): FillImpl {
  const { core, tabs } = c.d
  const gate = async (sender: PageSender, allowed: readonly ExtensionPage[] = pages) => {
    c.check(sender, allowed)
    await c.needOpen()
    await c.touch()
  }
  return {
    excludedSites: async (_message, sender) => {
      await gate(sender)
      return excludedSites(core)
    },
    excludeSite: async ({ host, what }, sender) => {
      await gate(sender)
      await setExclusion(core, host, what, true)
      return excludedSites(core)
    },
    includeSite: async ({ host, what }, sender) => {
      await gate(sender)
      await setExclusion(core, host, what, false)
      return excludedSites(core)
    },
    clearOlderExclusions: async (_message, sender) => {
      await gate(sender)
      await clearOlder(core)
      return excludedSites(core)
    },
    hideButtonHere: async ({ tabId, frameId, fieldId, token }, sender) => {
      c.check(sender, menuOnly)
      await c.authorizeMenu(sender, tabId, frameId, fieldId, token)
      const state = await tabs.get(tabId)
      // The site is the menu's own frame's, as the browser reported it; nothing the message says
      const address = state.frames[frameId]?.address
      const host = address === null || address === undefined ? null : hostOf(address)
      if (host === null) throw new BackgroundError('unknownField')
      await setExclusion(core, host, 'button', true)
      // Every frame of the tab that is of the site takes its buttons away at once
      for (const [id, frame] of Object.entries(state.frames)) {
        const there = frame.address === null ? null : hostOf(frame.address)
        if (there === null || siteKey(there) !== siteKey(host)) continue
        await chrome.tabs
          .sendMessage(tabId, { kind: 'hideButtons' } satisfies ToContent, { frameId: Number(id) })
          .catch(() => undefined)
      }
    },
    fillPlan: async ({ tabId, loginId, codeId, cardId, identityId }, sender) => {
      await gate(sender, popupOnly)
      return {
        confirm: await c.filler.plan({
          tabId,
          ...(loginId === undefined ? {} : { loginId }),
          ...(codeId === undefined ? {} : { codeId }),
          ...(cardId === undefined ? {} : { cardId }),
          ...(identityId === undefined ? {} : { identityId }),
        }),
      }
    },
    takeImageCode: async ({ which }, sender) => {
      await gate(sender, codePages)
      return c.images.take(which)
    },
  }
}
