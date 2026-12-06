// What each security-report request of an extension page may carry, as parsers (src/shared/reports-api.ts). messages.ts gives the
// parsers its own requests are made of and asks for these specs, as it does for the vault tools'.
import type { ToolsField, Primitives } from './tools-messages'
import type { ReportsPageApi } from './reports-api'

export type ReportsPageSpecs = { [K in keyof ReportsPageApi]: Record<string, ToolsField> }

export function reportsPageSpecs(p: Primitives): ReportsPageSpecs {
  const { text, id, bool, list, obj, req, opt } = p
  return {
    securityReport: {},
    // A finding's id is its kind, the ids of its logins and its context (a day, or a login's group): short, but a group of logins
    // can be long
    dismissFinding: { findingId: req(text(100_000, 1)) },
    restoreFinding: { findingId: req(text(100_000, 1)) },
    switchToHttps: { loginId: req(id) },
    reportSettings: {},
    saveReportSettings: { settings: req(obj({ leakCheck: opt(bool), listRefresh: opt(bool) })) },
    decideLeakCheck: { confirmed: req(bool) },
    checkNow: {},
    // The estimator takes the first 100 characters; a longer password is cut by the core, so the bound is not the limit
    passwordStrength: { password: req(text(1_000)), userInputs: opt(list(text(200), 20)) },
  }
}
