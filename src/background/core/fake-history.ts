// The history of items in the fake core (kemlock-core docs/item-history.md): what a test plants for an item, answered as the real
// core's `itemHistory`, `revealHistoryValue` and `restoreHistory` do over plain objects. A list carries no secret, one secret leaves
// per call, and a restore takes the version out of the list (the real core also puts what it replaced there; the fake keeps no item to
// replace).
import type { HistoryChangeView, HistoryVersionView, ItemHistoryView, ItemRef } from '../../shared/api'

const keyOf = (ref: ItemRef): string => `${ref.kind}:${ref.id}`

/** A version a test plants: the changes as the list shows them, and the secret texts a reveal gives, by the change's `key`. */
export interface PlantedVersion {
  at: number
  conflict?: boolean
  changes: HistoryChangeView[]
  secrets?: Record<string, string>
}

export class FakeHistory {
  private readonly held = new Map<string, { hidden: boolean; versions: PlantedVersion[] }>()
  /** Restores made, as `kind:id#index`, for the tests. */
  readonly restored: string[] = []

  constructor(private readonly fail: (word: string) => Error) {}

  /** Plants [versions] (newest first) as the history of [ref]; [hidden] is a space that hides passwords from this account. */
  set(ref: ItemRef, versions: PlantedVersion[], hidden = false): void {
    this.held.set(keyOf(ref), { hidden, versions: structuredClone(versions) })
  }

  view(ref: ItemRef): ItemHistoryView {
    const held = this.held.get(keyOf(ref))
    return {
      passwordsHidden: held?.hidden ?? false,
      versions: (held?.versions ?? []).map(
        (version, index): HistoryVersionView => ({
          index,
          at: version.at,
          conflict: version.conflict === true,
          // A secret's text never rides in the list
          changes: version.changes.map((change) => {
            if (!change.secret) return change
            const { before: _before, after: _after, ...rest } = change
            return rest
          }),
        }),
      ),
    }
  }

  reveal(ref: ItemRef, index: number, key: string): string {
    const held = this.held.get(keyOf(ref))
    if (held === undefined) throw this.fail('notFound')
    if (held.hidden) throw this.fail('failed')
    const text = held.versions[index]?.secrets?.[key]
    if (text === undefined) throw this.fail('notFound')
    return text
  }

  restore(ref: ItemRef, index: number, at: number): void {
    const held = this.held.get(keyOf(ref))
    const version = held?.versions[index]
    if (held === undefined || version === undefined || version.at !== at) throw this.fail('stale')
    held.versions.splice(index, 1)
    this.restored.push(`${keyOf(ref)}#${index}`)
  }
}
