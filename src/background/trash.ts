// The Trash's page requests (src/shared/trash-api.ts): the items that were deleted in the last 30 days, restoring them, deleting them
// for good and emptying the Trash. Each is for the extension's own pages (the popup, the setup tab) only, after the sender is checked
// and the vault is known to be open, and each change tells sync, which follows shortly. The core does the work (the purge of what is
// 30 days old runs there too, as the vault opens and after a sync).
import type { PageRequest } from '../shared/api'
import type { TrashPageApi } from '../shared/trash-api'
import type { Deps } from './deps'
import type { ExtensionPage, PageSender } from './senders'

/** What the Trash takes from the background's own class. */
export interface TrashContext {
  d: Deps
  check(sender: PageSender, allowed: readonly ExtensionPage[]): void
  needOpen(): Promise<void>
  touch(): Promise<void>
  changed(): Promise<void>
}

export type TrashImpl = {
  [K in keyof TrashPageApi]: (
    message: Extract<PageRequest, { kind: K }>,
    sender: PageSender,
  ) => ReturnType<TrashPageApi[K]>
}

const pages: readonly ExtensionPage[] = ['popup', 'setup']

export function trashHandlers(c: TrashContext): TrashImpl {
  const { core } = c.d
  /** The sender must be a page of the extension, and the vault open; the idle time starts over. */
  const gate = async (sender: PageSender): Promise<void> => {
    c.check(sender, pages)
    await c.needOpen()
    await c.touch()
  }
  return {
    trash: async (_message, sender) => {
      await gate(sender)
      return core.trash()
    },
    restoreFromTrash: async ({ ids }, sender) => {
      await gate(sender)
      const done = await core.restoreFromTrash(ids)
      if (done.count > 0) await c.changed()
      return done
    },
    deleteFromTrash: async ({ ids }, sender) => {
      await gate(sender)
      const done = await core.deleteFromTrash(ids)
      if (done.count > 0) await c.changed()
      return done
    },
    emptyTrash: async (_message, sender) => {
      await gate(sender)
      const done = await core.emptyTrash()
      if (done.count > 0) await c.changed()
      return done
    },
  }
}
