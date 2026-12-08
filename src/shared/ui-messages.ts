// What each browser-shell request of an extension page may carry, as parsers (src/shared/ui-api.ts). messages.ts gives the parsers its
// own requests are made of and asks for these specs, as it does for the security reports'.
import type { ToolsField, Primitives } from './tools-messages'
import type { UiPageApi } from './ui-api'
import { passwordMinLength, pinMaxLength, pinMinLength } from './ui-api'

export type UiPageSpecs = { [K in keyof UiPageApi]: Record<string, ToolsField> }

export function uiPageSpecs(p: Primitives): UiPageSpecs {
  const { text, id, req, opt } = p
  return {
    changePassword: { current: req(text(4096, 1)), next: req(text(4096, passwordMinLength)) },
    pinStatus: {},
    pinSet: { password: req(text(4096, 1)), pin: req(text(pinMaxLength, pinMinLength)) },
    pinRemove: {},
    pinUnlock: { pin: req(text(pinMaxLength, 1)) },
    updatePasskey: { id: req(id), label: opt(text(200)), note: opt(text(10_000)) },
  }
}
