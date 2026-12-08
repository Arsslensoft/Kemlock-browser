// The owner's list of Sends, kept on this browser for when the server can't be reached (docs/plans/add-sends.md, "Offline").
//
// What is kept is what the list shows and no more: a Send's id, kind, name, status and options. Never a link, a key or a password (the
// link is rebuilt from a sealed key the server holds, and the key isn't kept here), so a copy of this holds nothing that opens a Send.
// The list goes into the vault's encrypted storage, under the account it was read for, and is read back only for that account.
import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:kemlock_core/features/sync/kemlock/km_api.dart' show KmError, KmProblem;

/// Where the list is kept: an encrypted value of the vault, as the extension's other caches.
const keyExtensionSendsCache = 'backmycodes_extension_sends_cache';

/// The fields of a Send's view that are kept, and the ones that are numbers or flags. Anything else a stored value carries is dropped.
const _kinds = {'text', 'file'};
const _statuses = {'active', 'expired', 'usedUp', 'off', 'waitingForFile'};

/// Whether [error] is the server being out of reach (no network, a server that doesn't answer), which the cached list answers instead.
/// A refused session, a refusal by the server or a malformed answer is not: those say something the person has to be told.
bool unreachable(Object error) => switch (error) {
  http.ClientException() => true,
  KmError(:final problem) => problem == KmProblem.network,
  _ => false,
};

/// The list read from the cache: when it was read from the server (milliseconds since the epoch), and the Sends as the list shows them.
typedef CachedSends = ({int at, List<Map<String, Object?>> sends});

/// The cache of the list, over where it is kept: [load] gives the stored value (or null) and [save] replaces it.
class SendsCache {
  SendsCache({required this.load, required this.save});

  final Future<Object?> Function() load;
  final Future<void> Function(Map<String, Object?> value) save;

  /// Keeps [sends] (the list's views), read at [at] for [account]. A list that is what is kept already, read less than
  /// [refreshEvery] milliseconds after it, is not written again: each write seals the vault's storage and flushes it.
  Future<void> store(String account, int at, List<Map<String, Object?>> sends, {int refreshEvery = 10 * 60 * 1000}) async {
    final kept = [for (final send in sends) _kept(send)];
    final value = await load();
    if (value is Map<String, Object?> && value['account'] == account) {
      final before = value['at'];
      if (before is int && at >= before && at - before < refreshEvery && jsonEncode(value['sends']) == jsonEncode(kept)) return;
    }
    await save({'account': account, 'at': at, 'sends': kept});
  }

  /// The list kept for [account], as it stands at [now]: a Send that the server has deleted by now is left out, and one that expired
  /// since reads as expired. Null when nothing is kept, it is another account's, or it doesn't read.
  Future<CachedSends?> read(String account, int now) async {
    final value = await load();
    if (value is! Map<String, Object?> || value['account'] != account) return null;
    final at = value['at'];
    final stored = value['sends'];
    if (at is! int || stored is! List<Object?>) return null;
    final sends = <Map<String, Object?>>[];
    for (final entry in stored) {
      final send = entry is Map<String, Object?> ? _read(entry, now) : null;
      if (send != null) sends.add(send);
    }
    return (at: at, sends: sends);
  }

  /// Takes the Send [id] out of what is kept: it was deleted, and an offline list must not bring it back.
  Future<void> forget(String account, String id) async {
    final value = await load();
    if (value is! Map<String, Object?> || value['account'] != account || value['sends'] is! List<Object?>) return;
    await save({
      ...value,
      'sends': [
        for (final entry in value['sends']! as List<Object?>)
          if (!(entry is Map<String, Object?> && entry['id'] == id)) entry,
      ],
    });
  }
}

/// [view] cut to the fields that are kept.
Map<String, Object?> _kept(Map<String, Object?> view) => {
  'id': view['id'],
  'kind': view['kind'],
  'readable': view['readable'],
  'name': ?view['name'],
  'status': view['status'],
  'accessCount': view['accessCount'],
  'maxAccess': ?view['maxAccess'],
  'deletionAt': view['deletionAt'],
  'expiresAt': ?view['expiresAt'],
  'disabled': view['disabled'],
  'hasPassword': view['hasPassword'],
  'hideEmail': view['hideEmail'],
};

/// A stored view, checked field by field and updated to [now]; null when it is not a Send's view or has been deleted since.
Map<String, Object?>? _read(Map<String, Object?> stored, int now) {
  final id = stored['id'];
  final kind = stored['kind'];
  final status = stored['status'];
  final accessCount = stored['accessCount'];
  final deletionAt = stored['deletionAt'];
  final name = stored['name'];
  final maxAccess = stored['maxAccess'];
  final expiresAt = stored['expiresAt'];
  if (id is! String || !_kinds.contains(kind) || !_statuses.contains(status)) return null;
  if (accessCount is! int || deletionAt is! int || stored['readable'] is! bool) return null;
  if (stored['disabled'] is! bool || stored['hasPassword'] is! bool || stored['hideEmail'] is! bool) return null;
  // The server deletes a Send when its time is up
  if (deletionAt <= now) return null;
  final expired = expiresAt is int && expiresAt <= now;
  return {
    'id': id,
    'kind': kind,
    'readable': stored['readable'],
    'name': ?(name is String ? name : null),
    'status': status == 'active' && expired ? 'expired' : status,
    'accessCount': accessCount,
    'maxAccess': ?(maxAccess is int ? maxAccess : null),
    'deletionAt': deletionAt,
    'expiresAt': ?(expiresAt is int ? expiresAt : null),
    'disabled': stored['disabled'],
    'hasPassword': stored['hasPassword'],
    'hideEmail': stored['hideEmail'],
  };
}
