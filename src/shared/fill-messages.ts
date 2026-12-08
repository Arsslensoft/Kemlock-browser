// What each request of src/shared/fill-api.ts may carry, as parsers; messages.ts asks for these specs as it does for the vault tools'.
import { exclusionKinds, type FillPageApi } from './fill-api'
import type { Primitives, ToolsField } from './tools-messages'

export type FillPageSpecs = { [K in keyof FillPageApi]: Record<string, ToolsField> }

export function fillPageSpecs(p: Primitives): FillPageSpecs {
  const { text, id, int, oneOf, req, opt } = p
  // An address or a host, as typed: the background reads the host out of it
  const site = text(2048, 1)
  // `what`, not `kind`: `kind` is the request's own name on the wire
  const kind = oneOf(...exclusionKinds)
  const browserId = int(0, 2 ** 31 - 1)
  return {
    excludedSites: {},
    excludeSite: { host: req(site), what: req(kind) },
    includeSite: { host: req(site), what: req(kind) },
    clearOlderExclusions: {},
    hideButtonHere: {
      tabId: req(browserId),
      frameId: req(browserId),
      fieldId: req(text(64, 1)),
      token: req(text(64, 1)),
    },
    fillPlan: {
      tabId: req(browserId),
      loginId: opt(id),
      codeId: opt(id),
      cardId: opt(id),
      identityId: opt(id),
    },
    takeImageCode: { which: req(oneOf('link', 'migration')) },
  }
}
