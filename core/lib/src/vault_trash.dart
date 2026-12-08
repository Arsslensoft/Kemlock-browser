// The Trash in the browser's vault: what delete does now (an item is moved to the Trash, kept 30 days and put back by Restore), the
// page that lists the Trash, deleting for good, emptying it, and the purge of what is 30 days old. A part of the vault service, so each
// change has the vault's lock and is counted as a change made here, and every format is Kemlock-core's: an item is in the Trash while its
// body holds a `trashedAt` (kemlock-core `docs/trash.md`), which the Kemlock Server web vault reads and writes too, so a sync carries a
// trash, a restore or a deletion to the other devices like any change.
part of 'vault_service.dart';

/// [lists] with every item in the Trash left out: the same object when nothing is in it.
Lists liveListsOf(Lists lists) {
  var trashed = false;
  List<T> live<T extends Trashable<T>>(List<T> items) {
    final kept = liveItems(items);
    if (kept.length == items.length) return items;
    trashed = true;
    return kept;
  }

  final next = Lists(
    accounts: live(lists.accounts),
    backupServices: live(lists.backupServices),
    keys: live(lists.keys),
    notes: live(lists.notes),
    passkeys: live(lists.passkeys),
    keyAccounts: live(lists.keyAccounts),
    contacts: live(lists.contacts),
    logins: live(lists.logins),
    cards: live(lists.cards),
    identities: live(lists.identities),
    files: live(lists.files),
    settings: lists.settings,
  );
  return trashed ? next : lists;
}

/// The lists of [lists] that can hold items in the Trash.
TrashLists _trashOf(Lists lists) => TrashLists(
  logins: lists.logins,
  cards: lists.cards,
  identities: lists.identities,
  notes: lists.notes,
  keys: lists.keys,
  passkeys: lists.passkeys,
  files: lists.files,
  accounts: lists.accounts,
  backupServices: lists.backupServices,
  contacts: lists.contacts,
  keyAccounts: lists.keyAccounts,
);

/// [held] with the lists [trash] has now.
Lists _withTrash(Lists held, TrashLists trash) => Lists(
  accounts: trash.accounts,
  backupServices: trash.backupServices,
  keys: trash.keys,
  notes: trash.notes,
  passkeys: trash.passkeys,
  keyAccounts: trash.keyAccounts,
  contacts: trash.contacts,
  logins: trash.logins,
  cards: trash.cards,
  identities: trash.identities,
  files: trash.files,
  settings: held.settings,
);

extension VaultTrashing on VaultService {
  TrashLists get _trashLists => _trashOf(_lists);

  /// The item [id] of [kind] outside the Trash; refuses one that is in it or that the vault doesn't hold.
  VaultEntry<Object?> _liveEntry(TrashKind kind, String id) {
    final entry = switch (kind) {
      TrashKind.login => live.logins.where((item) => item.id == id).firstOrNull,
      TrashKind.card => live.cards.where((item) => item.id == id).firstOrNull,
      TrashKind.identity => live.identities.where((item) => item.id == id).firstOrNull,
      TrashKind.note => live.notes.where((item) => item.id == id).firstOrNull,
      TrashKind.key => live.keys.where((item) => item.id == id).firstOrNull,
      TrashKind.passkey => live.passkeys.where((item) => item.id == id).firstOrNull,
      TrashKind.file => live.files.where((item) => item.id == id).firstOrNull,
      TrashKind.code => live.accounts.where((item) => item.id == id).firstOrNull,
    };
    return entry ?? (throw CoreFailure(CoreFailure.notFound, 'no such ${kind.name}'));
  }

  /// Moves the item [id] of [kind] to the Trash: what Delete does. The item and the links to it stay (the links show again once it is
  /// restored), and a sync carries the change as an edit. Refused for an item of a shared space this account may not change.
  Future<void> trashEntry(TrashKind kind, String id) async {
    requireSession();
    final entry = _liveEntry(kind, id);
    editGuard?.call(entry.spaceId, id);
    await _locked(() => _changeTrash((trash) => trash.trash([id], nowMs)));
  }

  /// What the Trash page lists: each item in the Trash, most recently trashed first, with its kind, name and dates and no secret. A
  /// `canChange` of false is an item of a shared space this account may not change, which it can neither restore nor delete.
  List<Map<String, Object?>> trash() {
    requireSession();
    final now = nowMs;
    return [for (final entry in _trashLists.entries) _trashView(entry, now)];
  }

  Map<String, Object?> _trashView(TrashEntry entry, int now) {
    var canChange = true;
    try {
      editGuard?.call(entry.spaceId, entry.id);
    } on CoreFailure {
      canChange = false;
    }
    return {
      'kind': entry.kind.name,
      'id': entry.id,
      'name': entry.name,
      'trashedAt': entry.trashedAt,
      'purgeAt': entry.purgeAt,
      'daysLeft': entry.daysLeft(now),
      'canChange': canChange,
      // A version a sync kept aside is in its history: it is read once the item is restored (TH-M2)
      if (versionsOf(entry.entry).any((version) => version.conflict)) 'conflict': true,
      'space': ?spaceNote?.call(entry.spaceId, entry.id, login: entry.kind == TrashKind.login),
    };
  }

  /// Checks that each of [ids] that is in the Trash may be changed by this account.
  void _guardTrashed(List<String> ids) {
    final wanted = ids.toSet();
    for (final entry in _trashLists.entries) {
      if (wanted.contains(entry.id)) editGuard?.call(entry.spaceId, entry.id);
    }
  }

  /// Takes the items of [ids] out of the Trash, as just changed; the number put back. One that isn't in it is left as it is.
  Future<int> restoreFromTrash(List<String> ids) async {
    requireSession();
    _guardTrashed(ids);
    return _locked(() => _changeTrash((trash) => trash.restore(ids, nowMs)));
  }

  /// Deletes the items of [ids] that are in the Trash for good, with the links to them; the number deleted. A live item is never
  /// deleted by this.
  Future<int> deleteFromTrash(List<String> ids) async {
    requireSession();
    _guardTrashed(ids);
    return _locked(() => _changeTrash((trash) => trash.deleteForever(ids)));
  }

  /// Deletes everything in the Trash for good, except the items of a shared space this account may not change; the number deleted.
  Future<int> emptyTrash() async {
    requireSession();
    return _locked(() => _changeTrash((trash) => trash.emptyTrash(), skipReadOnly: true));
  }

  /// Deletes what was trashed 30 days ago or more, in silence: run when the vault opens and after a sync brought a change, since the
  /// server can't see which items are old. The deletions are an ordinary change, so the next sync carries them to the other devices.
  Future<int> purgeExpired() => _locked(_purgeNow);

  /// [purgeExpired] for the moments that must not fail because of it: a vault that opens and does not sync, a sync that merged. A vault
  /// that syncs is purged only after a merge, on the merged lists: an item another device restored is back by then (TH-C1).
  Future<void> purgeIfDue() => _locked(_purgeQuietly);

  Future<int> _purgeNow() async {
    if (_session == null) return 0;
    final now = nowMs;
    // Nothing is written unless something is due
    if (_trashLists.purgeExpired(now).isEmpty) return 0;
    return _changeTrash((trash) => trash.purgeExpired(now), skipReadOnly: true);
  }

  /// [_purgeNow] for the moments that must not fail because of it.
  Future<void> _purgeQuietly() async {
    try {
      await _purgeNow();
    } catch (_) {
      // Best effort: what is due goes at the next opening or sync
    }
  }

  /// Makes [op]'s change to the Trash lists the write holds, saved in one write with the links to what it deletes. Runs inside the lock.
  /// [skipReadOnly] leaves out the entries of a space this account may not change instead of refusing the whole change.
  Future<int> _changeTrash(TrashChange Function(TrashLists held) op, {bool skipReadOnly = false}) async {
    var count = 0;
    var removedAt = const <String, int>{};
    await _saveChangedNow((held) {
      final change = op(_trashOf(held));
      if (change.isEmpty) return held;
      var next = _withTrash(held, change.lists);
      // What is deleted takes the links to it with it, as any deletion does
      for (final entry in entriesOf(held)) {
        if (change.removed.contains(entry.id)) next = VaultLinks(this).withoutEntry(next, entry);
      }
      if (skipReadOnly) {
        final kept = keepingEditable(held, next);
        next = kept.lists;
        count = change.changed.length + change.removed.length - kept.skipped;
      } else {
        count = change.changed.length + change.removed.length;
      }
      // What the guard kept in the Trash is not deleted, and has no date to settle
      final left = next.ids.toSet();
      removedAt = {
        for (final id in change.removed)
          if (!left.contains(id))
            if (change.removedAt[id] case final at?) id: at,
      };
      return next;
    }, null);
    // The sync dates each deletion when the item was trashed, so a restore made elsewhere since outlives it
    pendingDeletions.record(removedAt);
    return count;
  }
}
