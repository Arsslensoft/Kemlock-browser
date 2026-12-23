// Files of items (docs/plans/add-item-format.md): File items and notes' attachments listed without a key, staging in pieces, what needs
// Kemlock Server, and the entry of a file that never went up taken out again. The upload itself goes through the sync's run, which the
// end-to-end tests have a server for.
import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:kemlock_core/crypto/attachment_core.dart' show kma1Length;
import 'package:kemlock_core/features/sync/kemlock/km_api.dart' show KmError, KmProblem;
import 'package:kemlock_core/features/sync/kemlock/km_cache.dart';
import 'package:kemlock_core/features/sync/kemlock/km_files.dart' show kmServerFileId;
import 'package:kemlock_core/features/sync/kemlock/km_host.dart';
import 'package:kemlock_core/features/sync/kemlock/km_kinds.dart' show KmEntry;
import 'package:kemlock_core/features/sync/kemlock/km_models.dart';
import 'package:kemlock_core/features/sync/kemlock/km_push.dart' show KmPushResult;
import 'package:kemlock_core/features/sync/kemlock/km_session.dart' show keyKemlockCache;
import 'package:kemlock_core/features/sync/sync.dart' show ScopeState, SyncTarget, kemlockScope;
import 'package:kemlock_core/features/sync/sync_merge.dart' show Lists;
import 'package:kemlock_core/features/sync/webdav.dart' show DavAccount;
import 'package:kemlock_core/models/secure_note.dart';
import 'package:kemlock_core/models/vault_file.dart';
import 'package:kemlock_core/vault/attachment_seal.dart';
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/item_extras.dart' show listsWithEntry;
import 'package:kemlock_extension_core/src/item_files.dart';
import 'package:kemlock_extension_core/src/platform.dart' show CoreData;
import 'package:kemlock_extension_core/src/spaces_service.dart' show spaceCacheKey;
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:kemlock_extension_core/src/sync_service.dart';
import 'package:kemlock_extension_core/src/vault_service.dart' show keyExtensionPendingFiles;
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';
final sha = 'ab' * 32;

// A link names an item by its UUID
const f1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const f2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const f3 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';

Future<Map<String, Object?>> object(CoreService core, String method, [List<Object?> args = const []]) async =>
    (await core.call(method, args))! as Map<String, Object?>;

Future<List<Map<String, Object?>>> list(CoreService core, String method, [List<Object?> args = const []]) async =>
    ((await core.call(method, args))! as List<Object?>).cast<Map<String, Object?>>();

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

/// Makes the vault one that syncs with a Kemlock Server account (nobody is signed in: a call to the server fails).
Future<void> useKemlock(CoreService core) => core.sync.saveSyncSettings(
  core.sync.syncSettings.copyWith(
    kemlock: const KemlockTarget(
      accountId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      email: 'sam@example.co',
      servers: [KemlockServer(url: 'https://kem.example.co', role: KemlockServer.home)],
      deviceId: 'device',
    ),
  ),
);

String piece(int length) => base64Encode(Uint8List(length)..fillRange(0, length, 7));

NoteAttachment attachment(String id, {bool onServer = false}) => NoteAttachment(
  id: id,
  name: '$id.pdf',
  size: 1200,
  type: 'application/pdf',
  key: 'a2V5',
  addedAt: 5,
  sha256: sha,
  extra: onServer ? {'kemlockFile': 'server-$id'} : const {},
);

class _NoValues implements KmVaultValues {
  @override
  Future<Object?> load(String key) async => null;

  @override
  Future<void> save(String key, Object? value) async {}

  @override
  void remove(String key) {}
}

/// Records what a write of one item was told, and lets nothing go up.
class _Host extends KmHost {
  _Host() : super(values: _NoValues(), clientFor: (_) => MockClient((_) async => http.Response('', 404)), proofsFor: (_) async => null);

  final asked = <int?>[];
  Object? refusal;

  @override
  Future<KmPushResult> pushEntry(KemlockTarget target, KmEntry entry, {int? now, int? lastSyncAt}) async {
    asked.add(lastSyncAt);
    throw refusal ?? StateError('nothing goes up');
  }
}

class _Sync extends SyncService {
  _Sync(super.vault);

  final host = _Host();

  /// What a run does, when one is asked for.
  Future<void> Function()? onSync;

  @override
  Future<Map<String, Object?>> syncNow() async {
    await onSync?.call();
    return const {};
  }

  @override
  ({KmHost host, KemlockTarget target})? get kemlockPlace => (
    host: host,
    target: const KemlockTarget(
      accountId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      email: 'sam@example.co',
      servers: [KemlockServer(url: 'https://kem.example.co', role: KemlockServer.home)],
      deviceId: 'device',
    ),
  );
}

void main() {
  late MemoryArea area;
  late CoreService core;

  /// The cache of a run that wrote the item [id]: what says the server holds it.
  Future<void> serverHolds(String id, String kind, Map<String, Object?> entry) => core.vault.vault.saveEncryptedValue(
    keyKemlockCache,
    KmCache(
      items: {id: KmCachedItem(revision: 1, kind: kind, keyVersion: 1, hash: 'hash', entry: entry, entryId: id)},
    ).toJson(),
    core.vault.session!,
  );

  Future<Object?> pendingRecords() => core.vault.vault.loadEncryptedValue(keyExtensionPendingFiles, core.vault.session!);

  setUp(() async {
    area = MemoryArea();
    core = await startCore(area);
    await core.call('createVault', [password]);
  });

  group('a restored server', () {
    test('taking its copy keeps what this browser knew it to hold, so a deletion not sent yet is not undone', () async {
      await useKemlock(core);
      core.sync.scopeStates[kemlockScope] = const ScopeState(known: ['deleted-here'], lastSyncAt: 4);
      await core.sync.acceptRestored();
      expect(core.sync.scopeStates[kemlockScope]!.known, ['deleted-here']);
    });
  });

  test('the server’s client stores a renewed session before it uses it', () async {
    await useKemlock(core);
    // The store's own, so a renewal waits for the write
    expect(core.sync.kemlockPlace!.host.flush, equals(core.vault.store.flush));
  });

  group('held items of the own vault', () {
    test('are listed with what may be done with them', () async {
      await useKemlock(core);
      await core.vault.vault.saveEncryptedValue(
        keyKemlockCache,
        KmCache(
          items: {
            f1: KmCachedItem(
              revision: 1,
              kind: 'login',
              keyVersion: 1,
              hash: 'hash',
              entry: const {'id': f1, 'name': 'Bank'},
              entryId: f1,
              heldSince: 1,
            ),
          },
        ).toJson(),
        core.vault.session!,
      );
      expect(await list(core, 'heldItems'), [
        {'id': f1, 'kind': 'login', 'name': 'Bank', 'canKeep': true},
      ]);
    });

    test('are none without Kemlock Server, and can’t be kept or deleted', () async {
      expect(await core.call('heldItems'), isEmpty);
      await expectLater(core.call('keepHeld', [f1]), failure(CoreFailure.invalid));
      await expectLater(core.call('deleteHeld', [f1]), failure(CoreFailure.invalid));
    });
  });

  group('a file written outside a sync', () {
    test('is told when this browser last synced, which dates what was deleted elsewhere since', () async {
      await core.vault.applySynced(
        Lists(
          notes: [SecureNote(id: 'n1', title: 'Passport', text: '', addedAt: 1)],
        ),
      );
      final sync = _Sync(core.vault);
      sync.scopeStates[kemlockScope] = const ScopeState(known: [], lastSyncAt: 1234);
      final files = ItemFiles(core.vault, sync);
      final staged = (await files.call('stageItemFile', [piece(10), null]))! as Map<String, Object?>;
      await expectLater(
        files.call('addAttachments', [
          'n1',
          [
            {'handle': staged['handle'], 'name': 'a.pdf', 'type': 'application/pdf'},
          ],
        ]),
        failure(CoreFailure.failed),
      );
      expect(sync.host.asked, [1234]);
    });

    // Each step of a chain of renames is followed, one back to where it began among them
    for (final chain in [
      ['n2'],
      ['n2', 'n3'],
      ['n2', 'n1'],
      ['n2', 'n1', 'n3'],
    ]) {
      test('of an item whose id another owner holds runs a sync, and follows the item through ${chain.join(', ')}', () async {
        await core.vault.applySynced(
          Lists(
            notes: [SecureNote(id: 'n1', title: 'Passport', text: '', addedAt: 1)],
          ),
        );
        final sync = _Sync(core.vault)..host.refusal = const KmError(KmProblem.server, status: 409, slug: 'already-exists');
        final files = ItemFiles(core.vault, sync);
        // What the run does with such an item: a new id, under which it writes it and sends its file
        sync.onSync = () async {
          final note = core.vault.lists.notes.single;
          final sent = [
            for (final file in note.files) NoteAttachment.fromJson({...file.toJson(), 'kemlockFile': 'server-1'}),
          ];
          await core.vault.applySynced(
            Lists(
              notes: [
                SecureNote.fromJson({...note.copyWith(attachments: sent).toJson(), 'id': chain.last}),
              ],
            ),
          );
          var from = 'n1';
          for (final to in chain) {
            await files.renameItems({from: to});
            from = to;
          }
        };
        final staged = (await files.call('stageItemFile', [piece(10), null]))! as Map<String, Object?>;

        final answer =
            (await files.call('addAttachments', [
                  'n1',
                  [
                    {'handle': staged['handle'], 'name': 'a.pdf', 'type': 'application/pdf'},
                  ],
                ]))!
                as Map<String, Object?>;

        expect(answer['id'], chain.last);
        expect(answer['failed'], isNull);
        expect(core.vault.lists.notes.single.files, hasLength(1));
      });
    }
  });

  group('an upload to an entry that holds an id another was renamed from', () {
    test('is that entry’s own', () async {
      // The vault's own n1 is n2 now, and a space's n1 has arrived
      await core.vault.applySynced(
        Lists(
          notes: [
            SecureNote(id: 'n2', title: 'Mine', text: '', addedAt: 1),
            SecureNote(id: 'n1', title: 'Passport', text: '', addedAt: 1),
          ],
        ),
      );
      final sync = _Sync(core.vault)..host.refusal = const KmError(KmProblem.server, status: 409, slug: 'already-exists');
      final files = ItemFiles(core.vault, sync);
      await files.renameItems({'n1': 'n2'});
      sync.onSync = () async {
        final notes = core.vault.lists.notes;
        final note = notes.firstWhere((note) => note.id == 'n1');
        final sent = [
          for (final file in note.files) NoteAttachment.fromJson({...file.toJson(), 'kemlockFile': 'server-1'}),
        ];
        await core.vault.applySynced(Lists(notes: [for (final held in notes) held.id == 'n1' ? held.copyWith(attachments: sent) : held]));
      };
      final staged = (await files.call('stageItemFile', [piece(10), null]))! as Map<String, Object?>;

      final answer =
          (await files.call('addAttachments', [
                'n1',
                [
                  {'handle': staged['handle'], 'name': 'a.pdf', 'type': 'application/pdf'},
                ],
              ]))!
              as Map<String, Object?>;

      expect(answer['id'], 'n1');
      expect(answer['failed'], isNull);
    });
  });

  group('the files waiting to go up', () {
    test('are held in memory, handed to a run by id, and let go of when dropped', () async {
      final store = PendingFiles();
      final bytes = Uint8List.fromList([1, 2, 3]);
      store.put('a', bytes);
      expect(store.holds('a'), isTrue);
      expect(await store.readSealed('a'), bytes);
      expect(await store.readSealed('b'), isNull);
      // A browser keeps no file: it has none to say it holds, and a run is told not to fetch one
      expect(await store.exists('b'), isFalse);
      await store.writeSealed('b', Uint8List(2));
      expect(store.holds('b'), isFalse);
      store.drop('a');
      expect(store.holds('a'), isFalse);
      expect(bytes, [1, 2, 3], reason: 'sealed bytes are no secret, and a run may still be sending them');
      store.put('c', Uint8List.fromList([9]));
      store.clear();
      expect(store.holds('c'), isFalse);
    });
  });

  group('staging', () {
    test('adds pieces to one file under a handle, and a piece for a handle nobody holds is lost', () async {
      final first = await object(core, 'stageItemFile', [piece(10), null]);
      expect(first['length'], 10);
      final second = await object(core, 'stageItemFile', [piece(5), first['handle']]);
      expect(second, {'handle': first['handle'], 'length': 15});
      await core.call('releaseStaged', [first['handle']]);
      await expectLater(core.call('stageItemFile', [piece(1), first['handle']]), failure(CoreFailure.lost));
    });

    test('refuses a piece that is not base64, or over a megabyte, and a file over 50 MiB', () async {
      await expectLater(core.call('stageItemFile', ['***', null]), failure(CoreFailure.invalid));
      await expectLater(core.call('stageItemFile', [piece(1024 * 1024 + 1), null]), failure(CoreFailure.invalid));
      final first = await object(core, 'stageItemFile', [piece(1024 * 1024), null]);
      for (var i = 1; i < 50; i++) {
        await core.call('stageItemFile', [piece(1024 * 1024), first['handle']]);
      }
      await expectLater(core.call('stageItemFile', [piece(1), first['handle']]), failure(CoreFailure.tooLarge));
      await expectLater(core.call('stageItemFile', [piece(1), first['handle']]), failure(CoreFailure.lost), reason: 'it was dropped');
    });

    test('keeps at most four files, and the oldest goes', () async {
      final handles = [
        for (var i = 0; i < 5; i++) (await object(core, 'stageItemFile', [piece(1), null]))['handle'],
      ];
      await expectLater(core.call('stageItemFile', [piece(1), handles.first]), failure(CoreFailure.lost));
      await core.call('stageItemFile', [piece(1), handles.last]);
    });

    test('is forgotten when the vault locks', () async {
      final first = await object(core, 'stageItemFile', [piece(1), null]);
      await core.call('lock');
      await core.call('unlock', [password]);
      await expectLater(core.call('stageItemFile', [piece(1), first['handle']]), failure(CoreFailure.lost));
    });
  });

  group('kept in this browser, with no sync or with WebDAV', () {
    final plain = Uint8List.fromList(List.generate(70000, (i) => (i * 31) % 251));

    Future<String> stage(Uint8List bytes) async {
      var handle = '';
      for (var at = 0; at < bytes.length; at += 1024 * 1024) {
        final end = at + 1024 * 1024 < bytes.length ? at + 1024 * 1024 : bytes.length;
        final answer = await object(core, 'stageItemFile', [base64Encode(bytes.sublist(at, end)), at == 0 ? null : handle]);
        handle = answer['handle']! as String;
      }
      return handle;
    }

    Future<Uint8List> readAll(String handle) async {
      final out = BytesBuilder();
      for (var index = 0; ; index++) {
        final text = (await core.call('readOpened', [handle, index]))! as String;
        if (text.isEmpty) break;
        out.add(base64Decode(text));
      }
      return out.takeBytes();
    }

    String vaultId() => core.vault.registry.active;

    Future<bool> kept(String id) => core.sync.fileBlobs.exists(vaultId(), id);

    setUp(() async {
      await core.vault.applySynced(
        Lists(
          notes: [
            SecureNote(id: 'n1', title: 'Passport', text: '', attachments: [attachment('a1')], addedAt: 1),
          ],
        ),
      );
    });

    test('say where files are kept: in this browser alone, and in the WebDAV folder with a WebDAV place', () async {
      expect((await object(core, 'state'))['fileSync'], 'local');
      await core.sync.saveSyncSettings(
        core.sync.syncSettings.copyWith(
          personal: const SyncTarget(
            dav: DavAccount(url: 'https://dav.example.com/Kemlock/', username: 'me', password: 'pw'),
            file: 'backmycodes-sync.json',
            key: 'AAAA',
          ),
        ),
      );
      expect((await object(core, 'state'))['fileSync'], 'webdav');
    });

    test('a file attached to a note is sealed and kept here, named in the note, and opens with its key', () async {
      final staged = await stage(plain);

      final note = await object(core, 'addAttachments', [
        'n1',
        [
          {'handle': staged, 'name': 'scan.pdf', 'type': 'application/pdf'},
        ],
      ]);

      final files = core.vault.lists.notes.single.files;
      expect(files.map((f) => f.name), ['a1.pdf', 'scan.pdf']);
      final added = files.last;
      expect(kmServerFileId(added), isNull);
      expect(added.size, plain.length);
      expect(note['failed'], isNull);
      final sealed = (await core.sync.fileBlobs.readSealed(vaultId(), added.id))!;
      expect(String.fromCharCodes(sealed.sublist(0, 4)), 'KMA1');
      expect(sealed.length, kma1Length(plain.length));
      expect(jsonEncode(note), isNot(contains(added.key)));

      final opened = await object(core, 'openItemFile', [
        {'kind': 'note', 'id': 'n1'},
        added.id,
      ]);
      expect(opened['size'], plain.length);
      expect(opened['name'], 'scan.pdf');
      expect(await readAll(opened['handle']! as String), plain);
      await expectLater(core.call('stageItemFile', [piece(1), staged]), failure(CoreFailure.lost), reason: 'it went into the note');
    });

    test('a removed attachment takes its file out of this browser, and the others stay', () async {
      final staged = await stage(plain);
      await core.call('addAttachments', [
        'n1',
        [
          {'handle': staged, 'name': 'scan.pdf'},
        ],
      ]);
      final added = core.vault.lists.notes.single.files.last;
      await core.sync.fileBlobs.writeSealed(vaultId(), 'a1', Uint8List.fromList([1, 2, 3]));

      await core.call('removeAttachment', ['n1', added.id]);

      expect(await kept(added.id), isFalse);
      expect(await kept('a1'), isTrue);
      expect(core.vault.lists.notes.single.files.map((f) => f.id), ['a1']);
    });

    test('a new File item keeps its file here, a replacement takes the old one out, and an item deleted for good takes its file', () async {
      final first = await stage(plain);
      final made = await object(core, 'saveFile', [
        null,
        {
          'name': 'Scan',
          'staged': {'handle': first, 'name': 'scan.bin'},
        },
      ]);
      final item = core.vault.lists.files.single;
      expect(made['name'], 'Scan');
      expect(await kept(item.file.id), isTrue);
      final opened = await object(core, 'openItemFile', [
        {'kind': 'file', 'id': item.id},
        null,
      ]);
      expect(await readAll(opened['handle']! as String), plain);

      final second = await stage(Uint8List.fromList([9, 8, 7]));
      await core.call('saveFile', [
        item.id,
        {
          'name': 'Scan',
          'staged': {'handle': second, 'name': 'new.bin'},
        },
      ]);
      final replaced = core.vault.lists.files.single;
      expect(replaced.file.id, isNot(item.file.id));
      expect(await kept(item.file.id), isFalse);
      expect(await kept(replaced.file.id), isTrue);

      // Delete moves the item to the Trash, which keeps its file for Restore; Delete for good takes it
      await core.call('deleteFile', [item.id]);
      expect(core.vault.live.files, isEmpty);
      expect(await kept(replaced.file.id), isTrue);

      await core.call('deleteFromTrash', [
        [item.id],
      ]);
      expect(core.vault.lists.files, isEmpty);
      expect(await kept(replaced.file.id), isFalse);
    });

    test('a sweep keeps the file of every entry that is still in the vault, and takes one nothing names', () async {
      await core.sync.fileBlobs.writeSealed(vaultId(), 'a1', Uint8List.fromList([1]));
      await core.sync.fileBlobs.writeSealed(vaultId(), 'orphan', Uint8List.fromList([2]));

      await core.itemFiles.sweep();

      expect(await kept('a1'), isTrue);
      expect(await kept('orphan'), isFalse);
    });

    test('the copies of files the server holds are dropped from the store, and a file that is not on the server stays', () async {
      await core.sync.fileBlobs.writeSealed(vaultId(), 'up', Uint8List.fromList([1]));
      await core.sync.fileBlobs.writeSealed(vaultId(), 'here', Uint8List.fromList([2]));

      await core.itemFiles.dropHere([attachment('up', onServer: true), attachment('here')]);

      expect(await kept('up'), isFalse);
      expect(await kept('here'), isTrue);
    });

    test('a sweep that runs while a file is attached does not take the new file', () async {
      final staged = await stage(plain);
      await core.sync.fileBlobs.writeSealed(vaultId(), 'orphan', Uint8List.fromList([2]));

      // Started first, so it lists the store before the attach has written, and goes on after the attach has named its file
      final sweeping = core.itemFiles.sweep();
      await core.call('addAttachments', [
        'n1',
        [
          {'handle': staged, 'name': 'scan.pdf'},
        ],
      ]);
      await sweeping;
      await core.itemFiles.sweep();

      final added = core.vault.lists.notes.single.files.last;
      expect(await kept(added.id), isTrue);
      expect(await kept('orphan'), isFalse);
    });

    test('a file this browser lacks, with no folder to fetch it from, does not open', () async {
      await expectLater(
        core.call('openItemFile', [
          {'kind': 'note', 'id': 'n1'},
          'a1',
        ]),
        failure(CoreFailure.failed),
      );
    });

    test('a file the folder holds is fetched when it is opened, checked, and kept', () async {
      final sealed = await sealAttachment(plain, name: 'far.bin', now: 1);
      final served = <String>[];
      final folderCore = await CoreService.start(
        fakePlatform(
          MemoryArea(),
          clientFor: (_) => MockClient((request) async {
            served.add('${request.method} ${request.url.path}');
            if (request.method == 'GET' && request.url.path == '/Kemlock/backmycodes-file-${sealed.entry.id}') {
              return http.Response.bytes(sealed.sealed, 200);
            }
            return http.Response('', 404);
          }),
        ),
        const CoreData(),
      );
      await folderCore.call('createVault', [password]);
      await folderCore.sync.saveSyncSettings(
        folderCore.sync.syncSettings.copyWith(
          personal: const SyncTarget(
            dav: DavAccount(url: 'https://dav.example.com/Kemlock/', username: 'me', password: 'pw'),
            file: 'backmycodes-sync.json',
            key: 'AAAA',
          ),
        ),
      );
      await folderCore.vault.applySynced(
        Lists(
          files: [VaultFile(id: f1, name: 'Far', file: sealed.entry, addedAt: 1)],
        ),
      );
      final id = folderCore.vault.registry.active;
      expect(await folderCore.sync.fileBlobs.exists(id, sealed.entry.id), isFalse);

      final opened = await object(folderCore, 'openItemFile', [
        {'kind': 'file', 'id': f1},
        null,
      ]);

      expect(opened['size'], plain.length);
      expect(served, ['GET /Kemlock/backmycodes-file-${sealed.entry.id}']);
      expect(await folderCore.sync.fileBlobs.readSealed(id, sealed.entry.id), sealed.sealed);
      await folderCore.call('lock');
    });

    test(
      'a file only the folder holds is brought into the store for a note that moves into a WebDAV space, and one nothing holds refuses',
      () async {
        final sealed = await sealAttachment(plain, name: 'far.bin', now: 1);
        final folderCore = await CoreService.start(
          fakePlatform(
            MemoryArea(),
            clientFor: (_) => MockClient((request) async {
              if (request.method == 'GET' && request.url.path == '/Kemlock/backmycodes-file-${sealed.entry.id}') {
                return http.Response.bytes(sealed.sealed, 200);
              }
              return http.Response('', 404);
            }),
          ),
          const CoreData(),
        );
        await folderCore.call('createVault', [password]);
        await folderCore.sync.saveSyncSettings(
          folderCore.sync.syncSettings.copyWith(
            personal: const SyncTarget(
              dav: DavAccount(url: 'https://dav.example.com/Kemlock/', username: 'me', password: 'pw'),
              file: 'backmycodes-sync.json',
              key: 'AAAA',
            ),
          ),
        );
        final id = folderCore.vault.registry.active;
        expect(await folderCore.sync.fileBlobs.exists(id, sealed.entry.id), isFalse);

        await folderCore.itemFiles.bringHere(null, [sealed.entry]);

        expect(await folderCore.sync.fileBlobs.readSealed(id, sealed.entry.id), sealed.sealed);
        final lost = await sealAttachment(plain, name: 'lost.bin', now: 1);
        await expectLater(folderCore.itemFiles.bringHere(null, [lost.entry]), failure(CoreFailure.failed));
        await folderCore.call('lock');
      },
    );

    test('a file the folder holds that is not the one the entry names does not open and is not kept', () async {
      final sealed = await sealAttachment(plain, name: 'far.bin', now: 1);
      final other = await sealAttachment(plain, name: 'far.bin', now: 1);
      final folderCore = await CoreService.start(
        fakePlatform(MemoryArea(), clientFor: (_) => MockClient((request) async => http.Response.bytes(other.sealed, 200))),
        const CoreData(),
      );
      await folderCore.call('createVault', [password]);
      await folderCore.sync.saveSyncSettings(
        folderCore.sync.syncSettings.copyWith(
          personal: const SyncTarget(
            dav: DavAccount(url: 'https://dav.example.com/Kemlock/', username: 'me', password: 'pw'),
            file: 'backmycodes-sync.json',
            key: 'AAAA',
          ),
        ),
      );
      await folderCore.vault.applySynced(
        Lists(
          files: [VaultFile(id: f1, name: 'Far', file: sealed.entry, addedAt: 1)],
        ),
      );

      await expectLater(
        folderCore.call('openItemFile', [
          {'kind': 'file', 'id': f1},
          null,
        ]),
        failure(CoreFailure.failed),
      );
      expect(await folderCore.sync.fileBlobs.exists(folderCore.vault.registry.active, sealed.entry.id), isFalse);
      await folderCore.call('lock');
    });

    test('a file of a Kemlock Server space needs Kemlock Server', () async {
      await core.vault.applySynced(
        Lists(
          notes: [
            ...core.vault.lists.notes,
            SecureNote(id: 'n2', title: 'Team', text: '', spaceId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', addedAt: 1),
          ],
        ),
      );
      final staged = await stage(Uint8List(10));

      await expectLater(
        core.call('addAttachments', [
          'n2',
          [
            {'handle': staged, 'name': 'x.txt'},
          ],
        ]),
        failure(CoreFailure.unavailable),
      );
    });

    test('a File item needs a file when it is new', () async {
      await expectLater(
        core.call('saveFile', [
          null,
          {'name': 'x'},
        ]),
        failure(CoreFailure.invalid),
      );
    });
  });

  group('files kept here and Kemlock Server', () {
    test('a file kept here goes up with its item once the vault syncs with Kemlock Server: the run reads it from this browser', () async {
      await core.vault.applySynced(
        Lists(
          notes: [
            SecureNote(id: 'n1', title: 'Passport', text: '', attachments: [attachment('a1')], addedAt: 1),
          ],
        ),
      );
      await core.sync.fileBlobs.writeSealed(core.vault.registry.active, 'a1', Uint8List.fromList([4, 5, 6]));

      expect(await core.sync.fileStore.readSealed('a1'), [4, 5, 6]);
      expect(await core.sync.fileStore.readSealed('other'), isNull);
    });
  });

  group('File items', () {
    setUp(() async {
      await core.vault.applySynced(
        Lists(
          files: [
            VaultFile(
              id: f1,
              name: 'Passport scan',
              notes: 'front and back',
              file: attachment('a1', onServer: true),
              addedAt: 5,
              pinned: true,
            ),
            VaultFile(id: f2, name: 'Draft', file: attachment('a2'), addedAt: 0),
          ],
        ),
      );
    });

    test('are listed by name with the size and whether the server holds the file, and never the key', () async {
      final views = await list(core, 'files');
      expect(views.map((v) => v['name']), ['Passport scan', 'Draft']);
      expect(views[0], containsPair('fileName', 'a1.pdf'));
      expect(views[0], containsPair('size', 1200));
      expect(views[0], containsPair('type', 'application/pdf'));
      expect(views[0], containsPair('onServer', true));
      expect(views[0], containsPair('pinned', true));
      expect(views[0], containsPair('links', 0));
      expect(views[1], containsPair('onServer', false));
      expect(jsonEncode(views), isNot(contains('a2V5')));
      expect(views[0].containsKey('notes'), isFalse);
    });

    test('are revealed with their notes', () async {
      final full = await object(core, 'revealFile', [f1]);
      expect(full['notes'], 'front and back');
      expect(jsonEncode(full), isNot(contains('a2V5')));
      expect((await object(core, 'revealFile', [f2]))['notes'], '');
      await expectLater(core.call('revealFile', ['nope']), failure(CoreFailure.notFound));
    });

    test('change their name, notes, pin and tags without a file, and keep the file as it was', () async {
      final before = core.vault.lists.files.first.file.toJson();
      final view = await object(core, 'saveFile', [
        f1,
        {
          'name': 'Passport',
          'notes': '',
          'pinned': false,
          'tags': ['id'],
        },
      ]);
      expect(view['name'], 'Passport');
      expect(view['pinned'], isFalse);
      expect(view['tags'], ['id']);
      final held = core.vault.lists.files.first;
      expect(held.notes, isNull);
      expect(held.file.toJson(), before);
      await expectLater(
        core.call('saveFile', [
          f1,
          {'name': '  '},
        ]),
        failure(CoreFailure.invalid),
      );
    });

    test('keep their notes when a save names none, and what a save leaves as it is, spaces and all', () async {
      await core.vault.applySynced(
        Lists(
          files: [
            ...core.vault.lists.files,
            VaultFile(id: f3, name: ' Padded ', notes: ' kept ', file: attachment('a3'), addedAt: 1),
          ],
        ),
      );
      await core.call('saveFile', [
        f1,
        {'name': 'Passport scan'},
      ]);
      expect(core.vault.lists.files.first.notes, 'front and back', reason: 'a call with no notes keeps them');
      await core.call('saveFile', [
        f3,
        {'name': 'Padded', 'notes': 'kept', 'pinned': true},
      ]);
      final held = core.vault.lists.files.last;
      expect(held.name, ' Padded ', reason: 'a name that is the same once trimmed is not rewritten');
      expect(held.notes, ' kept ');
      expect(held.pinned, isTrue);
    });

    test('keep the item and its server file as they were when a new file does not go up', () async {
      await useKemlock(core);
      await serverHolds(f1, 'file', core.vault.lists.files.first.toJson());
      final staged = await object(core, 'stageItemFile', [piece(10), null]);
      await expectLater(
        core.call('saveFile', [
          f1,
          {
            'name': 'Passport scan',
            'staged': {'handle': staged['handle'], 'name': 'new.pdf'},
          },
        ]),
        failure(CoreFailure.failed),
      );
      final file = core.vault.lists.files.first.file;
      expect(file.id, 'a1', reason: 'the item never named the new file, so the old one is not lost with it');
      expect(file.extra['kemlockFile'], 'server-a1');
      expect(await pendingRecords(), isNull);
      await core.call('stageItemFile', [piece(1), staged['handle']]);
    });

    test('are not kept when their new file does not go up, and a replaced file of an item no run wrote comes back', () async {
      await useKemlock(core);
      final staged = await object(core, 'stageItemFile', [piece(10), null]);
      await expectLater(
        core.call('saveFile', [
          null,
          {
            'name': 'New',
            'staged': {'handle': staged['handle'], 'name': 'new.pdf'},
          },
        ]),
        failure(CoreFailure.failed),
      );
      expect(core.vault.lists.files.map((f) => f.id), [f1, f2]);
      await expectLater(
        core.call('saveFile', [
          f2,
          {
            'name': 'Draft',
            'staged': {'handle': staged['handle'], 'name': 'again.pdf'},
          },
        ]),
        failure(CoreFailure.failed),
      );
      expect(core.vault.lists.files.last.file.id, 'a2');
      expect(await pendingRecords(), isNull);
    });

    test('stay, with their file kept here, when the item may be on the server and the file did not go up', () async {
      await useKemlock(core);
      // A write of the item was sent: the cache records it before sending
      await core.vault.vault.saveEncryptedValue(
        keyKemlockCache,
        KmCache(
          sent: {
            f2: [(revision: 1, hash: 'hash')],
          },
        ).toJson(),
        core.vault.session!,
      );
      final staged = await object(core, 'stageItemFile', [piece(10), null]);
      await core.call('saveFile', [
        f2,
        {
          'name': 'Draft',
          'staged': {'handle': staged['handle'], 'name': 'again.pdf'},
        },
      ]);
      final file = core.vault.lists.files.last.file;
      expect(file.id, isNot('a2'));
      expect(await core.sync.fileStore.readSealed(file.id), isNotNull);
      expect(await pendingRecords(), isNull);
    });

    test('of a space stay too, when the space’s item may be on the server', () async {
      await useKemlock(core);
      const space = '33333333-3333-4333-8333-333333333333';
      core.vault.editGuard = null;
      core.vault.spaceNote = null;
      await core.vault.saveChanged((held) => listsWithEntry(held, held.files.singleWhere((item) => item.id == f2).inSpace(space)));
      // A write of the item was sent: the space's cache records it
      await core.vault.vault.saveEncryptedValue(
        spaceCacheKey(space),
        KmCache(
          sent: {
            f2: [(revision: 1, hash: 'hash')],
          },
        ).toJson(),
        core.vault.session!,
      );
      final staged = await object(core, 'stageItemFile', [piece(10), null]);
      await core.call('saveFile', [
        f2,
        {
          'name': 'Draft',
          'staged': {'handle': staged['handle'], 'name': 'again.pdf'},
        },
      ]);
      final file = core.vault.lists.files.singleWhere((item) => item.id == f2).file;
      expect(file.id, isNot('a2'));
      expect(await core.sync.fileStore.readSealed(file.id), isNotNull);
    });

    test('are deleted', () async {
      await core.call('deleteFile', [f2]);
      expect((await list(core, 'files')).map((v) => v['id']), [f1]);
      await expectLater(core.call('deleteFile', [f2]), failure(CoreFailure.notFound));
    });

    test('are linked to other items, and show it', () async {
      final note = await object(core, 'saveNote', [
        null,
        {'title': 'Trip', 'text': ''},
      ]);
      final view = await object(core, 'saveFile', [
        f1,
        {
          'name': 'Passport scan',
          'links': [
            {'kind': 'note', 'id': note['id']},
          ],
        },
      ]);
      expect(view['links'], 1);
      expect(core.vault.lists.notes.single.links, hasLength(1));
      expect(
        (await list(core, 'linkedItems', [
          {'kind': 'file', 'id': f1},
        ])).single['name'],
        'Trip',
      );
    });
  });

  group('attachments', () {
    setUp(() async {
      await core.vault.applySynced(
        Lists(
          notes: [
            SecureNote(id: 'n1', title: 'Papers', text: 't', attachments: [attachment('a1', onServer: true), attachment('a2')], addedAt: 1),
          ],
        ),
      );
    });

    test('are shown with their id, size, type and hash, whether the server holds them, and not their key', () async {
      final full = await object(core, 'revealNote', ['n1']);
      expect(full['attachments'], [
        {'id': 'a1', 'name': 'a1.pdf', 'size': 1200, 'type': 'application/pdf', 'sha256': sha, 'onServer': true},
        {'id': 'a2', 'name': 'a2.pdf', 'size': 1200, 'type': 'application/pdf', 'sha256': sha, 'onServer': false},
      ]);
      expect(jsonEncode(full), isNot(contains('a2V5')));
    });

    test('one is removed, and the others stay as they were', () async {
      await useKemlock(core);
      final before = core.vault.lists.notes.single.files.first.toJson();
      final full = await object(core, 'removeAttachment', ['n1', 'a2']);
      expect((full['attachments']! as List<Object?>), hasLength(1));
      expect(core.vault.lists.notes.single.files.single.toJson(), before);
      await expectLater(core.call('removeAttachment', ['n1', 'a2']), failure(CoreFailure.notFound));
      final empty = await object(core, 'removeAttachment', ['n1', 'a1']);
      expect(empty['attachments'], isEmpty);
      expect(core.vault.lists.notes.single.attachments, isNull);
    });

    test('keep their files as they were when new ones do not go up, whether the server holds the note or not', () async {
      await useKemlock(core);
      final staged = await object(core, 'stageItemFile', [piece(10), null]);
      final args = [
        'n1',
        [
          {'handle': staged['handle'], 'name': 'new.pdf'},
        ],
      ];
      await expectLater(core.call('addAttachments', args), failure(CoreFailure.failed));
      expect(core.vault.lists.notes.single.files.map((f) => f.id), ['a1', 'a2'], reason: 'a note the server does not hold');
      final held = SecureNote(id: f3, title: 'Held', text: '', attachments: [attachment('b1', onServer: true)], addedAt: 1);
      await core.vault.applySynced(Lists(notes: [...core.vault.lists.notes, held]));
      await serverHolds(f3, 'note', held.toJson());
      await expectLater(
        core.call('addAttachments', [
          f3,
          [
            {'handle': staged['handle'], 'name': 'new.pdf'},
          ],
        ]),
        failure(CoreFailure.failed),
      );
      expect(core.vault.lists.notes.last.files.map((f) => f.id), ['b1'], reason: 'a note the server holds');
      expect(await pendingRecords(), isNull);
      await core.call('stageItemFile', [piece(1), staged['handle']]);
    });

    test('one is removed without Kemlock Server too: this browser keeps its own files and the folder deletes its copy', () async {
      await core.call('removeAttachment', ['n1', 'a2']);
      expect(core.vault.lists.notes.single.files.map((f) => f.id), ['a1']);
    });
  });

  group('an opened file', () {
    test('is unknown unless the core holds it, and closing one it does not hold is harmless', () async {
      await expectLater(core.call('readOpened', ['nope', 0]), failure(CoreFailure.lost));
      await core.call('closeOpened', ['nope']);
    });

    test('and a staged file can be let go of while the vault is locked', () async {
      final staged = await object(core, 'stageItemFile', [piece(3), null]);
      await core.call('lock');
      await core.call('closeOpened', ['nope']);
      await core.call('releaseStaged', [staged['handle']]);
      await expectLater(core.call('files'), failure(CoreFailure.locked));
    });
  });

  group('a file that never went up', () {
    Future<void> remember(List<Map<String, Object?>> records) =>
        core.vault.vault.saveEncryptedValue(keyExtensionPendingFiles, records, core.vault.session!);

    test('is taken out of its item when nothing holds its bytes, and one the server holds stays', () async {
      await core.vault.applySynced(
        Lists(
          notes: [
            SecureNote(id: 'n1', title: 'Papers', text: 't', attachments: [attachment('a1', onServer: true), attachment('a2')], addedAt: 1),
          ],
          files: [
            VaultFile(id: f1, name: 'New', file: attachment('a3'), addedAt: 1),
            VaultFile(id: f2, name: 'Replaced', file: attachment('a4'), addedAt: 1),
            VaultFile(id: f3, name: 'Up', file: attachment('a5', onServer: true), addedAt: 1),
          ],
        ),
      );
      await remember([
        {'item': 'n1', 'kind': 'note', 'file': 'a1', 'fresh': false},
        {'item': 'n1', 'kind': 'note', 'file': 'a2', 'fresh': false},
        {'item': f1, 'kind': 'file', 'file': 'a3', 'fresh': true},
        {'item': f2, 'kind': 'file', 'file': 'a4', 'fresh': false, 'prior': attachment('old', onServer: true).toJson()},
        {'item': f3, 'kind': 'file', 'file': 'a5', 'fresh': false},
      ]);
      await core.itemFiles.settle();
      expect(core.vault.lists.notes.single.files.map((f) => f.id), ['a1']);
      expect(core.vault.lists.files.map((f) => f.id), [f2, f3]);
      expect(core.vault.lists.files.first.file.id, 'old', reason: 'a replaced file is put back');
      expect(await core.vault.vault.loadEncryptedValue(keyExtensionPendingFiles, core.vault.session!), isNull);
    });

    test('is left alone while its bytes are held, because it is going up', () async {
      await core.vault.applySynced(
        Lists(
          files: [VaultFile(id: f1, name: 'New', file: attachment('a3'), addedAt: 1)],
        ),
      );
      await remember([
        {'item': f1, 'kind': 'file', 'file': 'a3', 'fresh': true},
      ]);
      core.itemFiles.pending.put('a3', Uint8List(3));
      await core.itemFiles.settle();
      expect(core.vault.lists.files, hasLength(1));
      expect(await core.vault.vault.loadEncryptedValue(keyExtensionPendingFiles, core.vault.session!), isNotNull);
    });

    test('is not settled when the vault opens, or before a run: the server may name it already', () async {
      await core.vault.applySynced(
        Lists(
          files: [VaultFile(id: f1, name: 'New', file: attachment('a3'), addedAt: 1)],
        ),
      );
      await remember([
        {'item': f1, 'kind': 'file', 'file': 'a3', 'fresh': true},
      ]);
      await core.call('lock');
      await core.call('unlock', [password]);
      expect(core.vault.lists.files, hasLength(1));
    });

    test('is settled once a run has merged, which brings in what the server named', () async {
      await core.vault.applySynced(
        Lists(
          files: [VaultFile(id: f1, name: 'New', file: attachment('a3'), addedAt: 1)],
        ),
      );
      await remember([
        {'item': f1, 'kind': 'file', 'file': 'a3', 'fresh': true},
      ]);
      // The merge named the file (a run that went through before the worker stopped), so nothing is taken out
      await core.vault.applySynced(
        Lists(
          files: [VaultFile(id: f1, name: 'New', file: attachment('a3', onServer: true), addedAt: 1)],
        ),
      );
      await core.sync.afterMerge!();
      expect(core.vault.lists.files.single.file.extra['kemlockFile'], 'server-a3');
      expect(await core.vault.vault.loadEncryptedValue(keyExtensionPendingFiles, core.vault.session!), isNull);
      // What the merge left unnamed goes
      await remember([
        {'item': f1, 'kind': 'file', 'file': 'a9', 'fresh': true},
      ]);
      await core.vault.applySynced(
        Lists(
          files: [VaultFile(id: f1, name: 'New', file: attachment('a9'), addedAt: 1)],
        ),
      );
      await core.sync.afterMerge!();
      expect(core.vault.lists.files, isEmpty);
    });
  });
}
