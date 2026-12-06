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
      return core.securityReport()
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
    // The master password's meter runs before a vault exists, so no open vault is needed
    passwordStrength: async ({ password, userInputs }, sender) => {
      c.check(sender, pages)
      return core.passwordStrength(password, userInputs ?? [])
    },
  }
}
