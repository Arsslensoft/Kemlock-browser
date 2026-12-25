// Shared spaces in the core (docs/plans/add-spaces.md): what needs no server of Klavidor's: the WebDAV spaces the vault joined, the
// rule that a space that has not been checked this session hides its logins and takes no change, and what the item views say of the
// space they are in. The chain, its keys and the manifest are Klavidor-core's, held by its own tests.
import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:kemlock_core/features/spaces/space_bridge.dart';
import 'package:kemlock_core/features/spaces/space_head_store.dart';
import 'package:kemlock_core/features/spaces/space_restore.dart' show ChainRestore;
import 'package:kemlock_core/features/sync/kemlock/km_cache.dart';
import 'package:kemlock_core/features/sync/kemlock/km_models.dart';
import 'package:kemlock_core/features/sync/sync.dart';
import 'package:kemlock_core/features/sync/sync_crypto.dart';
import 'package:kemlock_core/features/sync/sync_merge.dart';
import 'package:kemlock_core/models/item_history.dart';
import 'package:kemlock_core/models/secure_note.dart';
import 'package:kemlock_core/vault/vault_store.dart' show VaultSession;
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/platform.dart';
import 'package:kemlock_extension_core/src/spaces_service.dart' show keySpacesOlder, kmAnchorsOf, spaceCacheKey;
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';
const inviteCode = 'K7PQ-2M9X-DARF';
const folder = 'https://dav.example.com/kemlock/';
const serverSpace = '3f1c2a9e-5b7d-4c1e-8a2b-9d4e6f708192';

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

Future<Map<String, Object?>> object(CoreService core, String method, [List<Object?> args = const []]) async =>
    (await core.call(method, args))! as Map<String, Object?>;

Future<List<Map<String, Object?>>> list(CoreService core, String method, [List<Object?> args = const []]) async =>
    ((await core.call(method, args))! as List<Object?>).cast<Map<String, Object?>>();

/// An anchor store that holds [held] and nothing else.
class HeldAnchors implements SpaceAnchorStorage {
  HeldAnchors(this.held);

  SpaceAnchors held;

  @override
  Future<SpaceAnchors> load(VaultSession session) async => held;

  @override
  Future<SpaceAnchors> restore(String space, ChainRestore restore, VaultSession session) async => held = held.restoring(space, restore);

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// A WebDAV folder in memory: the space's file, as the server holds it.
class Folder {
  Folder(this.name);

  final String name;
  String? body;
  var writes = 0;

  /// Asked once, on the next read of the file: what the person does while a run is under way.
  Future<void> Function()? onGet;

  http.Client client() => MockClient((request) async {
    if (!request.url.path.endsWith(name)) return http.Response('not found', 404);
    if (request.method == 'GET') {
      final edit = onGet;
      onGet = null;
      await edit?.call();
    }
    if (request.method == 'GET') {
      return body == null ? http.Response('not found', 404) : http.Response(body!, 200, headers: {'ETag': '"v$writes"'});
    }
    if (request.method == 'PUT') {
      body = request.body;
      writes++;
      return http.Response('', 201);
    }
    if (request.method == 'DELETE') {
      body = null;
      return http.Response('', 204);
    }
    return http.Response('no', 405);
  });
}

void main() {
  final key = Uint8List.fromList(List.generate(32, (i) => 255 - i));
  late Folder dav;
  late CoreService core;
  late String invite;

  setUpAll(() async {
    invite = await sealInvite(SpaceInvite(id: 'team', name: 'Team', file: spaceFile('team'), key: key), inviteCode);
  });

  setUp(() async {
    dav = Folder(spaceFile('team'));
    dav.body = await encryptSyncFile(const SyncDoc(), key);
    final platform = fakePlatform(MemoryArea(), clientFor: (_) => dav.client());
    core = await CoreService.start(platform, CoreData(publicSuffixList: smallSuffixList));
    await core.call('createVault', [password]);
  });

  Future<String> addLogin(String name) async {
    final saved = await object(core, 'saveLogin', [
      null,
      {
        'name': name,
        'username': 'sam',
        'password': 'p4ss-$name',
        'websites': ['$name.example.com'],
      },
    ]);
    return saved['id']! as String;
  }

  Future<void> join() => core.call('joinDavSpace', [
    {'invite': invite, 'code': inviteCode, 'folder': folder, 'username': 'sam', 'password': 'dav'},
  ]);

  test('the spaces’ methods are listed for the bridge', () {
    expect(
      CoreService.methods,
      containsAll([
        'spaces',
        'space',
        'spaceContact',
        'spaceTrust',
        'spaceAnswer',
        'moveItem',
        'hiddenLoginIds',
        'joinDavSpace',
        'spaceReplaceKeys',
        'moveDavSpace',
        'closeDavCopy',
        'mergeDavSpace',
        'deleteDavFile',
      ]),
    );
  });

  test('a run carries the tombstone of the last space forgotten, and nothing where there was never one', () async {
    final session = VaultSession(publicKey: Uint8List(0), secretKey: Uint8List(0));
    final store = HeldAnchors(SpaceAnchors());
    expect(await kmAnchorsOf(store, session).load(), isNull);
    store.held = SpaceAnchors().forgetting(serverSpace, 1);
    expect(await kmAnchorsOf(store, session).load(), store.held.toJson());
  });

  test('"Keep" waits for the person over a folder’s file that lost its counter, as a run does', () async {
    const passphrase = 'a long sync passphrase';
    final file = Folder(syncFile);
    final syncing = await CoreService.start(
      fakePlatform(MemoryArea(), clientFor: (_) => file.client()),
      CoreData(publicSuffixList: smallSuffixList),
    );
    await syncing.call('createVault', [password]);
    await syncing.call('signInWebdav', [
      {'folder': folder, 'username': '', 'password': ''},
    ]);
    await syncing.call('answerStep', [
      {'step': 'passphrase', 'passphrase': passphrase},
    ]);
    await syncing.call('answerStep', [
      {'step': 'firstSync', 'go': true},
    ]);
    await syncing.call('syncNow');
    final kdf = readKdf(file.body!)!;
    final stripped = await encryptSyncFile(const SyncDoc(), await deriveSyncKey(passphrase, kdf), kdf: kdf);
    file.body = stripped;

    final status = await object(syncing, 'keepRemovals');
    expect(status['problem'], 'missing');
    expect(file.body, stripped);

    // The person's word lets the same "keep" run count on from it
    await syncing.call('restartSyncFile');
    expect((await object(syncing, 'syncStatus'))['problem'], isNull);
    expect(file.body, isNot(stripped));
  });

  group('a vault that syncs with a folder', () {
    late Folder file;
    late CoreService syncing;

    setUp(() async {
      file = Folder(syncFile);
      syncing = await CoreService.start(
        fakePlatform(MemoryArea(), clientFor: (_) => file.client()),
        CoreData(publicSuffixList: smallSuffixList),
      );
      await syncing.call('createVault', [password]);
      await syncing.call('signInWebdav', [
        {'folder': folder, 'username': '', 'password': ''},
      ]);
      await syncing.call('answerStep', [
        {'step': 'passphrase', 'passphrase': 'a long sync passphrase'},
      ]);
      await syncing.call('answerStep', [
        {'step': 'firstSync', 'go': true},
      ]);
    });

    Future<String> save(String name) async =>
        (await object(syncing, 'saveLogin', [
              null,
              {'name': name, 'username': 'sam', 'password': 'p4ss-$name'},
            ]))['id']!
            as String;

    test('"Remove" answers the run it was given to, and no later one', () async {
      final ids = [for (var i = 0; i < 5; i++) await save('login $i')];
      await syncing.call('syncNow');
      for (final id in ids) {
        await syncing.call('deleteLogin', [id]);
      }
      // Trashed entries stay in the file: only deleting them for good removes anything
      await syncing.call('deleteFromTrash', [ids]);
      expect((await object(syncing, 'syncNow'))['problem'], 'removals');

      file.onGet = () async => throw http.ClientException('unreachable');
      await syncing.call('confirmRemovals');
      final held = file.body;
      expect((await object(syncing, 'syncNow'))['problem'], 'removals');
      expect(file.body, held);
    });

    test('entries deleted for good out of a Trash the file knows do not stop the run', () async {
      final ids = [for (var i = 0; i < 5; i++) await save('login $i')];
      for (final id in ids) {
        await syncing.call('deleteLogin', [id]);
      }
      await syncing.call('syncNow');
      await syncing.call('deleteFromTrash', [ids]);

      expect((await object(syncing, 'syncNow'))['problem'], isNull);
    });

    test('a sync asked for while the work after a merge runs is made', () async {
      Future<Object?>? asked;
      var writes = 0;
      syncing.sync.afterMerge = () async {
        if (asked != null) return;
        await save('late');
        writes = file.writes;
        asked = syncing.sync.syncNow();
      };
      await syncing.call('syncNow');
      await asked;
      expect(file.writes, greaterThan(writes));
    });
  });

  /// Makes the vault one that syncs with a Klavidor Server account (nobody is signed in: a run of it fails).
  Future<void> useKemlock() => core.sync.saveSyncSettings(
    core.sync.syncSettings.copyWith(
      kemlock: const KemlockTarget(
        accountId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
        email: 'sam@example.co',
        servers: [KemlockServer(url: 'https://kem.example.co', role: KemlockServer.home)],
        deviceId: 'device',
      ),
    ),
  );

  /// A login in the WebDAV space, one in a server space and one of the person's own: their ids.
  Future<({String shared, String server, String own})> threePlaces() async {
    await join();
    final shared = await addLogin('orbit');
    await core.call('moveItem', ['login', shared, 'team', null]);
    final server = await addLogin('docs');
    final own = await addLogin('mail');
    await core.vault.saveChanged(
      (lists) => Lists(logins: [for (final login in lists.logins) login.id == server ? login.inSpace(serverSpace) : login]),
    );
    await useKemlock();
    return (shared: shared, server: server, own: own);
  }

  Future<List<Object?>> ids() async => [for (final login in await list(core, 'logins')) login['id']];

  test('a space that stopped on a restored server offers its copy, and taking it keeps only what was deleted here', () async {
    await useKemlock();
    const gone = '5c3e4d1a-7b9c-4e2f-8a1d-6f0e9c8b7a65';
    await core.vault.vault.saveEncryptedValue(
      spaceCacheKey(serverSpace),
      KmCache(
        cursor: '7',
        extra: {
          kmRestoredDeletionsKey: {gone: 5},
        },
      ).toJson(),
      core.vault.session!,
    );
    core.sync.spaces.problems[serverSpace] = 'kemlockOlder';
    expect(core.sync.status(), containsPair('problem', 'kemlockOlder'));
    await core.sync.acceptRestored();
    final left = KmCache.fromJson(await core.vault.vault.loadEncryptedValue(spaceCacheKey(serverSpace), core.vault.session!));
    expect(left.cursor, isNull);
    expect(left.restoredDeletions, {gone: 5});
  });

  test('a worker started since a space stopped still takes the space’s copy, not the vault’s', () async {
    await useKemlock();
    await core.vault.vault.saveEncryptedValue(spaceCacheKey(serverSpace), KmCache(cursor: '7').toJson(), core.vault.session!);
    await core.vault.vault.saveEncryptedValue(keySpacesOlder, [serverSpace], core.vault.session!);
    await core.sync.acceptRestored();
    final left = KmCache.fromJson(await core.vault.vault.loadEncryptedValue(spaceCacheKey(serverSpace), core.vault.session!));
    expect(left.cursor, isNull);
    expect(await core.vault.vault.loadEncryptedValue(keySpacesOlder, core.vault.session!), isNull);
  });

  test('signing out with a shared item never sent takes nothing, and says where it is', () async {
    final at = await threePlaces();
    final asked = await list(core, 'signOut');
    expect(asked.single, containsPair('id', serverSpace));
    expect(asked.single, containsPair('count', 1));
    expect(await ids(), unorderedEquals([at.shared, at.server, at.own]));
    expect(core.sync.syncSettings.kemlock, isNotNull);
  });

  test('signing out can keep what was never sent in the person’s own vault', () async {
    final at = await threePlaces();
    expect(await core.call('signOut', ['keep']), isNull);
    expect(await ids(), unorderedEquals([at.shared, at.server, at.own]));
    expect(core.vault.lists.logins.singleWhere((login) => login.id == at.server).spaceId, isNull);
    expect(core.sync.syncSettings.kemlock, isNull);
  });

  test('signing out can leave it behind, and a WebDAV space’s items stay', () async {
    final at = await threePlaces();
    expect(await core.call('signOut', ['leave']), isNull);
    expect(await ids(), unorderedEquals([at.shared, at.own]));
  });

  test('signing out takes the kept space keys out of every cache it leaves', () async {
    await threePlaces();
    // A space this browser knows nothing else of: its keys were replaced before its first run here
    const unknown = '44444444-4444-4444-8444-444444444444';
    await core.vault.vault.saveEncryptedValue(
      spaceCacheKey(unknown),
      KmCache(
        cursor: '7',
        extra: {
          'reportKeys': {'1': 'a2V5'},
        },
      ).toJson(),
      core.vault.session!,
    );

    expect(await core.call('signOut', ['leave']), isNull);

    final left = KmCache.fromJson(await core.vault.vault.loadEncryptedValue(spaceCacheKey(unknown), core.vault.session!));
    expect(left.cursor, '7');
    expect(left.extra, isNot(contains('reportKeys')));
  });

  test('what the server holds as it is here goes without a question', () async {
    final at = await threePlaces();
    final login = core.vault.lists.logins.singleWhere((login) => login.id == at.server);
    await core.vault.vault.saveEncryptedValue(
      spaceCacheKey(serverSpace),
      KmCache(
        items: {
          at.server: KmCachedItem(revision: 1, kind: 'login', keyVersion: 1, hash: 'hash', entry: login.toJson(), entryId: at.server),
        },
      ).toJson(),
      core.vault.session!,
    );
    expect(await core.call('signOut'), isNull);
    expect(await ids(), unorderedEquals([at.shared, at.own]));
  });

  test('an item kept that the server holds gets another id, so the space’s own stays apart from it', () async {
    await threePlaces();
    // A note: the password of a login of a space not checked this session is hidden, and it would not be kept at all
    const id = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
    final note = SecureNote(id: id, title: 'plans', text: 'changed here', spaceId: serverSpace, addedAt: 1);
    await core.vault.saveChanged((lists) => Lists(logins: lists.logins, notes: [note]));
    await core.vault.vault.saveEncryptedValue(
      spaceCacheKey(serverSpace),
      KmCache(
        items: {
          // What the server holds is older than what is here: the change was never sent
          id: KmCachedItem(
            revision: 1,
            kind: 'note',
            keyVersion: 1,
            hash: 'hash',
            entry: {...note.toJson(), 'text': '', 'updatedAt': 1},
            entryId: id,
          ),
        },
      ).toJson(),
      core.vault.session!,
    );
    expect(await core.call('signOut', ['keep']), isNull);
    final kept = core.vault.lists.notes.single;
    expect(kept.id, isNot(id));
    expect(kept.spaceId, isNull);
    expect(kept.text, 'changed here');
  });

  test('a shared note whose file never went up is not sent, though its text was', () async {
    await useKemlock();
    const id = '5c3e4d1a-7b9c-4e2f-8a1d-6f0e9c8b7a65';
    final note = SecureNote(
      id: id,
      title: 'plans',
      addedAt: 1,
      spaceId: serverSpace,
      attachments: const [NoteAttachment(id: 'ZmlsZS1vbmUtMDAwMDAwMA', name: 'a.pdf', size: 3, key: 'a2V5', addedAt: 1)],
    );
    await core.vault.saveChanged((lists) => Lists(notes: [note]));
    await core.vault.vault.saveEncryptedValue(
      spaceCacheKey(serverSpace),
      KmCache(
        items: {id: KmCachedItem(revision: 1, kind: 'note', keyVersion: 1, hash: 'hash', entry: note.toJson(), entryId: id)},
      ).toJson(),
      core.vault.session!,
    );
    final asked = await list(core, 'signOut');
    expect(asked.single, containsPair('count', 1));
  });

  test('leaving Klavidor Server for a WebDAV folder says so, and takes the server spaces’ items off', () async {
    final file = Folder(syncFile);
    final leaving = await CoreService.start(
      fakePlatform(MemoryArea(), clientFor: (_) => file.client()),
      CoreData(publicSuffixList: smallSuffixList),
    );
    await leaving.call('createVault', [password]);
    final saved = await object(leaving, 'saveLogin', [
      null,
      {'name': 'docs', 'username': 'sam', 'password': 'p4ss', 'websites': <String>[]},
    ]);
    await leaving.vault.saveChanged((lists) => Lists(logins: [for (final login in lists.logins) login.inSpace(serverSpace)]));
    await leaving.sync.saveSyncSettings(
      leaving.sync.syncSettings.copyWith(
        kemlock: const KemlockTarget(
          accountId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
          email: 'sam@example.co',
          servers: [KemlockServer(url: 'https://kem.example.co', role: KemlockServer.home)],
          deviceId: 'device',
        ),
      ),
    );
    await leaving.call('signInWebdav', [
      {'folder': folder, 'username': '', 'password': ''},
    ]);
    final step = await object(leaving, 'answerStep', [
      {'step': 'passphrase', 'passphrase': 'a long sync passphrase'},
    ]);
    expect(step, containsPair('leaves', true));
    // The login in the server space was never sent: asked about before anything goes
    final asked = await object(leaving, 'answerStep', [
      {'step': 'firstSync', 'go': true},
    ]);
    expect(asked, containsPair('step', 'unsent'));
    expect((asked['spaces']! as List<Object?>).single, containsPair('count', 1));
    expect(leaving.sync.syncSettings.kemlock, isNotNull);
    await leaving.call('answerStep', [
      {'step': 'unsent', 'choice': 'leave'},
    ]);
    expect(leaving.sync.syncSettings.kemlock, isNull);
    expect((await list(leaving, 'logins')).map((login) => login['id']), isNot(contains(saved['id'])));
  });

  group('a vault that syncs nowhere', () {
    test('has no spaces on a server, and says so', () async {
      final view = await object(core, 'spaces');
      expect(view['available'], false);
      expect(view['server'], isEmpty);
      expect(view['webdav'], isEmpty);
    });

    test('takes no request about a server space', () async {
      await expectLater(core.call('space', [serverSpace]), failure(CoreFailure.invalid));
      await expectLater(core.call('spaceMake', ['Team']), failure(CoreFailure.invalid));
    });

    test('takes no key replacement, and no move of a WebDAV space', () async {
      await expectLater(core.call('spaceReplaceKeys', [serverSpace]), failure(CoreFailure.invalid));
      await join();
      await expectLater(core.call('moveDavSpace', ['team']), failure(CoreFailure.invalid));
      expect(core.sync.syncSettings.spaces.single.onServer, isNull);
    });
  });

  group('a WebDAV space', () {
    test('whose file is gone waits, and writes it again from this browser when told', () async {
      dav.body = await encryptSyncFile(const SyncDoc(seq: 3), key);
      await join();
      await core.call('syncSpaces');
      dav.body = null;

      Map<String, Object?> row(Map<String, Object?> view) => (view['webdav']! as List<Object?>).single! as Map<String, Object?>;
      final stopped = row(await object(core, 'syncSpaces'));
      expect(stopped['problem'], 'missing');
      expect(stopped['canRestartFile'], isTrue);
      expect(dav.body, isNull);

      await core.call('restartSyncFile', ['team']);
      expect(dav.body, isNotNull);
      expect(row(await object(core, 'spaces')).containsKey('problem'), isFalse);
    });

    test('is joined with its invite and its code, from an https folder only', () async {
      await expectLater(
        core.call('joinDavSpace', [
          {'invite': invite, 'code': inviteCode, 'folder': 'http://dav.example.com/kemlock/', 'username': '', 'password': ''},
        ]),
        failure('space_dav_insecure'),
      );
      await expectLater(
        core.call('joinDavSpace', [
          {'invite': 'not an invite', 'code': inviteCode, 'folder': folder, 'username': '', 'password': ''},
        ]),
        failure('space_dav_invite_format'),
      );
      await expectLater(
        core.call('joinDavSpace', [
          {'invite': invite, 'code': 'AAAA-AAAA-AAAA', 'folder': folder, 'username': '', 'password': ''},
        ]),
        failure('space_dav_invite_code'),
      );
      expect((await object(core, 'spaces'))['webdav'], isEmpty);
    });

    test('is listed once joined, and not joined twice', () async {
      await join();
      final row = ((await object(core, 'spaces'))['webdav']! as List<Object?>).single! as Map<String, Object?>;
      expect(row, containsPair('id', 'team'));
      expect(row, containsPair('name', 'Team'));
      expect(row, containsPair('status', 'webdav'));
      await expectLater(join(), failure('space_dav_joined'));
    });

    test('refuses a file the invite’s key doesn’t open', () async {
      dav.body = await encryptSyncFile(const SyncDoc(), Uint8List(32));
      await expectLater(join(), failure('space_dav_key'));
    });

    test('takes an item in and out, and its view says where it is', () async {
      await join();
      final id = await addLogin('orbit');
      await core.call('moveItem', ['login', id, 'team', null]);
      final inSpace = (await list(core, 'logins')).single;
      expect(inSpace['space'], {'id': 'team', 'name': 'Team', 'canEdit': true, 'passwordHidden': false});
      expect(await core.call('hiddenLoginIds'), isEmpty);
      await core.call('moveItem', ['login', id, null, null]);
      expect((await list(core, 'logins')).single.containsKey('space'), isFalse);
    });

    test('gives an item a new id between the vault and the space when the vault syncs to a server', () async {
      await join();
      final id = await addLogin('orbit');
      await useKemlock();
      final into = (await core.call('moveItem', ['login', id, 'team', null]))! as String;
      expect(into, isNot(id));
      expect(await ids(), [into]);
      final out = (await core.call('moveItem', ['login', into, null, null]))! as String;
      expect(out, isNot(into));
      expect(await ids(), [out]);
      expect(await core.call('takeRenamedIds'), containsPair(into, out));
    });

    test('leaves an item’s history behind when it goes into a space, and keeps it when it comes out (TH-H3)', () async {
      await join();
      final id = await addLogin('orbit');
      await core.call('saveLogin', [
        id,
        {'name': 'orbit', 'username': 'sam', 'password': 'new-secret'},
      ]);
      expect(versionsOf(core.vault.lists.logins.single), isNotEmpty);

      await core.call('moveItem', ['login', id, 'team', null]);

      expect(core.vault.lists.logins.single.spaceId, 'team');
      expect(versionsOf(core.vault.lists.logins.single), isEmpty);
    });

    test('refuses to move an item that is in the Trash (TH-H3)', () async {
      await join();
      final id = await addLogin('orbit');
      await core.call('deleteLogin', [id]);

      await expectLater(core.call('moveItem', ['login', id, 'team', null]), failure(CoreFailure.notFound));
      expect(core.vault.lists.logins.single.spaceId, isNull);
    });

    test('keeps a note whose files the server holds where it is, since the browser cannot send them again', () async {
      await join();
      final file = NoteAttachment(id: 'a1', name: 'a.pdf', size: 1, key: 'a2V5', addedAt: 1, extra: {'kemlockFile': 'server-a1'});
      await core.vault.applySynced(
        Lists(
          notes: [
            SecureNote(id: 'n1', title: 'Papers', text: '', attachments: [file], addedAt: 1),
            SecureNote(id: 'n2', title: 'Plain', text: '', addedAt: 1),
          ],
        ),
      );
      await expectLater(core.call('moveItem', ['note', 'n1', 'team', null]), failure(CoreFailure.unavailable));
      expect(core.vault.lists.notes.first.spaceId, isNull);
      await core.call('moveItem', ['note', 'n2', 'team', null]);
      expect(core.vault.lists.notes.last.spaceId, 'team');
      // A WebDAV space has no server to hold a file; the vault's own items and a server space's have
      expect(core.sync.spaces.carriesFiles('team'), isFalse);
      expect(core.sync.spaces.carriesFiles(null), isTrue);
    });

    test('is synced as a scope of its own, and keeps what was put in it', () async {
      await join();
      final id = await addLogin('orbit');
      await core.call('moveItem', ['login', id, 'team', null]);
      final view = await object(core, 'syncSpaces');
      final row = ((view['webdav']! as List<Object?>).single! as Map<String, Object?>);
      expect(row['lastSync'], 1700000000000);
      expect(row.containsKey('problem'), isFalse);
      expect(dav.writes, greaterThan(0));
      expect(jsonDecode(dav.body!), containsPair('kind', 'sync'));
      // The vault's own entries never go to the space's file
      expect(dav.body, isNot(contains('orbit')));
    });

    test('learns nothing of a run that an edit made meanwhile has outdated', () async {
      await join();
      final id = await addLogin('orbit');
      await core.call('moveItem', ['login', id, 'team', null]);
      dav.onGet = () async {
        await addLogin('docs');
      };
      // The run is told to be made again, and has kept nothing: no `known` that names what was never applied
      expect(await core.sync.spaces.runAll(), isTrue);
      expect(core.sync.scopeStates.containsKey('team'), isFalse);
      expect(await core.sync.spaces.runAll(), isFalse);
      expect(core.sync.scopeStates['team']!.known, [id]);
    });

    test('is left with its items, which leave the browser', () async {
      await join();
      final id = await addLogin('orbit');
      await addLogin('keep');
      await core.call('moveItem', ['login', id, 'team', null]);
      await core.call('leaveDavSpace', ['team']);
      expect((await list(core, 'logins')).map((login) => login['name']), ['keep']);
      expect((await object(core, 'spaces'))['webdav'], isEmpty);
    });
  });

  group('a WebDAV space and its copy on Klavidor Server', () {
    Future<void> note(SpaceCopy state, {int at = 5, SpaceCopyClosed? reason, String? owner}) async {
      final settings = core.sync.syncSettings;
      await core.sync.saveSyncSettings(
        settings.copyWith(
          spaces: [
            for (final space in settings.spaces)
              space.withOnServer(SpaceOnServer(state: state, uuid: serverSpace, at: at, reason: reason, owner: owner)),
          ],
        ),
      );
    }

    Future<Map<String, Object?>> row() async =>
        ((await object(core, 'spaces'))['webdav']! as List<Object?>).single! as Map<String, Object?>;

    test('a row says where its copies stand, and a space that moved is listed as moved', () async {
      await join();
      expect((await row()).containsKey('copy'), isFalse);
      await note(SpaceCopy.offered, owner: 'Ada');
      expect(await row(), containsPair('status', 'webdav'));
      expect((await row())['copy'], {'state': 'offered', 'serverId': serverSpace, 'owner': 'Ada', 'fileDeleted': false});
      await note(SpaceCopy.bridged);
      expect(await row(), containsPair('status', 'moved'));
      expect(((await row())['copy']! as Map<String, Object?>)['state'], 'bridged');
      await note(SpaceCopy.closed, reason: SpaceCopyClosed.removal);
      expect((await row())['copy'], containsPair('reason', 'removal'));
    });

    test('the person agrees to merge into the space that was found, and only then', () async {
      await join();
      await expectLater(core.call('mergeDavSpace', ['team']), failure(CoreFailure.invalid));
      await note(SpaceCopy.offered, owner: 'Ada');
      await core.call('mergeDavSpace', ['team']);
      expect(core.sync.syncSettings.spaces.single.onServer!.state, SpaceCopy.joining);
      expect(await row(), containsPair('status', 'moved'));
    });

    test('a move and a close need the account, and a copy to close', () async {
      await join();
      await expectLater(core.call('closeDavCopy', ['team']), failure(CoreFailure.invalid));
      await note(SpaceCopy.offered, owner: 'Ada');
      await expectLater(core.call('moveDavSpace', ['team']), failure(CoreFailure.invalid));
      await expectLater(core.call('moveDavSpace', ['nowhere']), failure(CoreFailure.invalid));
    });

    test('the file of a closed copy is deleted from its folder, and only that of a closed one', () async {
      await join();
      await expectLater(core.call('deleteDavFile', ['team']), failure(CoreFailure.invalid));
      await note(SpaceCopy.bridged);
      await expectLater(core.call('deleteDavFile', ['team']), failure(CoreFailure.invalid));
      expect(dav.body, isNotNull);
      await note(SpaceCopy.closed, reason: SpaceCopyClosed.owner);
      await core.call('deleteDavFile', ['team']);
      expect(dav.body, isNull);
      expect(((await row())['copy']! as Map<String, Object?>)['fileDeleted'], true);
    });

    test('a bridged space whose server cannot be asked is read and never written', () async {
      await join();
      final id = await addLogin('orbit');
      await core.call('moveItem', ['login', id, 'team', null]);
      await core.call('syncSpaces');
      final written = dav.writes;
      await note(SpaceCopy.bridged);
      expect(await core.sync.spaces.runAll(), isFalse);
      expect(dav.writes, written);
    });

    test('a space that moved hides its logins and keeps them where they are until its chain has been read', () async {
      await join();
      final id = await addLogin('orbit');
      await core.call('moveItem', ['login', id, 'team', null]);
      await note(SpaceCopy.bridged);
      expect(await core.call('hiddenLoginIds'), [id]);
      await expectLater(core.call('moveItem', ['login', id, null, null]), failure('space_hidden'));
      // Nothing can be put in it from here
      final other = await addLogin('docs');
      await expectLater(core.call('moveItem', ['login', other, 'team', null]), failure('space_readOnly'));
    });

    test('is left with its items even after it moved', () async {
      await join();
      final id = await addLogin('orbit');
      await core.call('moveItem', ['login', id, 'team', null]);
      await note(SpaceCopy.closed, reason: SpaceCopyClosed.keys);
      await core.call('leaveDavSpace', ['team']);
      expect(await list(core, 'logins'), isEmpty);
      expect((await object(core, 'spaces'))['webdav'], isEmpty);
    });
  });

  group('a space that was not checked this session', () {
    Future<String> inUnchecked() async {
      final id = await addLogin('orbit');
      // As a sync from another device would leave it: in a space this session's chain hasn't been read for
      await core.vault.saveChanged(
        (lists) => Lists(logins: [for (final login in lists.logins) login.id == id ? login.inSpace(serverSpace) : login]),
      );
      return id;
    }

    test('hides its logins’ passwords, and still fills them', () async {
      final id = await inUnchecked();
      expect(await core.call('hiddenLoginIds'), [id]);
      final view = (await list(core, 'logins')).single;
      expect(view['space'], containsPair('passwordHidden', true));
      expect(view['space'], containsPair('canEdit', false));
      // Filling reads the password inside the background, as the phone's autofill does
      expect(await object(core, 'revealLogin', [id]), containsPair('password', 'p4ss-orbit'));
    });

    test('takes no change to its items', () async {
      final id = await inUnchecked();
      await expectLater(
        core.call('saveLogin', [
          id,
          {'name': 'orbit', 'username': 'sam', 'password': 'other', 'websites': <String>[]},
        ]),
        failure('space_notChecked'),
      );
      await expectLater(core.call('deleteLogin', [id]), failure('space_notChecked'));
      // A login whose password the space hides stays in it: moving it out would show the password
      await expectLater(core.call('moveItem', ['login', id, null, null]), failure('space_hidden'));
      expect((await list(core, 'logins')).single['name'], 'orbit');
    });

    test('takes a password that is hidden out of the health report', () async {
      final id = await addLogin('orbit');
      final other = await addLogin('docs');
      for (final login in [id, other]) {
        await core.call('saveLogin', [
          login,
          {'name': login == id ? 'orbit' : 'docs', 'username': 'sam', 'password': 'shared-p4ss-Word-9', 'websites': <String>[]},
        ]);
      }
      Future<List<Object?>> reusedGroups() async => [
        for (final finding in (await object(core, 'securityReport'))['findings']! as List<Object?>)
          if ((finding! as Map<String, Object?>)['kind'] == 'reused') (finding as Map<String, Object?>)['itemIds'],
      ];
      expect(await reusedGroups(), [
        unorderedEquals([id, other]),
      ]);
      await core.vault.saveChanged(
        (lists) => Lists(logins: [for (final login in lists.logins) login.id == id ? login.inSpace(serverSpace) : login]),
      );
      // The one it hides no longer says that another login shares its password
      expect(await reusedGroups(), isEmpty);
    });

    test('takes no unlinking of a code from a login it holds', () async {
      final code = await object(core, 'addCode', ['otpauth://totp/Orbit:sam@orbit.test?secret=JBSWY3DPEHPK3PXP&issuer=Orbit', null, null]);
      final held = await addLogin('orbit');
      final other = await addLogin('docs');
      await core.call('linkCode', [code['id'], held]);
      await core.vault.saveChanged(
        (lists) => Lists(
          accounts: lists.accounts,
          logins: [for (final login in lists.logins) login.id == held ? login.inSpace(serverSpace) : login],
        ),
      );
      await expectLater(core.call('linkCode', [code['id'], other]), failure('space_notChecked'));
    });

    test('takes nothing in until its chain has been read', () async {
      final id = await addLogin('docs');
      await expectLater(core.call('moveItem', ['login', id, serverSpace, null]), failure('space_notChecked'));
    });
  });

  test('keeps a hidden password as it is when the form never held it', () async {
    final id = await addLogin('orbit');
    await core.call('saveLogin', [
      id,
      {'name': 'Orbit Cloud', 'username': 'sam', 'password': '', 'keepPassword': true, 'websites': <String>[]},
    ]);
    expect(await object(core, 'revealLogin', [id]), containsPair('password', 'p4ss-orbit'));
    expect((await list(core, 'logins')).single['name'], 'Orbit Cloud');
  });
}
