// The Trash (docs/trash.md in Klavidor-core): an item that is deleted stays 30 days, where it can be restored, and is then deleted for
// good by the extension itself (the server never purges). `TrashCoreApi` is what the background calls in the Dart core
// (core/lib/src/vault_trash.dart, answered by name with the arguments in order); `TrashPageApi` is what the popup may ask the
// background, which checks the sender first. Everything is JSON, and none of it holds a secret: the Trash lists names and dates.

/** The kinds of item the Trash holds: every kind that syncs as an item and that the person can delete. */
export type TrashKind = 'login' | 'card' | 'identity' | 'note' | 'key' | 'passkey' | 'file' | 'code'

export const trashKinds: readonly TrashKind[] = [
  'login',
  'card',
  'identity',
  'note',
  'key',
  'passkey',
  'file',
  'code',
]

/** One item in the Trash, as the Trash page lists it. */
export interface TrashEntry {
  kind: TrashKind
  id: string
  /** What the item is called in the list; empty when it has no name. */
  name: string
  /** Epoch ms the item was moved to the Trash. */
  trashedAt: number
  /** Epoch ms the item is deleted for good: 30 days after `trashedAt`. */
  purgeAt: number
  /** Whole days left before it is deleted for good: 30 for an item just trashed, 0 on the last day. */
  daysLeft: number
  /** False for an item of a shared space this account may not change: it can neither be restored nor deleted here. */
  canChange: boolean
  /** True when the item's history holds a version a sync kept aside: it can be read once the item is restored. */
  conflict?: boolean
  /** The shared space the item is in, when it is in one. */
  space?: { id: string; name?: string; canEdit?: boolean }
}

/** How many items a change of the Trash changed. */
export interface TrashCount {
  count: number
}

/** What the background calls in the core. */
export interface TrashCoreApi {
  /** The items in the Trash, most recently trashed first. */
  trash(): Promise<TrashEntry[]>
  /** Takes the items out of the Trash; one that is not in it is left as it is. */
  restoreFromTrash(ids: string[]): Promise<TrashCount>
  /** Deletes the items that are in the Trash for good, with the links to them; a live item is never deleted by this. */
  deleteFromTrash(ids: string[]): Promise<TrashCount>
  /** Deletes everything in the Trash for good, except the items of a shared space this account may not change. */
  emptyTrash(): Promise<TrashCount>
}

/** What the extension's own pages may ask the background (each request is `{ kind, ...args }`). */
export interface TrashPageApi {
  trash(): Promise<TrashEntry[]>
  restoreFromTrash(args: { ids: string[] }): Promise<TrashCount>
  deleteFromTrash(args: { ids: string[] }): Promise<TrashCount>
  emptyTrash(): Promise<TrashCount>
}
