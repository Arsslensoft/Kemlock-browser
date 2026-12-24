// The Trash (docs/trash.md in Klavidor-core): Delete moves an item there, kept 30 days and put back by Restore; deleting it for good,
// emptying the Trash and the purge of what is 30 days old; and that no list, match, passkey answer or export sees what is in it.
import 'package:kemlock_core/features/sync/sync_merge.dart' show Lists;
import 'package:kemlock_core/models/backup_service.dart';
import 'package:kemlock_core/models/item_history.dart';
import 'package:kemlock_core/models/login.dart';
import 'package:kemlock_core/models/otp_account.dart';
import 'package:kemlock_core/models/passkey.dart';
import 'package:kemlock_core/models/secure_note.dart';
import 'package:kemlock_core/models/trash.dart' show TrashableItem;
import 'package:kemlock_core/models/vault_entry.dart';
import 'package:kemlock_core/models/vault_file.dart';
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/platform.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:kemlock_extension_core/src/vault_service.dart';
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';
const day = 24 * 60 * 60 * 1000;
var _time = 1700000000000;

DateTime _clock() => DateTime.fromMillisecondsSinceEpoch(_time, isUtc: true);

Future<CoreService> open(MemoryArea area) =>
    CoreService.start(fakePlatform(area, clock: _clock), const CoreData(publicSuffixList: smallSuffixList));

Future<Map<String, Object?>> object(CoreService core, String method, [List<Object?> args = const []]) async =>
    (await core.call(method, args))! as Map<String, Object?>;

Future<List<Map<String, Object?>>> list(CoreService core, String method, [List<Object?> args = const []]) async =>
    ((await core.call(method, args))! as List<Object?>).cast<Map<String, Object?>>();

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

Map<String, Object?> ref(String kind, String id) => {'kind': kind, 'id': id};

Future<String> addLogin(CoreService core, String name) async =>
    (await object(core, 'saveLogin', [
          null,
          {
            'name': name,
            'username': 'sam',
            'password': 'Hunter2-hunter2',
            'websites': ['orbit-cloud.com'],
          },
        ]))['id']!
        as String;

Future<String> addNote(CoreService core, String title, {List<Map<String, Object?>> links = const []}) async =>
    (await object(core, 'saveNote', [
          null,
          {'title': title, 'text': 'secret words', 'links': links},
        ]))['id']!
        as String;

Map<String, Object?> passkeyOptions() => {
  'rp': {'id': 'orbit.test', 'name': 'Orbit'},
  'user': {'id': 'dXNlci0x', 'name': 'sam@orbit.test', 'displayName': 'Sam'},
  'challenge': 'a2VtbG9jay1maXh0dXJlLWNoYWxsZW5nZQ',
  'pubKeyCredParams': [
    {'type': 'public-key', 'alg': -7},
  ],
};

/// The ids of [items], in their order.
List<String> ids(Iterable<VaultEntry<Object?>> items) => [for (final item in items) item.id];

/// Adds items another device (or the web vault) saved to what the vault holds, as a sync does.
Future<void> seed(
  CoreService core, {
  List<Login> logins = const [],
  List<SecureNote> notes = const [],
  List<Passkey> passkeys = const [],
  List<VaultFile> files = const [],
  List<OtpAccount> accounts = const [],
}) {
  final held = core.vault.lists;
  return core.vault.applySynced(
    Lists(
      accounts: [...held.accounts, ...accounts],
      backupServices: held.backupServices,
      keys: held.keys,
      notes: [...held.notes, ...notes],
      passkeys: [...held.passkeys, ...passkeys],
      keyAccounts: held.keyAccounts,
      contacts: held.contacts,
      logins: [...held.logins, ...logins],
      cards: held.cards,
      identities: held.identities,
      files: [...held.files, ...files],
      settings: held.settings,
    ),
  );
}

Login login(String id, {int? trashedAt, String? spaceId}) => Login(
  id: id,
  name: 'Login $id',
  username: 'sam',
  password: 'pw-$id',
  websites: const ['orbit-cloud.com'],
  spaceId: spaceId,
  addedAt: 1,
  trashedAt: trashedAt,
);

void main() {
  late MemoryArea area;
  late CoreService core;

  setUp(() async {
    _time = 1700000000000;
    area = MemoryArea();
    core = await open(area);
    await core.call('createVault', [password]);
  });

  group('Delete moves an item to the Trash', () {
    test('a login leaves the list and the match, stays in the vault stamped trashed now, and is a change sync carries', () async {
      final id = await addLogin(core, 'Orbit');
      final revision = core.vault.revision;

      await core.call('deleteLogin', [id]);

      expect(await list(core, 'logins'), isEmpty);
      expect((await object(core, 'match', ['https://app.orbit-cloud.com/sign-in']))['logins'], isEmpty);
      expect(core.vault.lists.logins.single.trashedAt, _time);
      // A change is dated after the copy it was made on
      expect(core.vault.lists.logins.single.updatedAt, _time + 1);
      expect(core.vault.revision, revision + 1);
      expect(await list(core, 'trash'), [
        {'kind': 'login', 'id': id, 'name': 'Orbit', 'trashedAt': _time, 'purgeAt': _time + 30 * day, 'daysLeft': 30, 'canChange': true},
      ]);
    });

    test('it is still there at the next opening, and no secret is in the Trash page', () async {
      final id = await addLogin(core, 'Orbit');
      await core.call('deleteLogin', [id]);

      await core.call('lock');
      await core.call('unlock', [password]);

      expect(await list(core, 'logins'), isEmpty);
      final trash = await list(core, 'trash');
      expect(trash.single['id'], id);
      expect(trash.toString(), isNot(contains('Hunter2')));
    });

    test('a note, a card, an identity, a key, a passkey and a File item each go to the Trash', () async {
      final note = await addNote(core, 'Wi-Fi');
      final card =
          (await object(core, 'saveCard', [
                null,
                {'name': 'Visa', 'number': '4111111111111111'},
              ]))['id']!
              as String;
      final identity =
          (await object(core, 'saveIdentity', [
                null,
                {'name': 'Me', 'email': 'me@orbit-cloud.com'},
              ]))['id']!
              as String;
      final key =
          (await object(core, 'generateKey', [
                {'kind': 'ssh', 'algorithm': 'ed25519', 'name': 'laptop'},
              ]))['id']!
              as String;
      final passkey = (await object(core, 'createPasskey', [passkeyOptions(), 'https://app.orbit.test']))['passkeyId']! as String;
      await seed(
        core,
        files: [
          VaultFile(
            id: 'f1',
            name: 'Lease',
            file: const NoteAttachment(id: 'a1', name: 'lease.pdf', size: 10, key: 'a2V5', addedAt: 1),
            addedAt: 1,
          ),
        ],
      );

      await core.call('deleteNote', [note]);
      await core.call('deleteCard', [card]);
      await core.call('deleteIdentity', [identity]);
      await core.call('deleteKey', [key]);
      await core.call('deletePasskey', [passkey]);
      await core.call('deleteFile', ['f1']);

      for (final method in ['notes', 'cards', 'identities', 'keys', 'passkeys', 'files']) {
        expect(await list(core, method), isEmpty, reason: method);
      }
      expect(await list(core, 'findPasskeys', ['orbit.test', <String>[]]), isEmpty);
      expect([
        for (final item in await list(core, 'trash')) item['kind'],
      ], unorderedEquals(['note', 'card', 'identity', 'key', 'passkey', 'file']));
      // Everything is still held, with its trashedAt
      expect(core.vault.lists.notes.single.trashedAt, _time);
      expect(core.vault.lists.keys.single.trashedAt, _time);
      expect(core.vault.lists.files.single.trashedAt, _time);
    });

    test('an item already in the Trash is not found to delete, reveal or edit', () async {
      final id = await addLogin(core, 'Orbit');
      await core.call('deleteLogin', [id]);

      await expectLater(core.call('deleteLogin', [id]), failure(CoreFailure.notFound));
      await expectLater(core.call('revealLogin', [id]), failure(CoreFailure.notFound));
      await expectLater(
        core.call('saveLogin', [
          id,
          {'name': 'x', 'username': 'sam', 'password': 'p', 'websites': <String>[]},
        ]),
        failure(CoreFailure.notFound),
      );
    });

    test('the links stay, and the other end shows them again once it is restored', () async {
      final login = await addLogin(core, 'Orbit');
      final note = await addNote(core, 'Recovery', links: [ref('login', login)]);
      expect(await list(core, 'linkedItems', [ref('note', note)]), hasLength(1));

      await core.call('deleteLogin', [login]);

      expect(await list(core, 'linkedItems', [ref('note', note)]), isEmpty);
      expect(core.vault.lists.notes.single.links, isNotEmpty);

      await core.call('restoreFromTrash', [
        [login],
      ]);
      expect(await list(core, 'linkedItems', [ref('note', note)]), hasLength(1));
    });

    test('a passkey in the Trash answers no site', () async {
      final made = await object(core, 'createPasskey', [passkeyOptions(), 'https://app.orbit.test']);
      expect(await list(core, 'findPasskeys', ['orbit.test', <String>[]]), hasLength(1));

      await core.call('deletePasskey', [made['passkeyId']]);

      expect(await list(core, 'findPasskeys', ['orbit.test', <String>[]]), isEmpty);
      await expectLater(
        core.call('signPasskey', [made['passkeyId'], 'a2VtbG9jay1maXh0dXJlLWNoYWxsZW5nZQ', 'https://app.orbit.test']),
        failure(CoreFailure.notFound),
      );
    });
  });

  group('what the web vault trashed', () {
    test('is in the Trash, with its ISO time, and in no list', () async {
      final at = DateTime.utc(2023, 11, 10).millisecondsSinceEpoch;
      await seed(
        core,
        logins: [
          Login.fromJson({
            'id': 'w1',
            'name': 'From the web',
            'username': 'sam',
            'password': 'pw',
            'websites': ['orbit-cloud.com'],
            'addedAt': 1,
            'trashedAt': '2023-11-10T00:00:00.000Z',
          }),
          login('w2'),
        ],
      );

      expect([for (final item in await list(core, 'logins')) item['id']], ['w2']);
      final trash = await list(core, 'trash');
      expect((trash.single['id'], trash.single['trashedAt'], trash.single['purgeAt']), ('w1', at, at + 30 * day));
      expect(trash.single['daysLeft'], 26);
    });

    test('is restored without the field, so the web vault reads it as live', () async {
      await seed(
        core,
        logins: [
          Login.fromJson({'id': 'w1', 'name': 'From the web', 'addedAt': 1, 'trashedAt': '2023-11-10T00:00:00.000Z'}),
        ],
      );

      expect(
        await object(core, 'restoreFromTrash', [
          ['w1'],
        ]),
        {'count': 1},
      );

      final restored = core.vault.lists.logins.single;
      expect(restored.isTrashed, isFalse);
      expect(restored.toJson().containsKey('trashedAt'), isFalse);
      expect(restored.updatedAt, _time);
    });
  });

  group('restoring', () {
    test('puts an item back in its list, and a live item is left alone', () async {
      final trashed = await addLogin(core, 'Orbit');
      final live = await addLogin(core, 'Other');
      await core.call('deleteLogin', [trashed]);
      _time += 1000;

      final result = await object(core, 'restoreFromTrash', [
        [trashed, live, 'nothing'],
      ]);

      expect(result, {'count': 1});
      expect({for (final item in await list(core, 'logins')) item['id']}, {trashed, live});
      expect(await list(core, 'trash'), isEmpty);
      expect(core.vault.lists.logins.firstWhere((item) => item.id == trashed).updatedAt, _time);
    });
  });

  group('deleting for good', () {
    test('removes an item in the Trash with the links to it, and never a live one', () async {
      final login = await addLogin(core, 'Orbit');
      final other = await addLogin(core, 'Other');
      final note = await addNote(core, 'Recovery', links: [ref('login', login)]);
      await core.call('deleteLogin', [login]);

      final result = await object(core, 'deleteFromTrash', [
        [login, other],
      ]);

      expect(result, {'count': 1});
      expect(ids(core.vault.lists.logins), [other]);
      expect(core.vault.lists.notes.single.id, note);
      expect(core.vault.lists.notes.single.links, isEmpty);
      expect(await list(core, 'trash'), isEmpty);
    });

    test('Empty Trash removes everything in it and nothing else', () async {
      final a = await addLogin(core, 'A');
      final b = await addLogin(core, 'B');
      final note = await addNote(core, 'Wi-Fi');
      await core.call('deleteLogin', [a]);
      await core.call('deleteNote', [note]);

      expect(await object(core, 'emptyTrash'), {'count': 2});

      expect(ids(core.vault.lists.logins), [b]);
      expect(core.vault.lists.notes, isEmpty);
      expect(await object(core, 'emptyTrash'), {'count': 0});
    });
  });

  group('the dates a sync gives the deletions (TH-C1b)', () {
    test('delete forever and Empty Trash note when each item was trashed, and a restore or a live item notes nothing', () async {
      final a = await addLogin(core, 'A');
      final b = await addLogin(core, 'B');
      final live = await addLogin(core, 'Live');
      await core.call('deleteLogin', [a]);
      _time += day;
      await core.call('deleteLogin', [b]);
      final trashedA = core.vault.lists.logins.firstWhere((item) => item.id == a).changedAt;
      final trashedB = core.vault.lists.logins.firstWhere((item) => item.id == b).changedAt;
      expect(trashedB, greaterThan(trashedA));

      await core.call('deleteFromTrash', [
        [a, live],
      ]);
      expect(core.vault.pendingDeletions.dates, {a: trashedA});

      await core.call('emptyTrash');
      expect(core.vault.pendingDeletions.dates, {a: trashedA, b: trashedB});

      core.vault.pendingDeletions.settle([a]);
      expect(core.vault.pendingDeletions.dates, {b: trashedB});
    });

    test('the purge notes what it deleted, at its trash time', () async {
      await seed(
        core,
        logins: [
          login('old', trashedAt: _time - 31 * day),
          login('kept', trashedAt: _time - day),
        ],
      );
      final old = core.vault.lists.logins.firstWhere((item) => item.id == 'old').changedAt;

      expect(await core.vault.purgeExpired(), 1);

      expect(core.vault.pendingDeletions.dates, {'old': old});
    });

    test('an id noted twice keeps the earlier time, and locking forgets them', () async {
      core.vault.pendingDeletions
        ..record({'x': 50})
        ..record({'x': 70, 'y': 9});
      expect(core.vault.pendingDeletions.dates, {'x': 50, 'y': 9});

      await core.call('lock');

      expect(core.vault.pendingDeletions.dates, isEmpty);
    });
  });

  group('the page', () {
    test('flags an item that holds a version a sync kept aside, and no other (TH-M2)', () async {
      final kept = withVersions(login('kept', trashedAt: _time - day), [
        ItemVersion(at: _time - 3 * day, data: const {'name': 'Other copy'}, conflict: true),
      ]);
      await seed(
        core,
        logins: [
          kept,
          login('plain', trashedAt: _time - day),
        ],
      );

      final view = {for (final item in await list(core, 'trash')) item['id']: item['conflict']};

      expect(view, {'kept': true, 'plain': null});
    });
  });

  group('a kind the web vault can trash that this Trash page does not list (TH-M1)', () {
    BackupService backup(String id, {int? trashedAt}) =>
        BackupService.fromJson({'id': id, 'serviceName': 'Orbit', 'codes': const <Object?>[], 'addedAt': 1, 'trashedAt': ?trashedAt});

    Future<void> seedBackups(List<BackupService> services) {
      final held = core.vault.lists;
      return core.vault.applySynced(
        Lists(
          accounts: held.accounts,
          backupServices: [...held.backupServices, ...services],
          keys: held.keys,
          notes: held.notes,
          passkeys: held.passkeys,
          keyAccounts: held.keyAccounts,
          contacts: held.contacts,
          logins: held.logins,
          cards: held.cards,
          identities: held.identities,
          files: held.files,
          settings: held.settings,
        ),
      );
    }

    test('a backup-codes item trashed elsewhere is not shown, and goes after its 30 days', () async {
      await seedBackups([backup('live'), backup('trashed', trashedAt: _time - day), backup('old', trashedAt: _time - 31 * day)]);

      expect((await list(core, 'backupCodes')).map((view) => view['serviceId']), ['live']);

      await core.vault.purgeIfDue();

      expect(core.vault.lists.backupServices.map((service) => service.id), ['live', 'trashed']);
    });
  });

  group('the purge', () {
    test('runs as the vault opens: 30 days go, 29 stay', () async {
      await seed(
        core,
        logins: [
          login('old', trashedAt: _time - 29 * day),
          login('newer', trashedAt: _time - 20 * day),
          login('live'),
        ],
      );
      _time += 2 * day;

      await core.call('lock');
      await core.call('unlock', [password]);

      expect(ids(core.vault.lists.logins), ['newer', 'live']);
    });

    test('is not run by a sync that applied its lists, only after a merge, and is a change made here', () async {
      await seed(core, logins: [login('live')]);
      final revision = core.vault.revision;

      await seed(
        core,
        logins: [
          login('gone', trashedAt: _time - 31 * day),
          login('kept', trashedAt: _time - 1 * day),
        ],
      );
      // What a sync applies is taken as it is: a device may have restored what is due, and the merge has just brought that (TH-C1)
      expect(ids(core.vault.lists.logins), ['live', 'gone', 'kept']);

      await core.vault.purgeIfDue();

      expect(ids(core.vault.lists.logins), ['live', 'kept']);
      expect(core.vault.revision, greaterThan(revision));
    });

    test('writes nothing when nothing is due', () async {
      await seed(core, logins: [login('kept', trashedAt: _time - 1 * day)]);
      final revision = core.vault.revision;

      expect(await core.vault.purgeExpired(), 0);

      expect(core.vault.revision, revision);
    });
  });

  group('a shared space this account may not change', () {
    setUp(() async {
      await seed(
        core,
        logins: [
          login('shared', trashedAt: _time - 5 * day, spaceId: 's1'),
          login('own', trashedAt: _time - 5 * day),
        ],
      );
    });

    test('keeps its items in the Trash: they are listed as unchangeable and neither purged nor emptied', () async {
      core.vault.editGuard = (space, id) {
        if (space == 's1') throw const CoreFailure(CoreFailure.invalid, 'read only');
      };
      core.vault.spaceNote = (space, id, {login = false}) => space == null ? null : {'id': space, 'canEdit': false};

      expect({for (final item in await list(core, 'trash')) item['id']: item['canChange']}, {'shared': false, 'own': true});
      expect(await object(core, 'emptyTrash'), {'count': 1});
      // Only what was deleted is noted: the shared item stayed in the Trash
      expect(core.vault.pendingDeletions.dates.keys, ['own']);
      _time += 40 * day;
      expect(await core.vault.purgeExpired(), 0);
      await expectLater(
        core.call('restoreFromTrash', [
          ['shared'],
        ]),
        failure(CoreFailure.invalid),
      );
      await expectLater(
        core.call('deleteFromTrash', [
          ['shared'],
        ]),
        failure(CoreFailure.invalid),
      );

      expect(ids(core.vault.lists.logins), ['shared']);
    });
  });
}
