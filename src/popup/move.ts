// Moving an item between the vault and a space. Between owners it may take a new id: what the popup keeps by the old one
// follows it.
import { renameDraft } from '../shared/drafts'
import type { SpaceItemKind } from '../shared/spaces-api'
import { ask } from './send'

/** Moves the item and answers the id it has now. */
export async function moveItem(args: {
  itemKind: SpaceItemKind
  id: string
  space: string | null
  collection?: string
}): Promise<string> {
  const moved: unknown = await ask('moveItem', args)
  if (typeof moved !== 'string' || moved === args.id) return args.id
  await renameDraft(args.id, moved)
  return moved
}
