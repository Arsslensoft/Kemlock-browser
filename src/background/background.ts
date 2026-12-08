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
import type { Deps } from './deps'
import { BackgroundError } from './errors'
import { Filler } from './fill'
import { browserExtensionId } from './identity'
import { copyText, itemCopies, itemHandlers } from './items'
import { detect } from '../shared/capabilities'
import { ItemFileHandles, itemFileHandlers } from './item-files'
import { createMenus, menuItems, type MenuAction } from './menus'
import { passkeyUnlockHandlers } from './passkey-unlock'
import { keysPageHandlers } from './keys'
import { PasskeyProvider } from './passkey-provider'
import { isOffHere, mirrorPasskeyPrefs, setOffHere } from './passkey-prefs'
import { syncPasskeyScripts } from './passkey-scripts'
import { forgetPick, pickedHosts } from './picks'
import { isNeverSave, mirrorPrefs, neverSave, readPrefs } from './prefs'
import type { Handlers } from './router'
import { frameAddress, type ContentSender, type ExtensionPage, type PageSender } from './senders'
import { sendsHandlers } from './sends'
import { allSitesGranted, injectContentScript, syncContentScripts } from './site-access'
import { refuseHidden, spacePageHandlers } from './spaces'
import { hostOf, siteMatch } from './site'
import { SyncScheduler } from './sync'
import { keepMs, TabStore, type PendingLogin } from './tabs'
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
]
const menuAndPopup: readonly ExtensionPage[] = ['popup', 'menu']
const menuOnly: readonly ExtensionPage[] = ['menu']

/** How long an opened menu or save prompt grant remains valid, and how soon a use counts again as activity. */
export const menuGraceMs = 60_000
const touchEveryMs = 5000
/** The wait after a form is sent before a prompt on a page that didn't navigate. */
const promptAfterMs = 2500

/** A 128-bit unpredictable secret for a menu or save prompt, delivered only inside the content script's isolated world. */
const randomToken = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')

/** What a tab offers to save: its kind, when it was sent, whether the prompt was shown already, and what the prompt says. */
interface Offer {
  kind: 'login' | 'card' | 'identity'
  at: number
  prompted: boolean
  offer: PendingSave
}

const backupKey = 'kemlock_backup_used'
const unknownMatch = (site: string): SiteMatch => ({ site, logins: [], codes: [] })

export class Background {
  readonly handlers: Handlers
  private readonly filler: Filler
  private readonly passkeys: PasskeyProvider
  /** The account's own calls and its approval watcher (account.ts). */
  private readonly account: AccountManager
  /** The staged and opened files each page made, let go when its port closes (item-files.ts). */
  readonly fileHandles: ItemFileHandles
  private lastTouch = 0
  /** Tabs that are loading a page right now. */
  private readonly loading = new Set<number>()
  /** In-memory backup code fallback when `storage.session` is not restricted to trusted contexts (Safari). */
  private backupMemory: { serviceId: string; code: string; at: number } | undefined

  constructor(private readonly d: Deps) {
    this.filler = new Filler(d)
    // Locking ends every request that waits for the person and clears backup code cache
    d.vault.afterLock = async () => {
      await this.passkeys.locked()
      await chrome.storage.session.remove(backupKey).catch(() => undefined)
    }
    d.vault.forgetters.add(() => {
      this.backupMemory = undefined
    })
    this.passkeys = new PasskeyProvider(d, {
      needOpen: () => this.needOpen(),
      touch: () => this.touch(),
      changed: () => this.changed(),
    })
    void this.passkeys.requests.setSessionTrusted(d.vault.sessionTrusted)
    this.account = new AccountManager(d)
    // The live socket nudges a sync (and a look at the approvals) at once; the alarms stay as the floor
    d.sync.live = new LiveManager({
      upgrade: async () => (await d.core.liveUpgrade?.()) ?? null,
      onSync: async () => {
        await d.sync.run()
        await d.sync.showIcon()
      },
      onApproval: () => this.account.check(),
      capable: () => detect().liveHeaders && d.core.liveUpgrade !== undefined,
      now: () => d.now(),
      ping: () => void chrome.runtime.getPlatformInfo().catch(() => undefined),
    })
    this.fileHandles = new ItemFileHandles(d.core)
    this.handlers = { content: this.contentHandlers(), page: this.pageHandlers() }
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
    return { link, host: tab.url === undefined ? null : hostOf(tab.url) }
  }

  /** Kemlock was used: the idle time starts over (at most every few seconds). */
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
    await mirrorPrefs(settings)
    await mirrorPasskeyPrefs(settings)
    await syncPasskeyScripts().catch(() => false)
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (tab?.id !== undefined) void this.refreshBadge(tab.id)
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

  private async tabView(tab: chrome.tabs.Tab | undefined): Promise<TabView | undefined> {
    if (tab?.id === undefined || tab.url === undefined || hostOf(tab.url) === null) return undefined
    const match = await siteMatch(this.d.core, tab.url)
    void this.refreshBadge(tab.id, tab.url)
    return { tabId: tab.id, address: tab.url, match }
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

  /** Signed in: the first sync runs now (setup showed what it does), and the step ends with how it went. */
  private async afterSignIn(step: SignInStep): Promise<SignInStep> {
    if (step.step !== 'done') return step
    const status = await this.d.sync.run(true)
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
  ): Promise<void> {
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
  }

  /** The menu frame may list the vault or generate only while a menu was opened for its tab with its one-time secret. */
  private async authorizeList(sender: PageSender, token: string | undefined): Promise<void> {
    if (sender.page !== 'menu') return
    if (sender.tabId === undefined || token === undefined || token === '')
      throw new BackgroundError('refused')
    const grant = (await this.d.tabs.get(sender.tabId)).menu
    if (grant === undefined || grant.token !== token || this.d.now() - grant.at > menuGraceMs)
      throw new BackgroundError('refused')
  }

  /** The menu frame may unlock only with a live menu grant or a live passkey card's secret. */
  private async authorizeUnlock(sender: PageSender, token: string | undefined): Promise<void> {
    if (sender.page !== 'menu') return
    if (sender.tabId === undefined || token === undefined || token === '')
      throw new BackgroundError('refused')
    const grant = (await this.d.tabs.get(sender.tabId)).menu
    if (grant !== undefined && grant.token === token && this.d.now() - grant.at <= menuGraceMs)
      return
    if (await this.passkeys.hasToken(sender.tabId, token)) return
    throw new BackgroundError('refused')
  }

  /** The save prompt frame may ask or answer only about its own tab and with the secret minted for that prompt. */
  private async authorizeSave(
    sender: PageSender,
    tabId: number,
    token: string | undefined,
  ): Promise<void> {
    if (sender.page !== 'menu') return
    if (sender.tabId !== tabId || token === undefined || token === '')
      throw new BackgroundError('refused')
    const grant = (await this.d.tabs.get(tabId)).savePrompt
    if (grant === undefined || grant.token !== token || this.d.now() - grant.at > menuGraceMs)
      throw new BackgroundError('refused')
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
   * The next backup code of a service, marked used, and the same one for a minute: copying it and
   * marking it used, in either order, are one code and not two.
   */
  private async backupCode(serviceId: string): Promise<string> {
    const trusted = this.d.vault.sessionTrusted
    const stored = trusted
      ? ((await chrome.storage.session.get(backupKey))[backupKey] as
          { serviceId: string; code: string; at: number } | undefined)
      : this.backupMemory
    const fresh =
      stored !== undefined && stored.serviceId === serviceId && this.d.now() - stored.at < 60_000
    if (fresh) {
      // The second of the two: it takes the one the first used, and the pair is done
      if (trusted) await chrome.storage.session.remove(backupKey)
      else this.backupMemory = undefined
      return stored.code
    }
    const code = await this.d.core.useBackupCode(serviceId)
    const entry = { serviceId, code, at: this.d.now() }
    if (trusted) await chrome.storage.session.set({ [backupKey]: entry })
    else this.backupMemory = entry
    await this.changed()
    return code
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
        await this.touch()
        const active =
          message.tabId !== undefined
            ? await chrome.tabs.get(message.tabId).catch(() => undefined)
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
        if (result.ok) await this.opened()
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
        await this.touch()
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
        // A custom field of a contact, and a secret of a contact's earlier version, are copied from the keys tab too
        this.check(sender, what === 'field' || what === 'history' ? [...pages, 'keys'] : pages)
        await this.needOpen()
        await this.touch()
        let text: string | undefined
        if (what === 'username') text = (await core.revealLogin(id)).username
        else if (what === 'password') {
          await refuseHidden(core, id)
          text = (await core.revealLogin(id)).password
        } else if (what === 'code') text = (await core.liveCodes([id], now()))[0]?.code
        else if (what === 'backupCode') text = await this.backupCode(id)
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
        await this.filler.fill(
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
          },
          // Only the menu's Confirm screen, after the person saw the address, may fill an item the
          // frame's site doesn't offer; every other fill is checked against the sender's frame
          fromMenu && message.picked === true,
        )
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
        await this.backupCode(serviceId)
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
      signOut: async (_message, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        await core.signOut()
        await this.d.sync.showIcon()
      },
      account: ({ request }, sender) => this.account.handle(request, sender),

      settings: async (_message, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        return core.settings()
      },
      saveSettings: async ({ settings }, sender) => {
        this.check(sender, pages)
        await this.needOpen()
        const saved = await core.saveSettings(settings)
        await mirrorPrefs(saved)
        await mirrorPasskeyPrefs(saved)
        await syncPasskeyScripts()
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
        await this.authorizeMenu(sender, tabId, frameId, fieldId, token)
        return this.menuView(tabId, frameId, fieldId)
      },
      pendingSave: async ({ tabId, token }, sender): Promise<PendingSave | null> => {
        this.check(sender, menuAndPopup)
        await this.authorizeSave(sender, tabId, token)
        // A tab may hold a sent login, card and identity: the newest is the one the prompt shows
        return (await this.offersIn(tabId))[0]?.offer ?? null
      },
      answerSave: async ({ tabId, save, never, card, identity, token }, sender) => {
        this.check(sender, menuAndPopup)
        await this.authorizeSave(sender, tabId, token)
        // The answer says which offer it is for, and only that one is acted on
        if (card === true) {
          const sent = (await tabs.get(tabId)).pendingCard
          if (sent === undefined) return
          const offered = (await offerForCard(core, sent, now())) !== null
          await tabs.update(tabId, (state) => {
            delete state.pendingCard
            delete state.savePrompt
          })
          if (offered && never === true) await neverSave(sent.host)
          if (offered && save) {
            await this.needOpen()
            await saveCard(core, sent)
            await this.changed()
          }
          return
        }
        if (identity === true) {
          const sent = (await tabs.get(tabId)).pendingIdentity
          if (sent === undefined) return
          const offered = (await offerForIdentity(core, sent, now())) !== null
          await tabs.update(tabId, (state) => {
            delete state.pendingIdentity
            delete state.savePrompt
          })
          if (offered && never === true) await neverSave(sent.host)
          if (offered && save) {
            await this.needOpen()
            await saveIdentityFrom(core, sent)
            await this.changed()
          }
          return
        }
        const pending = (await tabs.get(tabId)).pending
        if (pending === undefined) return
        await tabs.update(tabId, (state) => {
          delete state.pending
          delete state.savePrompt
        })
        if (never === true) await neverSave(pending.host)
        if (save) await this.save(pending)
      },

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
        authorizeMenu: (sender, tabId, frameId, fieldId, token) =>
          this.authorizeMenu(sender, tabId, frameId, fieldId, token),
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
        await setOffHere(host, off)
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
  private async menuView(tabId: number, frameId: number, fieldId: string): Promise<MenuView> {
    const { core } = this.d
    const frame = (await this.d.tabs.get(tabId)).frames[frameId]
    const field = frame?.fields.find((f) => f.id === fieldId)
    if (frame === undefined || field === undefined) throw new BackgroundError('unknownField')
    await this.touch()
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

      fields: async ({ fields }, sender) => {
        const address = frameAddress(sender)
        await tabs.update(sender.tabId, (state) => {
          state.frames[sender.frameId] = {
            ...(sender.documentId === undefined ? {} : { documentId: sender.documentId }),
            url: sender.url,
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
        const buttons = (await readPrefs()).buttonsOnPages && (await allSitesGranted())
        if (sender.frameId === 0) void this.refreshBadge(sender.tabId, address)
        void this.codeAfterPassword(sender, address, fields)
        return { buttons }
      },

      sent: async ({ username, password, newPassword }, sender) => {
        const address = frameAddress(sender)
        const host = address === null ? null : hostOf(address)
        // A sign-up sends its new password alone; a sign-in in two steps sends the username, then the
        // password, which go together when they are of one site and close in time
        const saved = newPassword !== undefined && newPassword !== '' ? newPassword : password
        if (address === null || host === null || (username === '' && saved === '')) return
        // Never persist plaintext credentials while the vault is locked (and no sweep alarm runs)
        if (!(await this.d.core.state()).unlocked) return
        if (!(await readPrefs()).offerToSave) return
        await tabs.update(sender.tabId, (state) => {
          const before = state.pending
          const joins =
            before !== undefined &&
            before.host === host &&
            before.prompted !== true &&
            now() - before.at < keepMs
          state.pending = {
            username: username !== '' ? username : joins ? before.username : '',
            password: saved !== '' ? saved : joins ? before.password : '',
            frameId: sender.frameId,
            address,
            host,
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
        await tabs.update(sender.tabId, (state) => {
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
        await tabs.update(sender.tabId, (state) => {
          state.pendingIdentity = pending
        })
        setTimeout(() => {
          if (!this.loading.has(sender.tabId)) void this.promptIfDue(sender.tabId)
        }, promptAfterMs)
      },

      openMenu: async ({ fieldId }, sender) => {
        const state = await tabs.get(sender.tabId)
        if (!state.frames[sender.frameId]?.fields.some((field) => field.id === fieldId))
          throw new BackgroundError('unknownField')
        const token = randomToken()
        await tabs.update(sender.tabId, (s) => {
          s.menu = { frameId: sender.frameId, fieldId, token, at: now() }
        })
        return { token }
      },

      closeMenu: async ({ token }, sender) => {
        await tabs.update(sender.tabId, (s) => {
          if (s.menu?.frameId === sender.frameId && s.menu.token === token) delete s.menu
          if (sender.frameId === 0 && s.savePrompt?.token === token) delete s.savePrompt
        })
      },

      // Passkeys (docs/plans/add-passkeys.md)
      passkeyBegin: async (message, sender) => this.passkeys.begin(sender, message),
      passkeyCancel: async ({ id }, sender) => this.passkeys.cancel(sender, id),
      passkeyStatus: async (_message, sender) => ({ active: await this.passkeys.status(sender) }),
    }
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
      await this.dropAfter(sender.tabId)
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

  /** What the vault says to a sent form: nothing, "Save to Kemlock?", or "Update in Kemlock?". */
  private async offerFor(pending: PendingLogin): Promise<PendingSave | null> {
    const { core, now } = this.d
    if (now() - pending.at > keepMs || pending.password === '') return null
    if (!(await core.state()).unlocked) return null
    if (!(await core.settings()).offerToSave || (await isNeverSave(pending.host))) return null
    const match = await core.match(pending.address)
    const site = match.site === '' ? pending.host : match.site
    const same = (await core.logins()).filter(
      (login) => match.logins.includes(login.id) && login.username === pending.username,
    )
    if (same.length === 0) return { site, username: pending.username }
    for (const login of same)
      if ((await core.revealLogin(login.id)).password === pending.password) return null
    // A login of a space the person may only view is not theirs to update (docs/plans/add-spaces.md)
    const editable = same.filter((login) => login.space?.canEdit !== false)
    return editable[0] === undefined
      ? null
      : { site, username: pending.username, updateOf: editable[0].id }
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
        websites: [pending.host],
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
          offer,
        })
    }
    if (drop.length > 0)
      await tabs.update(tabId, (state) => {
        for (const key of drop) delete state[key]
      })
    return offers.sort((a, b) => b.at - a.at)
  }

  /** A form was sent and the page has gone on (or gone quiet): the prompt for the newest offer not asked yet, if there is one. */
  private async promptIfDue(tabId: number): Promise<void> {
    const next = (await this.offersIn(tabId)).find((offer) => !offer.prompted)
    if (next === undefined) return
    const token = randomToken()
    await this.d.tabs.update(tabId, (state) => {
      const held =
        next.kind === 'login'
          ? state.pending
          : next.kind === 'card'
            ? state.pendingCard
            : state.pendingIdentity
      if (held !== undefined) held.prompted = true
      state.savePrompt = { token, at: this.d.now() }
    })
    const message: ToContent = { kind: 'savePrompt', token }
    await chrome.tabs.sendMessage(tabId, message, { frameId: 0 }).catch(() => undefined)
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

  onIdle(state: string): Promise<void> {
    return this.d.autoLock.idleState(state)
  }

  async onTabUpdated(tabId: number, change: { status?: string; url?: string }): Promise<void> {
    if (change.status === 'loading') {
      this.loading.add(tabId)
      // Another page: what its frames reported before is not its any more
      if (change.url !== undefined) {
        await this.d.tabs.forgetFrames(tabId)
        // Requests of a document that is gone are over; a single-page site's, whose document stays, are not
        await this.passkeys.reap(tabId)
      }
    } else if (change.status === 'complete') {
      this.loading.delete(tabId)
      await this.passkeys.reap(tabId)
      void this.refreshBadge(tabId)
      await this.promptIfDue(tabId)
    }
  }

  onTabActivated(tabId: number): Promise<void> {
    return this.refreshBadge(tabId)
  }

  async onTabRemoved(tabId: number): Promise<void> {
    this.loading.delete(tabId)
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

  /** Asks the frame which field the right-click was on, giving it the script first if it has none. */
  private async askTarget(tabId: number, frameId: number) {
    const ask = async () =>
      parseContextTarget(
        await chrome.tabs.sendMessage(tabId, { kind: 'contextTarget' } satisfies ToContent, {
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
      chrome.tabs.sendMessage(tabId, { kind: 'openMenu', fieldId: own.id } satisfies ToContent, {
        frameId,
      })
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
    const { core, tabs } = this.d
    const target = await this.askTarget(tabId, frameId)
    if (target === null) return
    const address = url === undefined ? null : frameAddress({ url, origin: null })
    // The frame knows this field now, so a fill may name it
    await tabs.update(tabId, (state) => {
      const known = state.frames[frameId]
      const frame =
        known !== undefined && known.address === address
          ? known
          : { url: url ?? '', origin: null, address, fields: [] }
      frame.fields = [
        ...frame.fields.filter((field) => field.id !== target.fieldId),
        {
          id: target.fieldId,
          kind: target.kind,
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
        { kind: 'openMenu', fieldId: target.fieldId } satisfies ToContent,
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
  await vault.restore()
  return new Background({ core, tabs, toolbar, sync, clipboard, autoLock, vault, now })
}
