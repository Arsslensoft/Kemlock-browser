// The history of an item (kemlock-core docs/item-history.md): the earlier versions it keeps inside its own body, what differs in each
// from the item now, one secret of a version at a time, and restoring one. A part of the vault service, so a restore has the vault's
// lock and is counted as a change made here. The lists carry no secret: a login's old password is revealed one call at a time, as a
// hidden custom field is.
part of 'vault_service.dart';

/// The most characters of a value a version's list carries; a longer one is cut (a note of 100 KiB would fill the page).
const historyValueMax = 2000;

extension VaultHistory on VaultService {
  VaultEntry<Object?> _historyEntry(ItemRef ref) {
    // An item in the Trash has no history to look at or restore: it comes back first (TH-L4)
    final entry = findEntry(live, ref.kind, ref.id) ?? (throw const CoreFailure(CoreFailure.notFound, 'no such item'));
    if (historyKindOf(entry) == null) throw const CoreFailure(CoreFailure.invalid, 'this item keeps no history');
    return entry;
  }

  /// Whether the account may not read this item's secrets: its space hides passwords from it.
  bool _secretsHidden(VaultEntry<Object?> entry) => spaceNote?.call(entry.spaceId, entry.id, login: true)?['passwordHidden'] == true;

  String? _clipped(String? text) => text == null || text.length <= historyValueMax ? text : '${text.substring(0, historyValueMax)}…';

  /// The earlier versions of [ref], newest first, each with what differs from the item now (`changesSince`). A secret's value is never in
  /// the list: [revealHistoryValue] gives it. `passwordsHidden` is true when the item's space hides passwords from this account, and
  /// then no secret of a version can be revealed.
  Map<String, Object?> historyView(ItemRef ref) {
    requireSession();
    final entry = _historyEntry(ref);
    final versions = versionsOf(entry);
    return {
      'passwordsHidden': _secretsHidden(entry),
      'versions': [
        for (final (index, version) in versions.indexed)
          {
            'index': index,
            'at': version.at,
            'conflict': version.conflict,
            'changes': [
              for (final change in changesSince(entry, version))
                {
                  'key': change.key,
                  'kind': change.kind.name,
                  'secret': change.secret,
                  if (!change.secret) ...{'before': ?_clipped(change.before), 'after': ?_clipped(change.after)},
                },
            ],
          },
      ],
    };
  }

  /// The value a secret field (a change `key` of [historyView] marked secret) had in version [index] of [ref]. Refused when the item's
  /// space hides passwords from this account.
  String revealHistoryValue(ItemRef ref, int index, String key) {
    requireSession();
    final entry = _historyEntry(ref);
    if (_secretsHidden(entry)) throw const CoreFailure(CoreFailure.failed, 'the space hides this value');
    final versions = versionsOf(entry);
    if (index < 0 || index >= versions.length) throw const CoreFailure(CoreFailure.notFound, 'no such version');
    final change = changesSince(entry, versions[index]).where((c) => c.key == key && c.secret && c.before != null).firstOrNull;
    if (change == null) throw const CoreFailure(CoreFailure.notFound, 'no such secret in this version');
    return change.before!;
  }

  /// Makes version [index] of [ref] the item, when it is the one saved at [at] (epoch ms): a sync or another page may have changed the
  /// history since the page looked, and a version at another place is [CoreFailure.stale]. The content it replaces goes among the
  /// versions. Refused for an item the account may not change.
  Future<void> restoreHistory(ItemRef ref, int index, int at) async {
    requireSession();
    final entry = _historyEntry(ref);
    editGuard?.call(entry.spaceId, entry.id);
    await saveChanged((held) {
      final current = findEntry(liveListsOf(held), ref.kind, ref.id) ?? (throw const CoreFailure(CoreFailure.notFound, 'no such item'));
      final versions = versionsOf(current);
      if (index < 0 || index >= versions.length || versions[index].at != at) {
        throw const CoreFailure(CoreFailure.stale, 'the history changed');
      }
      final now = nowMs;
      final VaultEntry<Object?> restored = switch (current) {
        final Login item => restoreVersion<Login>(item, index, now: now),
        final SecureNote item => restoreVersion<SecureNote>(item, index, now: now),
        final PaymentCard item => restoreVersion<PaymentCard>(item, index, now: now),
        final Identity item => restoreVersion<Identity>(item, index, now: now),
        final Contact item => restoreVersion<Contact>(item, index, now: now),
        final VaultFile item => restoreVersion<VaultFile>(item, index, now: now),
        _ => throw const CoreFailure(CoreFailure.invalid, 'this item keeps no history'),
      };
      return listsWithEntry(held, restored);
    });
  }
}
