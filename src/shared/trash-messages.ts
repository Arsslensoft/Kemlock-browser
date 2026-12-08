// What each Trash request of an extension page may carry, as parsers (src/shared/trash-api.ts). messages.ts gives the parsers its own
// requests are made of and asks for these specs, as it does for the vault tools' and the reports'.
import type { ToolsField, Primitives } from './tools-messages'
import type { TrashPageApi } from './trash-api'

export type TrashPageSpecs = { [K in keyof TrashPageApi]: Record<string, ToolsField> }

export function trashPageSpecs(p: Primitives): TrashPageSpecs {
  const { id, list, req } = p
  return {
    trash: {},
    // The Trash page restores or deletes one item at a time; a few at once cost nothing, and the core holds no more than the vault
    restoreFromTrash: { ids: req(list(id, 5000)) },
    deleteFromTrash: { ids: req(list(id, 5000)) },
    emptyTrash: {},
  }
}
