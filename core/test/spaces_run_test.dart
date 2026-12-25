// The run of the account's server spaces (`SpacesService.runAll`), over a server that only lists them: what it must leave
// alone until a restored space was compared, and what it takes off when the server stops naming a space.
import 'dart:typed_data';

import 'package:kemlock_core/crypto/account/sig1.dart' show Sig1;
import 'package:kemlock_core/features/spaces/space_head_store.dart';
import 'package:kemlock_core/features/spaces/space_restore.dart' show ChainRestore;
import 'package:kemlock_core/features/sync/kemlock/km_account.dart';
import 'package:kemlock_core/features/sync/kemlock/km_api.dart';
import 'package:kemlock_core/features/sync/kemlock/km_cache.dart';
import 'package:kemlock_core/features/sync/kemlock/km_files.dart' show KmFileStore;
import 'package:kemlock_core/features/sync/kemlock/km_models.dart';
import 'package:kemlock_core/features/sync/sync.dart';
import 'package:kemlock_core/features/sync/sync_merge.dart';
import 'package:kemlock_core/models/secure_note.dart';
import 'package:kemlock_core/vault/vault_store.dart' show VaultSession;
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/platform.dart' show CoreData;
import 'package:kemlock_extension_core/src/spaces_service.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:test/test.dart';

import 'support.dart';

const space = '3f1c2a9e-5b7d-4c1e-8a2b-9d4e6f708192';
const noteId = '5c3e4d1a-7b9c-4e2f-8a1d-6f0e9c8b7a65';

/// The anchors, holding [held] and nothing else.
class _Anchors implements SpaceAnchorStorage {
  SpaceAnchors held = SpaceAnchors();

  @override
  Future<SpaceAnchors> load(VaultSession session) async => held;

  @override
  Future<void> save(SpaceAnchors anchors, VaultSession session) async => held = anchors;

  @override
  Future<SpaceAnchors> restore(String space, ChainRestore restore, VaultSession session) async => held = held.restoring(space, restore);

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// A connection whose only answer is the list of the account's spaces.
class _Connection implements KmConnection {
  _Connection(this.listed);

  final List<Object?> listed;

  @override
  Future<T> call<T>(Future<T> Function(String token) request, {bool replay = true}) async => listed as T;

  @override
  Uri get server => Uri.parse('https://kem.example.co');

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Account implements KmAccount {
  @override
  String get accountId => 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

  @override
  // The length tells the signature suite, which the space's engine reads when it is made
  Uint8List get sig1PublicKey => Uint8List(Sig1.publicKeyLength);

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Host implements SpacesHost {
  List<Object?> listed = const [];

  /// Thrown instead of the list while set.
  Object? refusal;

  @override
  final _Anchors anchors = _Anchors();

  @override
  final Map<String, ScopeState> scopeStates = {};

  @override
  SyncSettings syncSettings = SyncSettings().copyWith(
    kemlock: const KemlockTarget(
      accountId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      email: 'sam@example.co',
      servers: [KemlockServer(url: 'https://kem.example.co', role: KemlockServer.home)],
      deviceId: 'device',
    ),
  );

  void Function()? onSave;

  @override
  Future<void> saveScopeStates() async => onSave?.call();

  @override
  Future<T> withAccount<T>(Future<T> Function(KmConnection connection, KmAccount account) action) async {
    if (refusal case final refusal?) throw refusal;
    return action(_Connection(listed), _Account());
  }

  @override
  String? homeAway() => null;

  @override
  Uri homeUrl() => Uri.parse('https://kem.example.co');

  @override
  KmFileStore? get fileStore => null;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  late CoreService core;
  late _Host host;
  late SpacesService spaces;
  const note = SecureNote(id: noteId, title: 'plans', spaceId: space, addedAt: 1, updatedAt: 1);

  setUp(() async {
    core = await CoreService.start(fakePlatform(MemoryArea()), CoreData(publicSuffixList: smallSuffixList));
    await core.call('createVault', ['correct horse battery staple']);
    await core.vault.saveChanged((lists) => Lists(notes: [note]));
    host = _Host()..scopeStates[space] = const ScopeState(known: [noteId], lastSyncAt: 10);
    spaces = SpacesService(core.vault, host);
  });

  /// The cache of a run that sent the note as it is here now: saving it stamped it, so the server's copy is the stamped one.
  Future<void> serverHoldsTheNote() async {
    final sent = core.vault.lists.notes.single;
    await core.vault.vault.saveEncryptedValue(
      spaceCacheKey(space),
      KmCache(
        items: {noteId: KmCachedItem(revision: 1, kind: 'note', keyVersion: 1, hash: 'hash', entry: sent.toJson(), entryId: noteId)},
      ).toJson(),
      core.vault.session!,
    );
    host.scopeStates[space] = ScopeState(known: const [noteId], lastSyncAt: sent.changedAt);
  }

  test('a restored space is not run between accepting it and comparing its fingerprint, and keeps its items', () async {
    host.listed = [
      {
        'space': {'id': space},
        'member': {'state': 'confirmed', 'acceptedAt': 1},
      },
    ];
    await host.anchors.restore(space, ChainRestore(seq: 1, link: Uint8List(32), at: 1), core.vault.session!);
    await spaces.runAll();
    expect(core.vault.lists.notes.single.id, noteId);
    expect(host.scopeStates[space]!.known, [noteId]);
    expect(host.scopeStates[space]!.lastSyncAt, 10);
    expect(spaces.problems, isEmpty);
  });

  test('a run the server refused for asking too often says how long to wait, and the next one forgets it', () async {
    host.refusal = const KmError(KmProblem.rateLimited, status: 429, retryAfter: 20);
    await spaces.runAll();
    expect(spaces.lastRunWait, 20);
    expect(core.vault.lists.notes.single.id, noteId);
    host.refusal = const KmError(KmProblem.network);
    await spaces.runAll();
    expect(spaces.lastRunWait, isNull);
    expect(waitOf(const KmError(KmProblem.rateLimited, retryAfter: 90000)), 60);
    expect(waitOf(const KmError(KmProblem.rateLimited, retryAfter: 0)), 5);
  });

  test('an item the server never had stays when its space is no longer listed', () async {
    await spaces.runAll();
    expect(core.vault.lists.notes.single.id, noteId);
    expect(host.scopeStates[space]!.known, [noteId]);
  });

  test('an item the server holds goes with its space, and the space’s state goes first', () async {
    await serverHoldsTheNote();
    await spaces.runAll();
    expect(core.vault.lists.notes, isEmpty);
    expect(host.scopeStates, isEmpty);
    // Counted for the day's guard
    final drops = await core.vault.vault.loadEncryptedValue(keySpaceDrops, core.vault.session!);
    expect((drops! as List<Object?>).single, [1700000000000, 1]);
  });

  test('past the day’s count a gone space keeps its items until the person takes them off, state first', () async {
    await core.vault.vault.saveEncryptedValue(keySpaceDrops, [
      [1700000000000, 100000],
    ], core.vault.session!);
    await serverHoldsTheNote();
    await spaces.runAll();
    expect(core.vault.lists.notes.single.id, noteId);

    // What a run knew is gone before the items are: kept, they would read as deleted for everyone should the space return
    final saved = <(bool known, int notes)>[];
    host.onSave = () => saved.add((host.scopeStates.containsKey(space), core.vault.lists.notes.length));
    await spaces.leave(space);
    expect(core.vault.lists.notes, isEmpty);
    expect(saved.first, (false, 1));
  });
}
