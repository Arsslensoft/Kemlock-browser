// The background's work: every PageApi and ContentApi method (src/shared/api.ts) on top of the core,
// and the browser's events (tabs, alarms, the right-click menu, permissions). Pages are recognised
// by their extension origin and a content script only by what the browser reports of its frame
// (design decision 4); the answers are the router's.
import type {
  CodePreview,
  CodeView,
  ContentApi,
  CoreApi,
  FormGate,
  GeneratedPassword,
  LoginView,
  MenuLogin,
  MenuView,
  PageApi,
  PageRequest,
  PendingSave,
  PopupView,
  SignInStep,
  SiteMatch,
  TabView,
  VaultState,
} from '../shared/api'
import {
  parseContextTarget,
  type ContentMessage,
  type ContextTarget,
  type ToContent,
} from '../shared/messages'
import {
  chromeAutoLockHost,
  defaultAutoLockSettings,
  AutoLock,
  idleAlarm,
  beatAlarm,
} from './autolock'
import { AccountManager } from './account'
import { LiveManager } from './live'
import { offerForCard, pendingCardOf, saveCard } from './cards'
import { offerForIdentity, pendingIdentityOf, saveIdentityFrom } from './identities'
import { ClipboardManager, directBackend, type ClipboardBackend } from './clipboard'
import { commandActions, commandWaitMs, type CommandAction, type WaitingCommand } from './commands'
import { isButtonHidden, isExcludedAnywhere, neverOffer, setExclusion } from './exclusions'
import type { Deps } from './deps'
import { BackgroundError } from './errors'
import { Filler } from './fill'
import { fillHandlers } from './fill-handlers'
import { ImageCodes, imageMenuId, type ImageProblem } from './image-code'
import { openPopup } from './popup-open'
import { browserExtensionId } from './identity'
import { copyText, itemCopies, itemHandlers } from './items'
import { ItemFileHandles, itemFileHandlers } from './item-files'
import { createMenus, menuItems, type MenuAction } from './menus'
import { passkeyUnlockHandlers } from './passkey-unlock'
import { chromeFrontApi, pickFrontTab } from './front-tab'
import { shellHandlers } from './shell'
import { keysPageHandlers } from './keys'
import { PasskeyProvider } from './passkey-provider'
import { isOffHere, mirrorPasskeyPrefs } from './passkey-prefs'
import { syncPasskeyScripts } from './passkey-scripts'
import { forgetPick, pickedHosts } from './picks'
import { isNeverSave, mirrorPrefs, readPrefs } from './prefs'
import type { Handlers } from './router'
import { frameAddress, type ContentSender, type ExtensionPage, type PageSender } from './senders'
import { sendsHandlers } from './sends'
import { allSitesGranted, injectContentScript, syncContentScripts } from './site-access'
import { refuseHidden, spacePageHandlers } from './spaces'
import { hostOf, sameOrParentHost, siteMatch, websiteOf } from './site'
import { SyncScheduler } from './sync'
import {
  keepMs,
  TabStore,
  type MenuGrant,
  type PendingLogin,
  type SavePromptGrant,
  type TabState,
} from './tabs'
import { Toolbar } from './toolbar'
import { toolsHandlers } from './tools'
import { usernameHandlers } from './username'
import { reportsHandlers } from './reports'
import { trashHandlers } from './trash'
import { transferHandlers } from './transfer'
import { VaultSession } from './vault'

type PageImpl = {
  [K in keyof PageApi]: (
    message: Extract<PageRequest, { kind: K }>,
    sender: PageSender,
  ) => ReturnType<PageApi[K]>
}
type ContentImpl = {
  [K in keyof ContentApi]: (
    message: Extract<ContentMessage, { kind: K }>,
    sender: ContentSender,
  ) => ReturnType<ContentApi[K]>
}

const pagesAndMenu: readonly ExtensionPage[] = ['popup', 'setup', 'menu']
const pages: readonly ExtensionPage[] = ['popup', 'setup']
/** The extension's own pages that hold what they decrypted and ask whether the vault is still open. */
const stateAskers: readonly ExtensionPage[] = [
  'popup',
  'setup',
  'account',
  'unlock',
  'sends',
  'keys',
  'transfer',
  'files',
  'preview',
]
const menuAndPopup: readonly ExtensionPage[] = ['popup', 'menu']
const menuOnly: readonly ExtensionPage[] = ['menu']

/** How long an opened menu or save prompt grant remains valid, and how soon a use counts again as activity. */
export const menuGraceMs = 60_000
const touchEveryMs = 5000
/** The wait after a form is sent before a prompt on a page that didn't navigate. */
const promptAfterMs = 2500
/** How long the first step of a sign-in waits for its second when the second is on another host. */
const otherHostMs = 60_000
/** How long after a send its prompt comes back on each page of the site, until the person answers or closes it. */
const reshowMs = 2 * 60_000

/** A 128-bit unpredictable secret for a menu or save prompt, delivered only inside the content script's isolated world. */
const randomToken = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')

/**
 * What a tab offers to save: its kind, when it was sent, whether the prompt was shown already or the person closed it, the site
 * it was sent from, and what the prompt says.
 */
interface Offer {
  kind: 'login' | 'card' | 'identity'
  at: number
  prompted: boolean
  closed: boolean
  site: string | undefined
  offer: PendingSave
}

const backupKey = 'kemlock_backup_used'

/** The backup code last used of each service, until a copy and a "Mark used" have been paired. */
type UsedBackup = Record<string, { code: string; at: number; copied: boolean }>
const autoFilledKey = 'kemlock_autofilled'
const unknownMatch = (site: string): SiteMatch => ({ site, logins: [], codes: [] })

export class Background {
  readonly handlers: Handlers
  private readonly filler: Filler
  private readonly passkeys: PasskeyProvider
  /** The code an image's right-click menu read, kept for the page that adds it (image-code.ts). */
  private readonly images: ImageCodes
  /** A keyboard shortcut pressed while the vault was locked, which goes on when it opens (commands.ts). */
  private waiting: WaitingCommand | undefined
  /** The documents fill on page load has handled already: once each (`tabId:documentId`). */
  private readonly autoFilled = new Set<string>()
  /** The answers to save prompts under way, by tab and kind of offer. */
  private readonly answering = new Map<string, Promise<void>>()
  private autoFilledChain: Promise<unknown> = Promise.resolve()
  /** The account's own calls and its approval watcher (account.ts). */
  private readonly account: AccountManager
  /** Klavidor Server's live socket (live.ts), started and stopped with the open vault. */
  private readonly live: LiveManager
  /** The staged and opened files each page made, let go when its port closes (item-files.ts). */
  readonly fileHandles: ItemFileHandles
  private lastTouch = 0
  /** Tabs that are loading a page right now. */
  private readonly loading = new Set<number>()
  /** In-memory backup code fallback when `storage.session` is not restricted to trusted contexts (Safari). */
  private backupMemory: UsedBackup | undefined

  constructor(private readonly d: Deps) {
    this.filler = new Filler(d)
    // Locking ends every request that waits for the person and clears backup code cache and held image codes
    d.vault.afterLock = async () => {
      await chrome.storage.session.remove(backupKey).catch(() => undefined)
      await this.images.drop()
      // Last: it tells the pages that asked, and a frozen one never answers
      await this.passkeys.locked()
    }
    d.vault.forgetters.add(() => {
      this.backupMemory = undefined
    })
    this.passkeys = new PasskeyProvider(d, {
      needOpen: () => this.needOpen(),
      touch: () => this.touch(),
      changed: () => this.changed(),
    })
    d.vault.onSessionTrusted = (trusted) => this.passkeys.requests.setSessionTrusted(trusted)
    this.account = new AccountManager(d)
    // The live socket nudges a sync (and a look at the approvals) at once; the alarms stay as the floor
    this.live = new LiveManager({
      upgrade: async () => (await d.core.liveUpgrade?.()) ?? null,
      onSync: () => this.onSyncNudge(),
      onApproval: () => this.account.check(),
      capable: () => typeof WebSocket === 'function' && d.core.liveUpgrade !== undefined,
      now: () => d.now(),
      ping: () => void chrome.runtime.getPlatformInfo().catch(() => undefined),
    })
    d.sync.live = this.live
    this.images = new ImageCodes({ d, say: (problem) => this.sayImage(problem) })
    // A code an image gave (or a migration's picture) is not kept past a lock
    d.vault.forgetters.add(() => void this.images.drop())
    this.fileHandles = new ItemFileHandles(d.core)
    this.handlers = { content: this.contentHandlers(), page: this.pageHandlers() }
  }

  /** Restores an open vault, or finishes locking an expired one. */
  async init(): Promise<void> {
    await this.d.vault.restore()
  }

  /* ------------------------------------------------------------------------------------------- */
  /* Shared steps                                                                                  */
  /* ------------------------------------------------------------------------------------------- */

  private check(sender: PageSender, allowed: readonly ExtensionPage[]): void {
    if (!allowed.includes(sender.page)) throw new BackgroundError('refused')
  }

  /** The vault must be open to go on. */
  private async needOpen(): Promise<void> {
    const state = await this.d.core.state()
    if (!state.exists) throw new BackgroundError('noVault')
    if (!state.unlocked) throw new BackgroundError('locked')
  }

  /** The otpauth:// link of the QR code visible in the tab in front, with the tab's site; null when there is none. */
  private async codeOnPage(tabId: number): Promise<{ link: string; host: string | null } | null> {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined)
    // Only what the person sees in the tab in front is read
    if (tab === undefined || tab.active !== true) throw new BackgroundError('unknownField')
    let image: string
    try {
      image = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' })
    } catch {
      throw new BackgroundError('noPermission')
    }
    const link = await this.d.core.readQr(image)
    if (link === null || !link.toLowerCase().startsWith('otpauth://')) return null
    return { link, host: tab.url === undefined ? null : websiteOf(tab.url) }
  }

  /** Klavidor was used: the idle time starts over (at most every few seconds). */
  private async touch(): Promise<void> {
    const now = this.d.now()
    if (now - this.lastTouch < touchEveryMs) return
    this.lastTouch = now
    await this.d.autoLock.used()
  }

  /** What opening the vault does besides the core's. */
  private async opened(): Promise<void> {
    await this.d.vault.opened()
    const settings = await this.d.core.settings()
    // Copies in the clear for the content scripts: a full disk keeps the ones of before, and the vault open
    await mirrorPrefs(settings).catch(() => undefined)
    await mirrorPasskeyPrefs(settings).catch(() => undefined)
    await syncPasskeyScripts().catch(() => false)
    // A contact may have asked for access while the vault was locked: not waited for, the server may be slow
    void this.account.checkRecovery().catch(() => undefined)
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (tab?.id !== undefined) void this.refreshBadge(tab.id)
    // The fields whose lists were closed for the lock, or that asked the person to unlock, show the logins on their next selection
    const told: ToContent = { kind: 'unlocked' }
    for (const tabId of await this.d.tabs.tabIds())
      void chrome.tabs.sendMessage(tabId, told).catch(() => undefined)
    void this.continueCommand()
  }

  /** The tab's toolbar count: of its site's matches, an orange "!" on a look-alike, none while locked. */
  async refreshBadge(tabId: number, address?: string | null): Promise<void> {
    const { core, toolbar, tabs } = this.d
    try {
      if (!(await core.state()).unlocked) return await toolbar.setBadge(tabId, null)
      address ??=
        (await chrome.tabs.get(tabId).catch(() => undefined))?.url ??
        (await tabs.get(tabId)).frames[0]?.address
      if (address === undefined || address === null) return
      const match = await siteMatch(core, address)
      await toolbar.setBadge(
        tabId,
        match.lookAlikeOf !== undefined
          ? { lookAlike: true }
          : { count: match.logins.length + match.codes.length },
      )
    } catch {
      // A tab that closed meanwhile
    }
  }

  /** The tab a vault page in a tab or the side panel is about (front-tab.ts): its address is the one a content script reported if the browser won't say. */
  private async frontTab(sender: PageSender): Promise<chrome.tabs.Tab | undefined> {
    const tab = await pickFrontTab(chromeFrontApi, sender.tabId, chrome.runtime.getURL(''))
    if (tab?.id === undefined || tab.url !== undefined) return tab
    const reported = (await this.d.tabs.get(tab.id)).frames[0]?.address
    return reported === undefined || reported === null ? tab : { ...tab, url: reported }
  }

  private async tabView(tab: chrome.tabs.Tab | undefined): Promise<TabView | undefined> {
    if (tab?.id === undefined || tab.url === undefined || hostOf(tab.url) === null) return undefined
    const match = await siteMatch(this.d.core, tab.url)
    void this.refreshBadge(tab.id, tab.url)
    // The tab's frames that have card or identity fields: the popup's card then shows the cards and identities to fill them with
    const fields = Object.values((await this.d.tabs.get(tab.id)).frames).flatMap((f) => f.fields)
    const forms = {
      card: fields.some((field) => field.kind === 'card'),
      identity: fields.some((field) => field.kind === 'identity'),
    }
    return {
      tabId: tab.id,
      address: tab.url,
      match,
      ...(forms.card || forms.identity ? { forms } : {}),
    }
  }

  /** A change was made in the browser: sync follows shortly. */
  private changed(): Promise<void> {
    return this.d.sync.changed()
  }

  /**
   * The server refused this extension's SSO redirect (its KEMLOCK_BROWSER_EXTENSION_IDS doesn't list it): the step carries the
   * id the admin must add, as `message`.
   */
  private withExtensionId(step: SignInStep): SignInStep {
    return step.step === 'error' && step.problem === 'ssoRedirect'
      ? { ...step, message: browserExtensionId() }
      : step
  }

  /** The setup page left a sign-in under way (closed, or gone back from a waiting step). */
  async cancelSignIn(): Promise<void> {
    await this.d.core.cancelSignIn?.()
  }

  /** Signed in: the first sync runs now (setup showed what it does), and the step ends with how it went. */
  private async afterSignIn(step: SignInStep): Promise<SignInStep> {
    if (step.step !== 'done') return step
    const status = await this.d.sync.signedIn()
    await this.d.sync.showIcon()
    return status === null ? step : { step: 'done', status }
  }

  /** The menu a content script opened is the one that may list and fill, for its frame, field and one-time secret only. */
  private async authorizeMenu(
    sender: PageSender,
    tabId: number,
    frameId: number | undefined,
    fieldId: string | undefined,
    token: string | undefined,
  ): Promise<MenuGrant> {
    if (
      sender.tabId !== tabId ||
      frameId === undefined ||
      fieldId === undefined ||
      token === undefined ||
      token === ''
    )
      throw new BackgroundError('refused')
    const grant = (await this.d.tabs.get(tabId)).menu
    if (
      grant === undefined ||
      grant.frameId !== frameId ||
      grant.fieldId !== fieldId ||
      grant.token !== token ||
      this.d.now() - grant.at > menuGraceMs
    )
      throw new BackgroundError('refused')
    await this.renewMenu(tabId, token)
    return grant
  }

  /** A menu in use keeps its grant: each call it makes in time counts from then again. */
  private async renewMenu(tabId: number, token: string): Promise<void> {
    await this.d.tabs.update(tabId, (state) => {
      if (state.menu?.token === token) state.menu.at = this.d.now()
    })
  }

  /** The menu frame may list the vault or generate only while a menu was opened for its tab with its one-time secret. */
  private async authorizeList(sender: PageSender, token: string | undefined): Promise<void> {
    if (sender.page !== 'menu') return
    if (sender.tabId === undefined || token === undefined || token === '')
      throw new BackgroundError('refused')
    const grant = (await this.d.tabs.get(sender.tabId)).menu
    if (grant === undefined || grant.token !== token || this.d.now() - grant.at > menuGraceMs)
      throw new BackgroundError('refused')
    await this.renewMenu(sender.tabId, token)
  }

  /** The menu frame may unlock only with a live menu grant or a live passkey card's secret. */
  private async authorizeUnlock(sender: PageSender, token: string | undefined): Promise<void> {
    if (sender.page !== 'menu') return
    if (sender.tabId === undefined || token === undefined || token === '')
      throw new BackgroundError('refused')
    const grant = (await this.d.tabs.get(sender.tabId)).menu
    if (grant !== undefined && grant.token === token && this.d.now() - grant.at <= menuGraceMs)
      return this.renewMenu(sender.tabId, token)
    if (await this.passkeys.hasToken(sender.tabId, token)) return
    throw new BackgroundError('refused')
  }

  /** The save prompt frame may ask or answer only about its own tab and with the secret minted for that prompt. */
  private async authorizeSave(
    sender: PageSender,
    tabId: number,
    token: string | undefined,
  ): Promise<SavePromptGrant | undefined> {
    if (sender.page !== 'menu') return undefined
    if (sender.tabId !== tabId || token === undefined || token === '')
      throw new BackgroundError('refused')
    const grant = (await this.d.tabs.get(tabId)).savePrompt
    // A prompt may stay open as long as its offer is kept, not only for a menu's minute
    if (grant === undefined || grant.token !== token || this.d.now() - grant.at > keepMs)
      throw new BackgroundError('refused')
    return grant
  }

  /**
   * Whether the answer of a prompt frame is for the offer it showed: the tab still holds that offer as it was sent then. A prompt
   * that never asked what to show, or that showed another kind, answers nothing. The popup has no grant and shows its own.
   */
  private refuseUnlessShown(
    grant: SavePromptGrant | undefined,
    kind: 'login' | 'card' | 'identity',
    sentAt: number,
  ): void {
    if (grant === undefined) return
    if (grant.shown === undefined || grant.shown.kind !== kind || grant.shown.at !== sentAt)
      throw new BackgroundError('refused')
  }

  /**
   * What the person said of the offer of [kind] the tab holds. The offer is let go only once that is done: after a save that
   * failed it is still there, and the next press tries it again rather than find nothing and look like a save.
   */
  private async answerOffer(
    tabId: number,
    kind: 'login' | 'card' | 'identity',
    grant: SavePromptGrant | undefined,
    { save, never }: { save?: boolean; never?: boolean },
  ): Promise<void> {
    const { core, tabs, now } = this.d
    const field = ({ login: 'pending', card: 'pendingCard', identity: 'pendingIdentity' } as const)[
      kind
    ]
    // One sent while this was carried out keeps its own prompt
    const letGo = (sentAt: number) =>
      tabs.update(tabId, (state) => {
        const held = state[field]
        if (held !== undefined && held.at !== sentAt) return
        delete state[field]
        delete state.savePrompt
      })
    if (kind === 'card') {
      const sent = (await tabs.get(tabId)).pendingCard
      if (sent === undefined) return
      this.refuseUnlessShown(grant, kind, sent.at)
      const offered = (await offerForCard(core, sent, now())) !== null
      if (offered && never === true) await neverOffer(core, sent.host)
      if (offered && save) {
        await this.needOpen()
        await saveCard(core, sent)
        await this.changed()
      }
      await letGo(sent.at)
      return
    }
    if (kind === 'identity') {
      const sent = (await tabs.get(tabId)).pendingIdentity
      if (sent === undefined) return
      this.refuseUnlessShown(grant, kind, sent.at)
      const offered = (await offerForIdentity(core, sent, now())) !== null
      if (offered && never === true) await neverOffer(core, sent.host)
      if (offered && save) {
        await this.needOpen()
        await saveIdentityFrom(core, sent)
        await this.changed()
      }
      await letGo(sent.at)
      return
    }
    const pending = (await tabs.get(tabId)).pending
    if (pending === undefined) return
    this.refuseUnlessShown(grant, kind, pending.at)
    if (never === true) await neverOffer(core, pending.host)
    if (save) await this.save(pending)
    await letGo(pending.at)
  }

  /**
   * A form sent now takes the place of the offer a tab holds, shown or not (a person who typed a wrong password and sent it again
   * means the second one), and takes the prompt's grant with it, so the prompt that was up can answer nothing: what it showed is
   * not what is held. A prompt that is shown again is for the new offer. A page that sends something of its own can't get it saved
   * either way: an answer has to be for what the prompt showed (`refuseUnlessShown`).
   */
  private supersedes(state: TabState, kind: 'login' | 'card' | 'identity'): void {
    const grant = state.savePrompt
    if (grant?.kind === kind) delete state.savePrompt
  }

  private async revokeMenu(tabId: number, token: string): Promise<void> {
    await this.d.tabs.update(tabId, (state) => {
      if (state.menu?.token === token) delete state.menu
    })
  }

  /** The prompt frame and the popup may ask about a tab; a menu frame only about its own. */
  private authorizeTab(sender: PageSender, tabId: number): void {
    if (sender.page === 'menu' && sender.tabId !== tabId) throw new BackgroundError('refused')
  }

  private async recent(): Promise<GeneratedPassword[]> {
    const { core } = this.d
    if (core.recentPasswords !== undefined) return core.recentPasswords()
    return this.filler.recentFallback()
  }

  /**
   * The next backup code of a service, marked used. Copying it and marking it used, in either order, are one code and not
   * two: a copy pairs with what happened in the minute before, and "Mark used" also with a copy however long ago, since the
   * popup closes while the code is typed into the site. `alreadyMarked` says a "Mark used" found its code copied, and
   * marked no other.
   */
  private async backupCode(
    serviceId: string,
    from: 'copy' | 'mark',
  ): Promise<{ code: string; alreadyMarked: boolean }> {
    const trusted = this.d.vault.sessionTrusted
    const stored =
      (trusted
        ? ((await chrome.storage.session.get(backupKey))[backupKey] as UsedBackup | undefined)
        : this.backupMemory) ?? {}
    const held = stored[serviceId]
    const paired =
      held !== undefined && (this.d.now() - held.at < 60_000 || (from === 'mark' && held.copied))
    const next: UsedBackup = { ...stored }
    let code: string
    if (paired) {
      code = held.code
      // A second copy leaves the code waiting for its "Mark used"; anything else completes the pair
      if (!(from === 'copy' && held.copied)) delete next[serviceId]
    } else {
      code = await this.d.core.useBackupCode(serviceId)
      next[serviceId] = { code, at: this.d.now(), copied: from === 'copy' }
    }
    if (trusted) await chrome.storage.session.set({ [backupKey]: next })
    else this.backupMemory = next
    if (!paired) await this.changed()
    return { code, alreadyMarked: paired && from === 'mark' && held.copied }
  }

  /** A saved login holds this password now, so it isn't "recently generated" any more. */
  private async forgetRecent(password: string): Promise<void> {
    if (this.d.core.recentPasswords !== undefined) return
    await this.filler.forgetRecentFallback(password)
  }

  private async clipboardSeconds(): Promise<number> {
    return (await this.d.core.settings()).clipboardSeconds
  }

  /* ------------------------------------------------------------------------------------------- */
  /* What the extension's pages ask                                                                */
  /* ------------------------------------------------------------------------------------------- */

  private pageHandlers(): PageImpl {
    const { core, tabs, now } = this.d
    return {
      popup: async (message, sender): Promise<PopupView> => {
        this.check(sender, pages)
        const state = await core.state()
        if (!state.unlocked) return { state }
        // A page that asks again because the tab in front changed is not Klavidor being used
        if (message.refresh !== true) await this.touch()
        const active =
          message.tabId !== undefined
            ? await chrome.tabs.get(message.tabId).catch(() => undefined)
            : message.surface === 'tab' || message.surface === 'panel'
              ? // A vault page in a tab or the side panel is about the page beside it, not about itself
                await this.frontTab(sender)
              : (await chrome.tabs.query({ active: true, currentWindow: true }))[0]
        const tab = await this.tabView(active)
        return tab === undefined ? { state } : { state, tab }
      },

      pageState: async (_message, sender) => {
        this.check(sender, stateAskers)
        return core.state()
      },

      createVault: async ({ password }, sender) => {
        this.check(sender, pages)
        await core.createVault(password)
        if (!(await core.state()).unlocked && !(await core.unlock(password)).ok)
          throw new BackgroundError('failed')
        await this.opened()
      },
      unlock: async ({ password, token }, sender) => {
        this.check(sender, pagesAndMenu)
        await this.authorizeUnlock(sender, token)
        if (!(await core.state()).exists) throw new BackgroundError('noVault')
        const result = await core.unlock(password)
        if (result.ok) {
          await this.opened()
          await this.touch()
        }
        return result
      },
      lock: async (_message, sender) => {
        this.check(sender, pages)
        await this.d.vault.lock()
      },
      removeVault: async (_message, sender) => {
        this.check(sender, pages)
        await this.d.vault.removed()
      },

      codes: async ({ token }, sender) => {
        this.check(sender, pagesAndMenu)
        await this.authorizeList(sender, token)
        await this.needOpen()
        await this.touch()
        return core.codes()
      },
      liveCodes: async ({ ids }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        // No touch: a page that shows codes asks every second, which is not the person using Klavidor
        return core.liveCodes(ids, now())
      },
      nextHotp: async ({ id }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        const code = await core.nextHotp(id)
        await this.changed()
        return code
      },
      logins: async ({ token }, sender) => {
        this.check(sender, pagesAndMenu)
        await this.authorizeList(sender, token)
        await this.needOpen()
        await this.touch()
        return core.logins()
      },
      saveLogin: async ({ id, input }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        const saved = await core.saveLogin(id, input)
        await this.forgetRecent(input.password)
        await this.changed()
        return saved
      },
      deleteLogin: async ({ id }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        await core.deleteLogin(id)
        await this.changed()
      },
      showPassword: async ({ id }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        await this.touch()
        await refuseHidden(core, id)
        return (await core.revealLogin(id)).password
      },
      backupCodes: async (_message, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        return core.backupCodes()
      },
      generate: async ({ options, token }, sender) => {
        this.check(sender, pagesAndMenu)
        await this.authorizeList(sender, token)
        await this.needOpen()
        await this.touch()
        return core.generate(options)
      },
      recentPasswords: async (_message, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        return this.recent()
      },

      // Notes, cards and identities (items.ts)
      ...itemHandlers({
        core,
        check: (sender, allowed) => this.check(sender, allowed),
        needOpen: () => this.needOpen(),
        touch: () => this.touch(),
        changed: () => this.changed(),
      }),

      // File items and note attachments (item-files.ts)
      ...itemFileHandlers(
        {
          core,
          check: (sender, allowed) => this.check(sender, allowed),
          needOpen: () => this.needOpen(),
          touch: () => this.touch(),
          changed: () => this.changed(),
        },
        this.fileHandles,
      ),

      copy: async ({ what, id, value, documentId, ref, index, key }, sender) => {
        // A custom field of a contact, a secret of a contact's earlier version and a decrypted message are copied from the keys tab too
        const fromKeys = what === 'field' || what === 'history' || what === 'decrypted'
        this.check(sender, fromKeys ? [...pages, 'keys'] : pages)
        await this.needOpen()
        await this.touch()
        let text: string | undefined
        if (what === 'username') text = (await core.revealLogin(id)).username
        else if (what === 'password') {
          await refuseHidden(core, id)
          text = (await core.revealLogin(id)).password
        } else if (what === 'code') text = (await core.liveCodes([id], now()))[0]?.code
        else if (what === 'backupCode') text = (await this.backupCode(id, 'copy')).code
        else if (itemCopies.has(what))
          text = await copyText(core, what, id, documentId, {
            ref,
            index,
            key,
          })
        else text = value
        if (text === undefined || text === '') throw new BackgroundError('failed')
        await this.d.clipboard.copy(text, await this.clipboardSeconds())
      },
      fill: async (message, sender) => {
        this.check(sender, [...pagesAndMenu])
        await this.needOpen()
        const fromMenu = sender.page === 'menu'
        if (fromMenu)
          await this.authorizeMenu(
            sender,
            message.tabId,
            message.frameId,
            message.fieldId,
            message.token,
          )
        // A pick is the person using Klavidor, whatever opened the list
        await this.touch()
        // Without IntersectionObserver v2 (Firefox, Safari) nothing can tell that the page drew nothing over the menu, so a
        // confirmation made there counts for nothing: it fills only what the site is offered, and never a card or an identity
        const unchecked = fromMenu && message.tracked !== true
        if (unchecked && (message.cardId !== undefined || message.identityId !== undefined))
          throw new BackgroundError('elsewhere')
        const filling = this.filler.fill(
          {
            tabId: message.tabId,
            ...(message.frameId === undefined ? {} : { frameId: message.frameId }),
            ...(message.fieldId === undefined ? {} : { fieldId: message.fieldId }),
            ...(message.loginId === undefined ? {} : { loginId: message.loginId }),
            ...(message.codeId === undefined ? {} : { codeId: message.codeId }),
            ...(message.cardId === undefined ? {} : { cardId: message.cardId }),
            ...(message.identityId === undefined ? {} : { identityId: message.identityId }),
            ...(message.newPassword === undefined ? {} : { newPassword: message.newPassword }),
            ...(message.newUsername === undefined ? {} : { newUsername: message.newUsername }),
            ...(message.remember === undefined ? {} : { remember: message.remember }),
            ...(message.shownOrigin === undefined ? {} : { shownOrigin: message.shownOrigin }),
          },
          // Only the menu's Confirm screen, after the person saw the address, or the popup's, after it showed the
          // frame it would fill, may fill an item the frame's site doesn't offer; every other fill is checked against
          // the sender's frame
          (fromMenu && message.picked === true && !unchecked) ||
            (sender.page === 'popup' &&
              message.confirmed === true &&
              message.shownOrigin !== undefined),
          // The popup's fill holds http pages to the confirmation too
          sender.page === 'popup',
        )
        try {
          await filling
        } catch (error) {
          // A pick of an item the site isn't offered, which this browser's menu can't confirm
          if (
            unchecked &&
            message.picked === true &&
            error instanceof BackgroundError &&
            error.code === 'noMatch'
          )
            throw new BackgroundError('elsewhere')
          throw error
        }
        // A menu grant is single-use: once it fills, it cannot be replayed
        if (fromMenu && message.token !== undefined)
          await this.revokeMenu(message.tabId, message.token)
      },

      addCodeFromLink: async ({ otpauth, website, linkTo }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        const code = await core.addCode(otpauth, website, linkTo)
        await this.changed()
        return code
      },
      addCodeFromTab: async ({ tabId, linkTo }, sender): Promise<CodeView | null> => {
        this.check(sender, pages)
        await this.needOpen()
        const found = await this.codeOnPage(tabId)
        if (found === null) return null
        const code = await core.addCode(found.link, found.host ?? undefined, linkTo)
        await this.changed()
        return code
      },
      readCodeFromTab: async ({ tabId }, sender): Promise<CodePreview | null> => {
        this.check(sender, pages)
        await this.needOpen()
        const found = await this.codeOnPage(tabId)
        if (found === null) return null
        const preview = await core.previewCode(found.link)
        return {
          otpauth: found.link,
          issuer: preview.issuer,
          account: preview.account,
          ...(found.host === null ? {} : { website: found.host }),
          ...(preview.existing === null ? {} : { existing: preview.existing }),
        }
      },
      nextCodes: async ({ ids }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        // What each code will show once its own period has gone by
        const periods = new Map((await core.codes()).map((code) => [code.id, code.period]))
        const byPeriod = new Map<number, string[]>()
        for (const id of ids) {
          const period = periods.get(id)
          if (period !== undefined) byPeriod.set(period, [...(byPeriod.get(period) ?? []), id])
        }
        const next = await Promise.all(
          [...byPeriod].map(([period, same]) => core.liveCodes(same, now() + period * 1000)),
        )
        return next.flat()
      },
      useBackupCode: async ({ serviceId }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        const { alreadyMarked } = await this.backupCode(serviceId, 'mark')
        return { alreadyMarked }
      },
      rememberedSites: async ({ loginId, token }, sender) => {
        this.check(sender, pagesAndMenu)
        await this.authorizeList(sender, token)
        await this.needOpen()
        return pickedHosts(core, loginId)
      },
      forgetSite: async ({ loginId, host }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        await forgetPick(core, host, loginId)
      },
      linkCode: async ({ codeId, loginId }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        await core.linkCode(codeId, loginId)
        await this.changed()
      },

      syncStatus: async (_message, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        return core.syncStatus()
      },
      signInKemlock: async ({ server, email, password }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        return this.afterSignIn(await core.signInKemlock({ server, email, password }))
      },
      forgetServerIdentity: async ({ server }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        await core.forgetServerIdentity(server)
      },
      signInKemlockSso: async ({ server, email }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        if (core.signInKemlockSso === undefined) throw new BackgroundError('unsupported')
        const step = await core.signInKemlockSso({
          server,
          ...(email === undefined ? {} : { email }),
        })
        return this.afterSignIn(this.withExtensionId(step))
      },
      signInKemlockPasskey: async ({ server, email }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        if (core.signInKemlockPasskey === undefined) throw new BackgroundError('unsupported')
        return this.afterSignIn(
          await core.signInKemlockPasskey({ server, ...(email === undefined ? {} : { email }) }),
        )
      },
      signInWebdav: async ({ folder, username, password }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        return this.afterSignIn(await core.signInWebdav({ folder, username, password }))
      },
      answerStep: async ({ answer }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        return this.afterSignIn(await core.answerStep(answer))
      },
      cancelSignIn: async (_message, sender) => {
        this.check(sender, pages)
        await this.cancelSignIn()
      },
      checkServer: async ({ server }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        return core.checkServer(server)
      },
      syncNow: async (_message, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        await this.touch()
        const status = await this.d.sync.run(true)
        if (status === null) throw new BackgroundError('failed')
        return status
      },
      acceptRestored: async (_message, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        const status = await core.acceptRestored()
        await this.d.sync.showIcon()
        return status
      },
      heldItems: async (_message, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        return core.heldItems()
      },
      keepHeld: async ({ item }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        await core.keepHeld(item)
        await this.d.sync.showIcon()
      },
      deleteHeld: async ({ item }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        await core.deleteHeld(item)
        await this.d.sync.showIcon()
      },
      confirmRemovals: async (_message, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        const status = await core.confirmRemovals()
        await this.d.sync.showIcon()
        return status
      },
      keepRemovals: async (_message, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        const status = await core.keepRemovals()
        await this.d.sync.showIcon()
        return status
      },
      restartSyncFile: async ({ space }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        await core.restartSyncFile(space)
        await this.d.sync.showIcon()
      },
      signOut: async ({ choice }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        const unsent = await core.signOut(choice)
        await this.d.sync.showIcon()
        return unsent
      },
      account: ({ request }, sender) => this.account.handle(request, sender),

      settings: async (_message, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        return core.settings()
      },
      saveSettings: async ({ settings, password }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        // "Never lock" leaves a copy of the vault's key on this device, which a browser that keeps nothing across a restart can't make safe
        if (settings.autoLockMinutes === -1 && !this.d.vault.sessionTrusted)
          throw new BackgroundError('unsupported')
        const saved = await core.saveSettings(settings, password)
        await mirrorPrefs(saved)
        await mirrorPasskeyPrefs(saved)
        await syncPasskeyScripts()
        // "Never" keeps the vault's key on this device, and any other time takes it away
        await this.d.vault.keepOnDisk()
        // The idle time may be another now
        await this.d.autoLock.used()
        return saved
      },
      allSitesGranted: async (_message, sender) => {
        this.check(sender, pages)
        await syncPasskeyScripts()
        return syncContentScripts()
      },

      menu: async ({ tabId, frameId, fieldId, token }, sender): Promise<MenuView> => {
        this.check(sender, menuOnly)
        const grant = await this.authorizeMenu(sender, tabId, frameId, fieldId, token)
        return this.menuView(tabId, frameId, fieldId, grant.via)
      },
      openUnlock: async ({ tabId, frameId, fieldId, token }, sender) => {
        this.check(sender, menuOnly)
        if (frameId === undefined && fieldId === undefined) {
          if (sender.tabId !== tabId || !(await this.passkeys.hasToken(tabId, token)))
            throw new BackgroundError('refused')
        } else {
          await this.authorizeMenu(sender, tabId, frameId, fieldId, token)
        }
        await openPopup(tabId, true)
      },
      pendingSave: async ({ tabId, token }, sender): Promise<PendingSave | null> => {
        this.check(sender, menuAndPopup)
        await this.authorizeSave(sender, tabId, token)
        // A tab may hold a sent login, card and identity: the prompt shows the one it was asked for, else the newest
        const offers = await this.offersIn(tabId)
        const asked = sender.page === 'menu' ? (await tabs.get(tabId)).savePrompt?.kind : undefined
        const served = offers.find((offer) => offer.kind === asked) ?? offers[0]
        // What the prompt shows is what closing it closes, and what its answer may act on: the grant says the kind served, when the
        // one asked for was gone, and when that offer was sent
        if (sender.page === 'menu' && served !== undefined)
          await tabs.update(tabId, (state) => {
            const grant = state.savePrompt
            if (grant === undefined || grant.token !== token) return
            grant.kind = served.kind
            grant.shown = { kind: served.kind, at: served.at }
          })
        // The prompt closes itself when the offer it shows is no longer kept, rather than stay with a Save that fails
        if (served === undefined) return null
        return sender.page === 'menu'
          ? { ...served.offer, expiresInMs: Math.max(0, served.at + keepMs - now()) }
          : served.offer
      },
      answerSave: async ({ tabId, save, never, card, identity, token }, sender) => {
        this.check(sender, menuAndPopup)
        const grant = await this.authorizeSave(sender, tabId, token)
        // The answer says which offer it is for, and only that one is acted on
        const kind = card === true ? 'card' : identity === true ? 'identity' : 'login'
        // A press while one is being carried out gets its outcome, and saves nothing twice
        const key = `${tabId}:${kind}`
        const running = this.answering.get(key)
        if (running !== undefined) return running
        const answer = this.answerOffer(tabId, kind, grant, { save, never })
        this.answering.set(key, answer)
        try {
          await answer
        } finally {
          this.answering.delete(key)
        }
      },

      // Added by fill: the excluded sites, the popup's confirmation and an image's code (fill-handlers.ts)
      ...fillHandlers({
        d: this.d,
        filler: this.filler,
        images: this.images,
        check: (sender, allowed) => this.check(sender, allowed),
        needOpen: () => this.needOpen(),
        touch: () => this.touch(),
        authorizeMenu: async (sender, tabId, frameId, fieldId, token) => {
          await this.authorizeMenu(sender, tabId, frameId, fieldId, token)
        },
      }),
      // The browser shell: a new password, the PIN and a passkey's details (src/background/shell.ts)
      ...shellHandlers(this.d, {
        check: (sender, allowed) => this.check(sender, allowed),
        needOpen: () => this.needOpen(),
        touch: () => this.touch(),
        changed: () => this.changed(),
        opened: () => this.opened(),
      }),
      // Added by unlock: the credentials that open the vault beside its password
      ...passkeyUnlockHandlers(this.d, {
        check: (sender, allowed) => this.check(sender, allowed),
        needOpen: () => this.needOpen(),
        touch: () => this.touch(),
        opened: () => this.opened(),
      }),
      // Shared spaces (docs/plans/add-spaces.md)
      ...spacePageHandlers(this.d, {
        check: (sender, allowed) => this.check(sender, allowed),
        needOpen: () => this.needOpen(),
        touch: () => this.touch(),
        changed: () => this.changed(),
      }),
      // Added by tools: docs/plans/add-vault-tools.md
      ...toolsHandlers({
        d: this.d,
        check: (sender, allowed) => this.check(sender, allowed),
        needOpen: () => this.needOpen(),
        touch: () => this.touch(),
        changed: () => this.changed(),
      }),
      // The username generator (src/background/username.ts)
      ...usernameHandlers({
        d: this.d,
        check: (sender, allowed) => this.check(sender, allowed),
        authorizeList: (sender, token) => this.authorizeList(sender, token),
        authorizeMenu: async (sender, tabId, frameId, fieldId, token) => {
          await this.authorizeMenu(sender, tabId, frameId, fieldId, token)
        },
        needOpen: () => this.needOpen(),
        touch: () => this.touch(),
        remember: (password) => this.filler.addRecent(password),
      }),
      // The security reports (src/background/reports.ts)
      ...reportsHandlers({
        d: this.d,
        check: (sender, allowed) => this.check(sender, allowed),
        needOpen: () => this.needOpen(),
        touch: () => this.touch(),
        changed: () => this.changed(),
      }),
      // The Trash (src/background/trash.ts)
      ...trashHandlers({
        d: this.d,
        check: (sender, allowed) => this.check(sender, allowed),
        needOpen: () => this.needOpen(),
        touch: () => this.touch(),
        changed: () => this.changed(),
      }),
      // Added by sends (begin)
      ...sendsHandlers({
        core,
        clipboard: this.d.clipboard,
        needOpen: () => this.needOpen(),
        touch: () => this.touch(),
        clipboardSeconds: () => this.clipboardSeconds(),
        changed: () => this.changed(),
        now: () => this.d.now(),
        onLock: (forget) => {
          this.d.vault.forgetters.add(forget)
        },
      }),
      // Added by sends (end)
      // Keys, contacts and the PGP tools (keys.ts)
      ...keysPageHandlers(this.d, {
        needOpen: () => this.needOpen(),
        touch: () => this.touch(),
        changed: () => this.changed(),
      }),
      // Passkeys (docs/plans/add-passkeys.md)
      passkeys: async (_message, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        await this.touch()
        return core.passkeys()
      },
      deletePasskey: async ({ id }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        await core.deletePasskey(id)
        await this.changed()
      },
      passkeyHere: async ({ host }, sender) => {
        this.check(sender, pages)
        return isOffHere(host)
      },
      passkeyHereSet: async ({ host, off }, sender) => {
        this.check(sender, pages)
        await setExclusion(core, host, 'passkeys', off)
      },
      passkeyPrompt: async ({ tabId, token }, sender) => {
        this.check(sender, menuOnly)
        this.authorizeTab(sender, tabId)
        return this.passkeys.prompt(tabId, token)
      },
      passkeyAnswer: async ({ tabId, token, action, passkeyId }, sender) => {
        this.check(sender, menuOnly)
        this.authorizeTab(sender, tabId)
        await this.passkeys.answer(tabId, token, action, passkeyId)
      },
      passkeyChoose: async ({ tabId, frameId, fieldId, passkeyId, token }, sender) => {
        this.check(sender, menuOnly)
        await this.authorizeMenu(sender, tabId, frameId, fieldId, token)
        const documentId = (await tabs.get(tabId)).frames[frameId]?.documentId
        await this.passkeys.choose(tabId, frameId, documentId, passkeyId)
        await this.revokeMenu(tabId, token)
      },
      // Added by transfer: the transfer tab's import and export (transfer.ts)
      ...transferHandlers({
        core,
        needOpen: () => this.needOpen(),
        touch: () => this.touch(),
        opened: () => this.opened(),
        changed: () => this.changed(),
      }),
    }
  }

  /** The in-page menu's list for the frame that opened it: what the site offers, or the picker. */
  private async menuView(
    tabId: number,
    frameId: number,
    fieldId: string,
    via?: MenuGrant['via'],
  ): Promise<MenuView> {
    const { core } = this.d
    const frame = (await this.d.tabs.get(tabId)).frames[frameId]
    const field = frame?.fields.find((f) => f.id === fieldId)
    if (frame === undefined || field === undefined) throw new BackgroundError('unknownField')
    // A menu the page's focus opened by itself is not the person using Klavidor: it must not keep an idle vault from locking
    if (via === 'click' || via === 'key') await this.touch()
    const state = await core.state()
    const kind = { kind: field.kind }
    const host = frame.address === null ? null : hostOf(frame.address)
    if (!state.unlocked || frame.address === null)
      return { state, match: unknownMatch(host ?? ''), logins: [], codes: [], field: kind }
    if (field.kind === 'card' || field.kind === 'identity')
      return this.formView(tabId, frameId, frame.address, state, kind, field.kind)
    const match = await siteMatch(core, frame.address)
    const [allLogins, allCodes] = await Promise.all([core.logins(), core.codes()])
    const offered = match.logins.length + match.codes.length > 0
    // The picker lists every login, and a password a grant hides is not to be put on a site the person picks
    const hidden = offered ? [] : ((await core.hiddenLoginIds?.()) ?? [])
    // The note stays in the vault and the popup: the menu is a page of the site's frame and lists names only
    const logins: MenuLogin[] = (
      offered
        ? allLogins.filter((login) => match.logins.includes(login.id))
        : allLogins.filter((login) => !hidden.includes(login.id))
    ).map(({ note: _note, ...rest }) => rest)
    const codes: CodeView[] = offered
      ? allCodes.filter((code) => match.codes.includes(code.id))
      : allCodes
    const view: MenuView = { state, match, logins, codes, field: kind }
    if (state.sync?.problem === 'sessionEnded') view.signInAgain = true
    await this.passkeys.addTo(view, tabId, frameId, frame.documentId)
    if (field.kind === 'newPassword') {
      const siteRules = field.rules
      view.suggestions = [
        await core.generate({ mode: 'random', length: 20, ...(siteRules ? { siteRules } : {}) }),
        await core.generate({ mode: 'passphrase', words: 5, ...(siteRules ? { siteRules } : {}) }),
      ]
    }
    return view
  }

  /**
   * The menu's list on a card or identity field (docs/plans/add-items.md): the items by name, pinned first, and where they would
   * fill. A frame other than the tab's top frame, or an http one, is filled only after the person confirms, and the menu says so.
   */
  private async formView(
    tabId: number,
    frameId: number,
    address: string,
    state: VaultState,
    kind: MenuView['field'],
    which: 'card' | 'identity',
  ): Promise<MenuView> {
    const { core } = this.d
    const url = new URL(address)
    const top = frameId === 0
    const secure = url.protocol === 'https:'
    const tabUrl = top ? undefined : (await chrome.tabs.get(tabId).catch(() => undefined))?.url
    const topSite = tabUrl === undefined ? null : hostOf(tabUrl)
    const form: FormGate = {
      origin: url.origin,
      top,
      secure,
      confirm: !(top && secure),
      ...(topSite === null ? {} : { topSite }),
    }
    const view: MenuView = {
      state,
      match: unknownMatch(hostOf(address) ?? ''),
      logins: [],
      codes: [],
      field: kind,
      form,
    }
    const first = <T extends { pinned: boolean; order: number }>(items: T[]): T[] =>
      [...items].sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.order - b.order)
    if (which === 'card')
      view.cards = first(await core.cards()).map((card) => ({
        id: card.id,
        name: card.name,
        brand: card.brand,
        lastFour: card.lastFour,
        expMonth: card.expMonth,
        expYear: card.expYear,
        expired: card.expired,
        cardholder: card.cardholder,
        pinned: card.pinned,
      }))
    else
      view.identities = first(await core.identities()).map((identity) => ({
        id: identity.id,
        name: identity.name,
        fullName: identity.fullName,
        email: identity.email,
        company: identity.company,
        pinned: identity.pinned,
      }))
    return view
  }

  /* ------------------------------------------------------------------------------------------- */
  /* What a content script asks                                                                    */
  /* ------------------------------------------------------------------------------------------- */

  private contentHandlers(): ContentImpl {
    const { tabs, now } = this.d
    return {
      frame: async (_message, sender) => ({ tabId: sender.tabId, frameId: sender.frameId }),

      fields: async ({ fields, asked }, sender) => {
        const address = frameAddress(sender)
        await tabs.update(sender.tabId, (state) => {
          state.frames[sender.frameId] = {
            ...(sender.documentId === undefined ? {} : { documentId: sender.documentId }),
            origin: sender.origin,
            address,
            fields,
          }
          if (
            state.menu?.frameId === sender.frameId &&
            !fields.some((field) => field.id === state.menu?.fieldId)
          )
            delete state.menu
        })
        const host = address === null ? null : hostOf(address)
        // The button is Klavidor's to draw only where the person has not hidden it (Settings › Excluded sites, the in-field menu)
        const prefs = await readPrefs()
        const here = (await allSitesGranted()) && !(host !== null && (await isButtonHidden(host)))
        const buttons = prefs.buttonsOnPages && here
        // The list that opens when a field is selected goes where the button goes: the same access, and a site that hid the button
        const listOnFocus = prefs.listOnFocus && here
        if (sender.frameId === 0) void this.refreshBadge(sender.tabId, address)
        void this.codeAfterPassword(sender, address, fields)
        // A report the background asked for after the address changed is of the page that was there: it is not filled again
        if (asked !== true) void this.fillOnLoad(sender, address, fields)
        return { buttons, listOnFocus }
      },

      sent: async ({ username, password, newPassword }, sender) => {
        const address = frameAddress(sender)
        const host = address === null ? null : hostOf(address)
        // A sign-up sends its new password alone; a sign-in in two steps sends the username, then the
        // password, which go together when they are of one site and close in time
        const changing = newPassword !== undefined && newPassword !== ''
        const saved = changing ? newPassword : password
        if (address === null || host === null || (username === '' && saved === '')) return
        // Never persist plaintext credentials while the vault is locked (and no sweep alarm runs)
        if (!(await this.d.core.state()).unlocked) return
        if (!(await readPrefs()).offerToSave) return
        const site = await this.siteOf(address, host)
        await tabs.update(sender.tabId, (state) => {
          this.supersedes(state, 'login')
          const before = state.pending
          // The steps of a sign-in may be on the same host, or on a host and its parent (login.example.com, then example.com), for as
          // long as an offer is kept. Two subdomains of one site (accounts.example.com, then mail.example.com) are joined only when
          // the second step comes within a minute: where the name is not on the Public Suffix List they are two people's, and a
          // minute is too short for a person to be on the other's page by chance.
          const joins =
            before !== undefined &&
            (before.site ?? before.host) === site &&
            before.prompted !== true &&
            now() - before.at < (sameOrParentHost(before.host, host) ? keepMs : otherHostMs)
          const named = username !== '' ? username : joins ? before.username : ''
          state.pending = {
            username: named,
            password: saved !== '' ? saved : joins ? before.password : '',
            // A form that changes a password sends the current one too: with no username to go by, it says which login this is
            ...(named === '' && changing && password !== '' ? { previous: password } : {}),
            frameId: sender.frameId,
            address,
            host,
            site,
            at: now(),
          }
        })
        // A page that doesn't go on to another (a form that vanished) is asked soon; one that
        // does, when it has loaded
        setTimeout(() => {
          if (!this.loading.has(sender.tabId)) void this.promptIfDue(sender.tabId)
        }, promptAfterMs)
      },

      cardSent: async (sent, sender) => {
        const address = frameAddress(sender)
        const host = address === null ? null : hostOf(address)
        if (address === null || host === null) return
        // A full number and a code are never kept while the vault is locked
        if (!(await this.d.core.state()).unlocked) return
        if (!(await readPrefs()).offerToSave) return
        const pending = pendingCardOf(sent, { frameId: sender.frameId, address, host }, now())
        if (pending === null) return
        pending.site = await this.siteOf(address, host)
        await tabs.update(sender.tabId, (state) => {
          this.supersedes(state, 'card')
          state.pendingCard = pending
        })
        // As for a login: a page that doesn't go on to another is asked soon, one that does when it has loaded
        setTimeout(() => {
          if (!this.loading.has(sender.tabId)) void this.promptIfDue(sender.tabId)
        }, promptAfterMs)
      },

      identitySent: async (sent, sender) => {
        const address = frameAddress(sender)
        const host = address === null ? null : hostOf(address)
        if (address === null || host === null) return
        if (!(await this.d.core.state()).unlocked) return
        if (!(await readPrefs()).offerToSave) return
        const pending = pendingIdentityOf(sent, { frameId: sender.frameId, address, host }, now())
        if (pending === null) return
        pending.site = await this.siteOf(address, host)
        await tabs.update(sender.tabId, (state) => {
          this.supersedes(state, 'identity')
          state.pendingIdentity = pending
        })
        setTimeout(() => {
          if (!this.loading.has(sender.tabId)) void this.promptIfDue(sender.tabId)
        }, promptAfterMs)
      },

      openMenu: async ({ fieldId, via }, sender) => {
        const state = await tabs.get(sender.tabId)
        if (!state.frames[sender.frameId]?.fields.some((field) => field.id === fieldId))
          throw new BackgroundError('unknownField')
        const token = randomToken()
        await tabs.update(sender.tabId, (s) => {
          s.menu = {
            frameId: sender.frameId,
            fieldId,
            token,
            at: now(),
            ...(via === undefined ? {} : { via }),
          }
        })
        return { token }
      },

      closeMenu: async ({ token }, sender) => {
        await tabs.update(sender.tabId, (s) => {
          if (s.menu?.frameId === sender.frameId && s.menu.token === token) delete s.menu
          if (sender.frameId === 0 && s.savePrompt?.token === token) {
            // Closed without an answer (an answer has taken the offer and the grant already): not shown again
            const { kind } = s.savePrompt
            const held =
              kind === 'login'
                ? s.pending
                : kind === 'card'
                  ? s.pendingCard
                  : kind === 'identity'
                    ? s.pendingIdentity
                    : undefined
            if (held !== undefined) held.closed = true
            delete s.savePrompt
          }
        })
      },

      // Passkeys (docs/plans/add-passkeys.md)
      passkeyBegin: async (message, sender) => this.passkeys.begin(sender, message),
      passkeyCancel: async ({ id }, sender) => this.passkeys.cancel(sender, id),
      passkeyStatus: async (_message, sender) => ({ active: await this.passkeys.status(sender) }),
    }
  }

  /**
   * Fill on page load, which the person turned on (Settings › Pages; off by default, the browser-autofill spec's one exception to "nothing
   * fills without a click"): a https page's top frame with a sign-in form that the vault has exactly one login for fills that login, once
   * for each page. Never on a look-alike address or an excluded site, in a tab behind another, while the vault is locked, or on a form
   * that makes a new password (a sign-up).
   */
  private async fillOnLoad(
    sender: ContentSender,
    address: string | null,
    fields: { id: string; kind: string }[],
  ): Promise<void> {
    let key: string | undefined
    let filling = false
    try {
      if (sender.frameId !== 0 || address === null || !address.startsWith('https://')) return
      if (!fields.some((field) => field.kind === 'password')) return
      if (fields.some((field) => field.kind === 'newPassword')) return
      // The page is claimed before anything is awaited: two reports of the same document must not both fill it
      // A document is told apart by the browser's id for it, which a change of address inside it (a single-page site) keeps; with no
      // id (Safari) the address stands in, and a change of address starts over
      const docKey =
        sender.documentId === undefined
          ? `${sender.tabId}:~${address}`
          : `${sender.tabId}:${sender.documentId}`
      if (this.autoFilled.has(docKey)) return
      if (this.autoFilled.size > 200) this.autoFilled.clear()
      key = docKey
      this.autoFilled.add(docKey)
      // A restarted worker lost its in-memory set: check what session storage kept for this document
      const already = await this.serialAutoFilled(async () =>
        (await this.readAutoFilled()).includes(docKey),
      )
      if (already) {
        key = undefined
        return
      }
      const { core } = this.d
      if (!(await core.state()).unlocked || (await core.settings()).fillOnLoad !== true) return
      const host = hostOf(address)
      if (host === null || (await isExcludedAnywhere(host))) return
      // The login's own rule, not what "Always suggest here" added: exactly one login matches
      const match = await core.match(address)
      const loginId = match.logins[0]
      if (match.lookAlikeOf !== undefined || match.logins.length !== 1 || loginId === undefined)
        return
      const tab = await chrome.tabs.get(sender.tabId).catch(() => undefined)
      if (tab?.active !== true) return
      filling = true
      await this.rememberAutoFilled(key)
      await this.filler.fill({ tabId: sender.tabId, frameId: 0, loginId }, false, false, true)
    } catch {
      // The page went on, or the fill refused: the person fills it by hand as before
    } finally {
      // A page that was not filled (locked, off, a tab behind another, no single login) is looked at again at its next report
      if (key !== undefined && !filling) this.autoFilled.delete(key)
    }
  }

  private serialAutoFilled<T>(work: () => Promise<T>): Promise<T> {
    const next = this.autoFilledChain.then(work, work)
    this.autoFilledChain = next.catch(() => undefined)
    return next
  }

  /** None where content scripts may read the session (Safari): the in-memory set is then all there is. */
  private async readAutoFilled(): Promise<string[]> {
    if (!this.d.vault.sessionTrusted) return []
    const kept: Record<string, unknown> = await chrome.storage.session
      .get(autoFilledKey)
      .catch(() => ({}))
    const stored = kept[autoFilledKey]
    return Array.isArray(stored) ? stored.filter((v): v is string => typeof v === 'string') : []
  }

  private rememberAutoFilled(key: string): Promise<void> {
    if (!this.d.vault.sessionTrusted) return Promise.resolve()
    return this.serialAutoFilled(async () => {
      const list = await this.readAutoFilled()
      if (list.includes(key)) return
      const next = list.length >= 200 ? [...list.slice(-199), key] : [...list, key]
      await chrome.storage.session.set({ [autoFilledKey]: next }).catch(() => undefined)
    })
  }

  /**
   * The documents of a tab that fill on page load handled are forgotten when it closes. A change of address does not forget a
   * document that has an id: it is the same document, and filling it again would be filling a page that did not load. [byAddress]
   * forgets only those kept by address, for a browser that gives no document id.
   */
  private async forgetAutoFilled(tabId: number, byAddress = false): Promise<void> {
    const start = byAddress ? `${tabId}:~` : `${tabId}:`
    for (const key of this.autoFilled) if (key.startsWith(start)) this.autoFilled.delete(key)
    await this.serialAutoFilled(async () => {
      const list = await this.readAutoFilled()
      const kept = list.filter((key) => !key.startsWith(start))
      if (kept.length !== list.length)
        await chrome.storage.session.set({ [autoFilledKey]: kept }).catch(() => undefined)
    })
  }

  /** After a login with a linked code filled: the next code field on its site offers the code. */
  private async codeAfterPassword(
    sender: ContentSender,
    address: string | null,
    fields: { id: string; kind: string }[],
  ): Promise<void> {
    const { tabs, core, now } = this.d
    try {
      const after = (await tabs.get(sender.tabId)).after
      const code = fields.find((field) => field.kind === 'code')
      if (after === undefined || code === undefined || address === null) return
      if (now() - after.at > keepMs) return await this.dropAfter(sender.tabId)
      if (!(await core.state()).unlocked) return
      if (!(await siteMatch(core, address)).logins.includes(after.loginId)) return
      // The page may report twice at once (by itself, and because it was asked to): the first takes it
      const taken = await tabs.update(sender.tabId, (state) => {
        const mine = state.after !== undefined
        delete state.after
        return mine
      })
      if (!taken) return
      const message: ToContent = { kind: 'openMenu', fieldId: code.id }
      await chrome.tabs.sendMessage(sender.tabId, message, { frameId: sender.frameId })
    } catch {
      // The page went on meanwhile
    }
  }

  private dropAfter(tabId: number): Promise<void> {
    return this.d.tabs.update(tabId, (state) => {
      delete state.after
    })
  }

  /* ------------------------------------------------------------------------------------------- */
  /* Saving logins (decision 10)                                                                   */
  /* ------------------------------------------------------------------------------------------- */

  /** The registrable site of a page, as the core matches it; the host itself for an address it has no site for (an IP). */
  private async siteOf(address: string, host: string): Promise<string> {
    const { site } = await this.d.core.match(address)
    return site === '' ? host : site
  }

  /** What the vault says to a sent form: nothing, "Save to Klavidor?", or "Update in Klavidor?". */
  private async offerFor(pending: PendingLogin): Promise<PendingSave | null> {
    const { core, now } = this.d
    if (now() - pending.at > keepMs || pending.password === '') return null
    if (!(await core.state()).unlocked) return null
    if (!(await core.settings()).offerToSave || (await isNeverSave(pending.host))) return null
    const match = await core.match(pending.address)
    const site = match.site === '' ? pending.host : match.site
    const onSite = (await core.logins()).filter((login) => match.logins.includes(login.id))
    if (pending.username === '') return this.offerWithoutUsername(pending, site, onSite)
    // A site's account is the same whatever the case the form was typed in
    const name = pending.username.toLowerCase()
    const same = onSite.filter((login) => login.username.toLowerCase() === name)
    if (same.length === 0) return { site, username: pending.username }
    for (const login of same)
      if ((await core.revealLogin(login.id)).password === pending.password) return null
    // A login of a space the person may only view is not theirs to update (docs/plans/add-spaces.md)
    const editable = same.filter((login) => login.space?.canEdit !== false)
    // "Bob" and "bob" both there: the one typed the same way, else none (nothing says which is meant)
    const exact = editable.filter((login) => login.username === pending.username)
    const target = exact.length === 1 ? exact[0] : editable.length === 1 ? editable[0] : undefined
    return target === undefined ? null : { site, username: target.username, updateOf: target.id }
  }

  /**
   * A password with no username (a second step that lost its first, a change of password on a page with no username field) is
   * never a new login. It updates the login whose password was the form's current one, when that is exactly one login and the person
   * may edit it. Nothing else names a login: a site's one login is not a reason to overwrite it with a password the form may be
   * setting for another account.
   */
  private async offerWithoutUsername(
    pending: PendingLogin,
    site: string,
    onSite: LoginView[],
  ): Promise<PendingSave | null> {
    const { core } = this.d
    const passwords = new Map<string, string>()
    for (const login of onSite) passwords.set(login.id, (await core.revealLogin(login.id)).password)
    if (onSite.some((login) => passwords.get(login.id) === pending.password)) return null
    // The current password names its login among all of the site's, a login the person may only view (docs/plans/add-spaces.md)
    // included: a view-only login's change is not an excuse to overwrite another one
    const owners =
      pending.previous === undefined
        ? []
        : onSite.filter((login) => passwords.get(login.id) === pending.previous)
    const target = owners.length === 1 && owners[0].space?.canEdit !== false ? owners[0] : undefined
    return target === undefined ? null : { site, username: target.username, updateOf: target.id }
  }

  /** Saves or updates, from what the vault holds now and not from what the prompt said. */
  private async save(pending: PendingLogin): Promise<void> {
    const { core } = this.d
    await this.needOpen()
    const offer = await this.offerFor(pending)
    if (offer === null) return
    if (offer.updateOf === undefined) {
      await core.saveLogin(null, {
        name: pending.host.replace(/^www\./, ''),
        username: pending.username,
        password: pending.password,
        websites: [websiteOf(pending.address) ?? pending.host],
        fromAutofill: true,
      })
    } else {
      const login = (await core.logins()).find((l) => l.id === offer.updateOf)
      if (login === undefined) return
      await core.saveLogin(login.id, {
        name: login.name,
        username: login.username,
        password: pending.password,
        websites: login.websites,
        tags: login.tags,
        ...(login.note === undefined ? {} : { note: login.note }),
      })
    }
    await this.forgetRecent(pending.password)
    await this.changed()
  }

  /**
   * The offers a tab holds as they stand now, newest first: a sent login, card and identity the vault has something to say to. One
   * that has waited too long, or that the vault already holds, is dropped. Nothing is dropped, or offered, while the vault is
   * locked: locking has cleared them already.
   */
  private async offersIn(tabId: number): Promise<Offer[]> {
    const { tabs, core, now } = this.d
    if (!(await core.state()).unlocked) return []
    const held = await tabs.get(tabId)
    const offers: Offer[] = []
    const drop: ('pending' | 'pendingCard' | 'pendingIdentity')[] = []
    if (held.pending !== undefined) {
      // A first step with the username alone waits for the password
      if (now() - held.pending.at > keepMs) drop.push('pending')
      else if (held.pending.password !== '') {
        const offer = await this.offerFor(held.pending)
        if (offer === null) drop.push('pending')
        else
          offers.push({
            kind: 'login',
            at: held.pending.at,
            prompted: held.pending.prompted === true,
            closed: held.pending.closed === true,
            site: held.pending.site,
            offer,
          })
      }
    }
    if (held.pendingCard !== undefined) {
      const offer = await offerForCard(core, held.pendingCard, now())
      if (offer === null) drop.push('pendingCard')
      else
        offers.push({
          kind: 'card',
          at: held.pendingCard.at,
          prompted: held.pendingCard.prompted === true,
          closed: held.pendingCard.closed === true,
          site: held.pendingCard.site,
          offer,
        })
    }
    if (held.pendingIdentity !== undefined) {
      const offer = await offerForIdentity(core, held.pendingIdentity, now())
      if (offer === null) drop.push('pendingIdentity')
      else
        offers.push({
          kind: 'identity',
          at: held.pendingIdentity.at,
          prompted: held.pendingIdentity.prompted === true,
          closed: held.pendingIdentity.closed === true,
          site: held.pendingIdentity.site,
          offer,
        })
    }
    if (drop.length > 0)
      await tabs.update(tabId, (state) => {
        for (const key of drop) delete state[key]
      })
    return offers.sort((a, b) => b.at - a.at)
  }

  /**
   * A form was sent and the page has gone on (or gone quiet): the prompt for the newest offer not asked yet, if there is one.
   * With [again], the page is one the tab loaded after that: an offer asked already comes back when it is of this page's site,
   * was sent less than two minutes ago and its prompt was not closed or answered, so a sign-in that goes through redirects or a
   * "Signing in…" page doesn't lose it.
   */
  private async promptIfDue(tabId: number, again = false): Promise<void> {
    const offers = await this.offersIn(tabId)
    if (offers.length === 0) return
    let next = offers.find((offer) => !offer.prompted)
    if (next === undefined && again) {
      const site = await this.siteOfTab(tabId)
      if (site !== '')
        next = offers.find(
          (offer) =>
            offer.prompted &&
            !offer.closed &&
            offer.site === site &&
            this.d.now() - offer.at < reshowMs,
        )
      // `complete` is also an iframe loading or a single-page site changing its address, with the prompt still there: a new one
      // would only replace it (and a press on the old one would carry a secret that is gone)
      if (next !== undefined && (await this.promptShown(tabId))) return
    }
    if (next === undefined) return
    const { kind } = next
    // A new secret each time: the prompt that was on the last page is gone, and only this one may answer
    const token = randomToken()
    await this.d.tabs.update(tabId, (state) => {
      const held =
        kind === 'login'
          ? state.pending
          : kind === 'card'
            ? state.pendingCard
            : state.pendingIdentity
      if (held !== undefined) held.prompted = true
      state.savePrompt = { token, at: this.d.now(), kind }
    })
    const message: ToContent = { kind: 'savePrompt', token }
    await chrome.tabs.sendMessage(tabId, message, { frameId: 0 }).catch(() => undefined)
  }

  /** The registrable site of the page the tab is on now, or '' when it has none the extension may read. */
  private async siteOfTab(tabId: number): Promise<string> {
    try {
      const address = (await chrome.tabs.get(tabId).catch(() => undefined))?.url
      const host = address === undefined ? null : hostOf(address)
      return address === undefined || host === null ? '' : await this.siteOf(address, host)
    } catch {
      return ''
    }
  }

  /** Whether the tab's top frame has a save prompt or a passkey card on show. */
  private async promptShown(tabId: number): Promise<boolean> {
    const message: ToContent = { kind: 'promptOpen' }
    const answer = (await chrome.tabs
      .sendMessage(tabId, message, { frameId: 0 })
      .catch(() => undefined)) as { ok?: boolean } | undefined
    return answer?.ok === true
  }

  /* ------------------------------------------------------------------------------------------- */
  /* The browser's events                                                                          */
  /* ------------------------------------------------------------------------------------------- */

  /** Installed, updated, or the browser started: the right-click menu, and the script for the access held. */
  async setup(): Promise<void> {
    await createMenus()
    await syncContentScripts()
    await syncPasskeyScripts().catch(() => false)
  }

  /** The server's live socket says something changed: a sync, and a look at whether a contact has asked for access. */
  async onSyncNudge(): Promise<void> {
    await Promise.all([
      this.d.sync.run(false, true).then(() => this.d.sync.showIcon()),
      this.account.checkRecovery(),
    ])
  }

  async onAlarm(alarm: { name: string }): Promise<void> {
    if (alarm.name === idleAlarm || alarm.name === beatAlarm)
      await this.d.autoLock.alarm(alarm.name)
    await this.d.sync.alarm(alarm.name)
    await this.d.clipboard.alarm(alarm.name)
    await this.account.alarm(alarm.name)
    // What a tab kept to offer to save does not outlast the offer (a card is a full number and a code)
    await this.d.tabs.sweep(this.d.now())
  }

  /** A notification about a device waiting for approval was clicked. */
  onNotificationClicked(id: string): Promise<void> {
    return this.account.notificationClicked(id)
  }

  onOnline(): Promise<void> {
    return this.d.sync.online()
  }

  onIdle(state: string): Promise<void> {
    return this.d.autoLock.idleState(state)
  }

  async onTabUpdated(tabId: number, change: { status?: string; url?: string }): Promise<void> {
    if (change.status === 'loading') {
      this.loading.add(tabId)
      // Another page: what its frames reported before is not its any more
      if (change.url !== undefined) {
        // Both are put in line at once: a quick new page may report, and open a list, while the storage is waited for
        await Promise.all([this.d.tabs.forgetFrames(tabId), this.forgetAutoFilled(tabId, true)])
        // The browser says the same of a single-page site changing its address, whose documents stay: their frames say their fields
        // again, or the button's menu finds none. A new document's script reports by itself; one that is gone answers nothing
        void chrome.tabs
          .sendMessage(tabId, { kind: 'report' } satisfies ToContent)
          .catch(() => undefined)
        // Requests of a document that is gone are over; a single-page site's, whose document stays, are not
        await this.passkeys.reap(tabId)
      }
    } else if (change.status === 'complete') {
      this.loading.delete(tabId)
      await this.passkeys.reap(tabId)
      void this.refreshBadge(tabId)
      await this.promptIfDue(tabId, true)
    }
  }

  onTabActivated(tabId: number): Promise<void> {
    return this.refreshBadge(tabId)
  }

  async onTabRemoved(tabId: number): Promise<void> {
    this.loading.delete(tabId)
    await this.forgetAutoFilled(tabId)
    await this.d.tabs.remove(tabId)
    await this.passkeys.forgetTab(tabId)
  }

  /** The permissions changed: the content script follows the access to all sites. */
  async onPermissionsChanged(): Promise<void> {
    await syncContentScripts()
    await syncPasskeyScripts().catch(() => false)
  }

  /** A right-click menu item was used on an editable field. */
  async onMenuClicked(info: chrome.contextMenus.OnClickData, tab?: chrome.tabs.Tab): Promise<void> {
    if (info.menuItemId === imageMenuId) {
      try {
        await this.images.fromMenu(info, tab)
      } catch {
        await this.sayImage('unreadable')
      }
      return
    }
    const item = menuItems[String(info.menuItemId)]
    const tabId = tab?.id
    if (item === undefined || tabId === undefined) return
    const frameId = info.frameId ?? 0
    const url = frameId === 0 ? (info.frameUrl ?? info.pageUrl ?? tab?.url) : info.frameUrl
    try {
      await this.rightClick(item.action, tabId, frameId, url)
    } catch {
      // The page went on, or isn't one the script can enter
    }
  }

  /** Tells the person that an image gave no code to add, in a notification (a browser without them, Safari, says nothing). */
  private async sayImage(problem: ImageProblem): Promise<void> {
    const text = (name: string): string => chrome.i18n.getMessage(name) || name
    await chrome.notifications
      ?.create('kemlock-image-code', {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icons/kemlock-128.png'),
        title: text('bgMenuAddCode'),
        message: text(`bgImage_${problem}`),
        priority: 1,
      })
      .catch(() => undefined)
  }

  /** Asks the frame which field the right-click was on, giving it the script first if it has none. */
  private async askTarget(
    tabId: number,
    frameId: number,
    kind: 'contextTarget' | 'focusTarget' = 'contextTarget',
  ) {
    const ask = async () =>
      parseContextTarget(
        await chrome.tabs.sendMessage(tabId, { kind } satisfies ToContent, {
          frameId,
        }),
      )
    try {
      return await ask()
    } catch {
      // No script in the frame yet: the click gave the tab to activeTab, so it goes in now
      await injectContentScript(tabId, [frameId])
      return ask()
    }
  }

  /**
   * Fill card or Fill identity on a field: the card fields of that frame, or the identity fields of it, as the menu would offer
   * them. With one card (or identity) it fills, under the frame gate (decision 1); otherwise, or when the gate asks the person,
   * it opens the menu on the field.
   */
  private async rightClickForm(
    action: 'card' | 'identity',
    tabId: number,
    frameId: number,
    target: ContextTarget,
    unlocked: boolean,
  ): Promise<void> {
    const { core, tabs } = this.d
    const fields = ((await tabs.get(tabId)).frames[frameId]?.fields ?? []).filter(
      (field) => field.kind === action,
    )
    // The field right-clicked, when it is one of the form's; else the form's first
    const own = fields.find((field) => field.id === target.fieldId) ?? fields[0]
    if (own === undefined) return
    const open = () =>
      chrome.tabs.sendMessage(
        tabId,
        { kind: 'openMenu', fieldId: own.id, via: 'key' } satisfies ToContent,
        {
          frameId,
        },
      )
    if (!unlocked) return void (await open())
    await this.touch()
    try {
      const items = action === 'card' ? await core.cards() : await core.identities()
      if (items.length === 1) {
        const base = { tabId, frameId, fieldId: own.id }
        return await this.filler.fill(
          action === 'card'
            ? { ...base, cardId: items[0].id }
            : { ...base, identityId: items[0].id },
          false,
        )
      }
    } catch {
      // The gate asked for the person's confirmation, or the page went on: the menu lets them choose
    }
    await open()
  }

  private async rightClick(
    action: MenuAction,
    tabId: number,
    frameId: number,
    url: string | undefined,
  ): Promise<void> {
    const target = await this.askTarget(tabId, frameId)
    if (target === null) return
    await this.applyTarget(action, tabId, frameId, url, target)
  }

  /** The action of the right-click menu (or of a shortcut) on the field [target] a frame named. */
  private async applyTarget(
    action: MenuAction,
    tabId: number,
    frameId: number,
    url: string | undefined,
    target: ContextTarget,
  ): Promise<void> {
    const { core, tabs } = this.d
    const address = url === undefined ? null : frameAddress({ url, origin: null })
    // The frame knows this field now, so a fill may name it
    await tabs.update(tabId, (state) => {
      const known = state.frames[frameId]
      const frame =
        known !== undefined && known.address === address
          ? known
          : { origin: null, address, fields: [] }
      // The field's form is as the frame last reported it: the target names no form
      const form = frame.fields.find((field) => field.id === target.fieldId)?.form
      frame.fields = [
        ...frame.fields.filter((field) => field.id !== target.fieldId),
        {
          id: target.fieldId,
          kind: target.kind,
          ...(form === undefined ? {} : { form }),
          ...(target.boxes === undefined ? {} : { boxes: target.boxes }),
          ...(target.rules === undefined ? {} : { rules: target.rules }),
          ...(target.part === undefined ? {} : { part: target.part }),
          ...(target.group === undefined ? {} : { group: target.group }),
        },
      ]
      state.frames[frameId] = frame
    })
    const openMenu = () =>
      chrome.tabs.sendMessage(
        tabId,
        { kind: 'openMenu', fieldId: target.fieldId, via: 'key' } satisfies ToContent,
        {
          frameId,
        },
      )
    if (action === 'card' || action === 'identity')
      return this.rightClickForm(action, tabId, frameId, target, (await core.state()).unlocked)
    if (!(await core.state()).unlocked) return void (await openMenu())
    await this.touch()
    const match = await siteMatch(core, address)
    const base = { tabId, frameId, fieldId: target.fieldId }
    try {
      if (action === 'login' && match.logins.length === 1)
        return await this.filler.fill({ ...base, loginId: match.logins[0] }, false)
      if (action === 'code' && match.codes.length === 1)
        return await this.filler.fill({ ...base, codeId: match.codes[0] }, false)
      if (action === 'newPassword') {
        const newPassword = await core.generate({
          mode: 'random',
          length: 20,
          ...(target.rules ? { siteRules: target.rules } : {}),
        })
        return await this.filler.fill({ ...base, newPassword }, false)
      }
    } catch {
      // The fill refused: the menu lets the person pick
    }
    await openMenu()
  }

  /* ------------------------------------------------------------------------------------------- */
  /* Keyboard shortcuts (manifest `commands`)                                                      */
  /* ------------------------------------------------------------------------------------------- */

  /**
   * A shortcut of the manifest was pressed (`_execute_action`, which opens the popup, is the browser's own). Fill login and Fill code
   * go to the field the person is in, else to the page; New password to the field they are in; Lock locks. While the vault is locked
   * the popup opens to unlock it, and the shortcut goes on when it has.
   */
  async onCommand(command: string, tab?: chrome.tabs.Tab): Promise<void> {
    const action = commandActions[command]
    if (action === undefined) return
    try {
      if (action === 'lock') return await this.d.vault.lock()
      const target = tab ?? (await chrome.tabs.query({ active: true, currentWindow: true }))[0]
      const tabId = target?.id
      if (tabId === undefined) return
      const state = await this.d.core.state()
      if (!state.exists || !state.unlocked) {
        if (state.exists) this.waiting = { action, tabId, at: this.d.now() }
        return await openPopup(tabId)
      }
      await this.touch()
      await this.runCommand(action, tabId)
    } catch {
      // The page went on, or isn't one the script can enter
    }
  }

  /** The vault opened: a shortcut that waited for it goes on, if it is still wanted and its tab is still there. */
  private async continueCommand(): Promise<void> {
    const waiting = this.waiting
    this.waiting = undefined
    if (waiting === undefined || this.d.now() - waiting.at > commandWaitMs) return
    try {
      if (await chrome.tabs.get(waiting.tabId).catch(() => undefined)) {
        await this.runCommand(waiting.action, waiting.tabId)
      }
    } catch {
      // The page went on
    }
  }

  /** The field the person is in, in whichever frame of the tab it is, with that frame. */
  private async focusedField(
    tabId: number,
  ): Promise<{ frameId: number; target: ContextTarget } | null> {
    const known = Object.keys((await this.d.tabs.get(tabId)).frames).map(Number)
    for (const frameId of [...new Set([0, ...known])]) {
      try {
        const target = await this.askTarget(tabId, frameId, 'focusTarget')
        if (target !== null) return { frameId, target }
      } catch {
        // A frame with no script, or that went away: the next
      }
    }
    return null
  }

  /** Runs a shortcut's action in a tab, with the vault open. */
  private async runCommand(action: CommandAction, tabId: number): Promise<void> {
    if (action === 'lock') return this.d.vault.lock()
    const { core } = this.d
    const tab = await chrome.tabs.get(tabId)
    const focused = await this.focusedField(tabId)
    if (action === 'newPassword') {
      // A new password goes in the field the person is in, and nowhere else
      if (focused === null) return void (await this.sayCommand('bgCommand_noField'))
      return this.applyTarget(
        'newPassword',
        tabId,
        focused.frameId,
        await this.frameUrl(tabId, focused.frameId, tab),
        focused.target,
      )
    }
    if (focused !== null)
      return this.applyTarget(
        action,
        tabId,
        focused.frameId,
        await this.frameUrl(tabId, focused.frameId, tab),
        focused.target,
      )
    // No field in focus: the page's own form, when the vault has one item for the site; else the person chooses in the popup
    const match = await siteMatch(core, tab.url ?? null)
    const ids = action === 'login' ? match.logins : match.codes
    if (ids.length === 1) {
      try {
        await this.filler.fill(
          action === 'login' ? { tabId, loginId: ids[0]! } : { tabId, codeId: ids[0]! },
          false,
          true,
        )
        return
      } catch {
        // A frame or an http page the person must say yes to, or no form: the popup shows which
      }
    }
    await openPopup(tabId)
  }

  /** The address of a frame the tab holds, or the tab's own for its top frame. */
  private async frameUrl(
    tabId: number,
    frameId: number,
    tab: chrome.tabs.Tab,
  ): Promise<string | undefined> {
    if (frameId === 0) return tab.url
    return (await this.d.tabs.get(tabId)).frames[frameId]?.address ?? undefined
  }

  /** Tells the person why a shortcut did nothing, in a notification (Safari has none). */
  private async sayCommand(name: string): Promise<void> {
    const text = (key: string): string => chrome.i18n.getMessage(key) || key
    await chrome.notifications
      ?.create('kemlock-command', {
        type: 'basic',
        iconUrl: chrome.runtime.getURL('icons/kemlock-128.png'),
        title: text('extName'),
        message: text(name),
        priority: 1,
      })
      .catch(() => undefined)
  }
}

/** The pieces the background is made of, around a core. */
export interface BackgroundOptions {
  now?: () => number
  /** Where the clipboard is: the offscreen document (Chrome, Edge) unless told otherwise (Firefox). */
  clipboard?: ClipboardBackend
  /** Whether the screen is locked, from a browser with no `idle` API to hear it from (Safari). */
  screenLocked?: () => Promise<boolean>
}

/** Builds the background over the core and takes an open vault back from the session. */
export async function createBackground(
  core: CoreApi,
  options: BackgroundOptions = {},
): Promise<Background> {
  const now = options.now ?? (() => Date.now())
  const toolbar = new Toolbar()
  const tabs = new TabStore()
  const sync = new SyncScheduler(core, toolbar, now)
  // index.ts gives Chrome and Edge the offscreen backend; a build for Firefox must not even name it
  const backend = options.clipboard ?? directBackend()
  const clipboard = new ClipboardManager(backend, now)
  const vault = new VaultSession(core, toolbar, sync, tabs)
  const autoLock = new AutoLock(
    options.screenLocked === undefined
      ? chromeAutoLockHost
      : { ...chromeAutoLockHost, screenLocked: options.screenLocked },
    async () => {
      try {
        const settings = await core.settings()
        return { idleMinutes: settings.autoLockMinutes, lockOnSleep: settings.lockOnSleep }
      } catch {
        return defaultAutoLockSettings
      }
    },
    () => vault.lock(),
  )
  vault.autoLock = autoLock
  const bg = new Background({ core, tabs, toolbar, sync, clipboard, autoLock, vault, now })
  await bg.init()
  return bg
}
