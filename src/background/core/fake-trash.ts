// The Trash of the fake core (src/shared/trash-api.ts): an item that is deleted is taken out of its list and kept here for 30 days, and
// Restore puts it back where it was. The real core keeps the item in its list with a `trashedAt` and leaves it out of what it shows;
// the fake follows the contract (what is listed, what Restore, Delete for good, Empty Trash and the purge do), not that format.
import type { TrashCount, TrashEntry, TrashKind } from '../../shared/trash-api'

const day = 24 * 60 * 60 * 1000

/** Days an item stays in the Trash, as Klavidor-core's `trashDays`. */
export const trashDays = 30

/** An item in the fake's Trash, and what to do with it. */
export interface TrashedItem {
  kind: TrashKind
  id: string
  name: string
  /** Epoch ms it was deleted; set by [FakeTrash.add] when left out. */
  trashedAt?: number
  /** A shared space the account may not change: the item can be neither restored nor deleted. */
  readOnly?: boolean
  /** Puts the item back where it was. */
  put(): void
  /** What deleting it for good takes away with it (its links, its stored file). */
  drop(): void
}

export class FakeTrash {
  constructor(private readonly now: () => number) {}

  private held: (TrashedItem & { trashedAt: number })[] = []

  /** Keeps [item] in the Trash, deleted now unless it says when. */
  add(item: TrashedItem): void {
    this.held = [...this.held.filter((other) => other.id !== item.id), { ...item, trashedAt: item.trashedAt ?? this.now() }]
  }

  /** Whether the item is in the Trash. */
  has(id: string): boolean {
    return this.held.some((item) => item.id === id)
  }

  /** The items in the Trash, most recently trashed first. */
  list(): TrashEntry[] {
    const now = this.now()
    return [...this.held]
      .sort((a, b) => b.trashedAt - a.trashedAt || a.id.localeCompare(b.id))
      .map((item) => {
        const purgeAt = item.trashedAt + trashDays * day
        return {
          kind: item.kind,
          id: item.id,
          name: item.name,
          trashedAt: item.trashedAt,
          purgeAt,
          daysLeft: Math.min(trashDays, Math.max(0, Math.ceil((purgeAt - now) / day))),
          canChange: item.readOnly !== true,
        }
      })
  }

  /** Takes the items of [ids] out of the Trash and puts them back; one that is not in it, or that may not be changed, stays as it is. */
  restore(ids: string[]): TrashCount {
    return this.take((item) => ids.includes(item.id), (item) => item.put())
  }

  /** Deletes the items of [ids] that are in the Trash for good. */
  deleteForever(ids: string[]): TrashCount {
    return this.take((item) => ids.includes(item.id), (item) => item.drop())
  }

  /** Deletes everything in the Trash for good. */
  empty(): TrashCount {
    return this.take(() => true, (item) => item.drop())
  }

  /** Deletes what was trashed 30 days ago or more: run when the vault opens. */
  purge(): TrashCount {
    const now = this.now()
    return this.take((item) => now >= item.trashedAt + trashDays * day, (item) => item.drop())
  }

  /** Forgets everything, with the vault. */
  clear(): void {
    this.held = []
  }

  private take(
    wanted: (item: TrashedItem & { trashedAt: number }) => boolean,
    then: (item: TrashedItem) => void,
  ): TrashCount {
    const gone = this.held.filter((item) => item.readOnly !== true && wanted(item))
    this.held = this.held.filter((item) => !gone.includes(item))
    for (const item of gone) then(item)
    return { count: gone.length }
  }
}
