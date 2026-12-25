// The security reports' page requests (src/shared/reports-api.ts): the report and its dismissals, the settings that sync with the
// vault, and the password strength meter. Each one is for the extension's own pages only, after the sender is checked, and each
// change tells sync, which follows shortly. The core does the work; nothing here sees a password except the strength meter's, which
// the core scores and forgets.
import type { PageRequest } from '../shared/api'
import type { ReportsPageApi } from '../shared/reports-api'
import type { Deps } from './deps'
import type { ExtensionPage, PageSender } from './senders'

/** What the reports take from the background's own class. */
export interface ReportsContext {
  d: Deps
  check(sender: PageSender, allowed: readonly ExtensionPage[]): void
  needOpen(): Promise<void>
  touch(): Promise<void>
  changed(): Promise<void>
}

export type ReportsImpl = {
  [K in keyof ReportsPageApi]: (
    message: Extract<PageRequest, { kind: K }>,
    sender: PageSender,
  ) => ReturnType<ReportsPageApi[K]>
}

const pages: readonly ExtensionPage[] = ['popup', 'setup']

/** The id of the notification about logins a refreshed list put on breached sites: one at a time, a new one replaces the last. */
export const hitsNotification = 'kemlock-report-hits'

/**
 * Tells the person that [count] logins are on a breached site after a list refresh. The notification holds no name, only the count
 * (the lists and the vault never leave in a notification). A browser without notifications (Safari) has none: the Security page's own
 * banner says it. The extension already asks for the `notifications` permission (for sign-in requests), so nothing new is needed.
 */
async function notifyHits(count: number): Promise<void> {
  const text = (name: string, ...subs: string[]): string => {
    const found = chrome.i18n.getMessage(name, subs)
    return found === '' || found === undefined ? name : found
  }
  await chrome.notifications
    ?.create(hitsNotification, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icons/kemlock-128.png'),
      title: text('reports_hitsTitle'),
      message: text('reports_hitsBody', String(count)),
      priority: 1,
    })
    .catch(() => undefined)
}

export function reportsHandlers(c: ReportsContext): ReportsImpl {
  const { core } = c.d
  /** The sender must be a page of the extension, and the vault open; the idle time starts over. */
  const gate = async (sender: PageSender): Promise<void> => {
    c.check(sender, pages)
    await c.needOpen()
    await c.touch()
  }
  return {
    securityReport: async (_message, sender) => {
      await gate(sender)
      const report = await core.securityReport()
      if (report.newHits > 0) await notifyHits(report.newHits)
      return report
    },
    openFindings: async (_message, sender) => {
      await gate(sender)
      return core.openFindings()
    },
    dismissFinding: async ({ findingId }, sender) => {
      await gate(sender)
      await core.dismissFinding(findingId)
      await c.changed()
    },
    restoreFinding: async ({ findingId }, sender) => {
      await gate(sender)
      await core.restoreFinding(findingId)
      await c.changed()
    },
    switchToHttps: async ({ loginId }, sender) => {
      await gate(sender)
      const done = await core.switchToHttps(loginId)
      if (done.changed > 0) await c.changed()
      return done
    },
    reportSettings: async (_message, sender) => {
      await gate(sender)
      return core.reportSettings()
    },
    saveReportSettings: async ({ settings }, sender) => {
      await gate(sender)
      const saved = await core.saveReportSettings(settings)
      // The synced settings item goes up with the next run
      await c.changed()
      return saved
    },
    decideLeakCheck: async ({ confirmed }, sender) => {
      await gate(sender)
      return core.decideLeakCheck(confirmed)
    },
    checkNow: async (_message, sender) => {
      await gate(sender)
      return core.checkNow()
    },
    // The space reports: a read of the verified chains and the server, or a write to the server alone, so no sync follows
    spaceReportSpaces: async (_message, sender) => {
      await gate(sender)
      return core.spaceReportSpaces()
    },
    spaceReport: async ({ spaceId }, sender) => {
      await gate(sender)
      return core.spaceReport(spaceId)
    },
    setCriticalSite: async ({ spaceId, domain, critical }, sender) => {
      await gate(sender)
      return core.setCriticalSite(spaceId, domain, critical)
    },
    resetCriticalSites: async ({ spaceId }, sender) => {
      await gate(sender)
      return core.resetCriticalSites(spaceId)
    },
    requestPasswordChange: async ({ spaceId, loginId }, sender) => {
      await gate(sender)
      return core.requestPasswordChange(spaceId, loginId)
    },
    // The master password's meter runs before a vault exists, so no open vault is needed
    passwordStrength: async ({ password, userInputs }, sender) => {
      c.check(sender, pages)
      return core.passwordStrength(password, userInputs ?? [])
    },
  }
}
