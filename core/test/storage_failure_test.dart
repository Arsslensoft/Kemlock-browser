import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:kemlock_core/features/sync/kemlock/km_api.dart' show KmError;
import 'package:kemlock_core/features/sync/kemlock/km_cache.dart';
import 'package:kemlock_core/features/sync/kemlock/km_host.dart' show kmCacheStore;
import 'package:kemlock_core/features/sync/kemlock/km_session.dart' show keyKemlockCache;
import 'package:kemlock_core/models/trash.dart';
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:kemlock_extension_core/src/sync_service.dart' show RenewsOnlyWhenStored, SealedValues;
import 'package:test/test.dart';

import 'support.dart';

/// Refuses writes of the keys in [full], as an area over its quota refuses a large value and takes a small one.
class FullArea extends MemoryArea {
  final full = <String>{};

  @override
  Future<void> write(String key, String value) async {
    if (full.contains(key)) throw StateError('QUOTA_BYTES quota exceeded');
    await super.write(key, value);
  }
}

/// Once [full], takes a count or a time and nothing as large as a sealed value, as a full disk does.
class FullDisk extends MemoryArea {
  var full = false;

  @override
  Future<void> write(String key, String value) async {
    if (full && value.length > 200) throw StateError('QUOTA_BYTES quota exceeded');
    await super.write(key, value);
  }
}

const password = 'correct horse battery staple';
const login = {
  'name': 'Orbit',
  'username': 'sam',
  'password': 'p4ss',
  'websites': ['orbit-cloud.com'],
};

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

Future<Map<String, Object?>> object(CoreService core, String method, [List<Object?> args = const []]) async =>
    (await core.call(method, args))! as Map<String, Object?>;

Future<List<Object?>> logins(CoreService core) async => (await core.call('logins'))! as List<Object?>;

void main() {
  test('a session is not renewed while the browser can’t store the new token', () async {
    final area = FullDisk();
    final core = await startCore(area);
    await core.call('createVault', [password]);
    final sent = <String>[];
    final client = RenewsOnlyWhenStored(
      MockClient((request) async {
        sent.add(request.body);
        return http.Response('{}', 200);
      }),
      core.sync.storesWrites,
    );
    final url = Uri.parse('https://kem.example.co/kem/v1/auth/token');
    const renewal = '{"grantType":"refresh_token","refreshToken":"t"}';
    area.full = true;

    // The server would spend the stored token for one this browser would lose with the worker
    await expectLater(client.post(url, body: renewal), throwsA(isA<KmError>()));
    expect(sent, isEmpty);

    area.full = false;
    await client.post(url, body: renewal);
    expect(sent, [renewal]);
    // Nothing of the probe is left
    expect(area.values.keys.where((key) => key.endsWith('storage_probe')), isEmpty);
  });

  test('the note of what a run sent stays when the storage refuses the cache', () async {
    final area = FullArea();
    final core = await startCore(area);
    await core.call('createVault', [password]);
    final values = SealedValues(core.vault.vault, core.vault.session!);
    await kmCacheStore(values).write(KmCache());
    await core.vault.vault.flush();
    area.full.add(area.values.keys.singleWhere((key) => key.endsWith(keyKemlockCache)));

    final run = kmCacheStore(values);
    await run.writeSent({
      'a': [(revision: 1, hash: 'h1')],
    });
    await run.write(KmCache());

    expect((await kmCacheStore(values).read()).sent.keys, ['a']);
  });

  test('nothing written after a refused write reaches storage before it', () async {
    final area = FullArea()..full.add('items');
    final storage = OrderedPreferences(AreaPreferences(area));
    await expectLater(storage.set('items', 'one'), throwsStateError);
    await expectLater(storage.set('known', 'one'), throwsStateError);
    await expectLater(storage.set('items', 'one, two'), throwsStateError);
    expect(area.values, isEmpty);
    expect(storage.failed, isTrue);

    area.full.clear();
    await storage.retry();
    expect(area.values, {'items': 'one, two', 'known': 'one'});
    expect(storage.failed, isFalse);
  });

  test('a key that stands alone is written past a refused write, and no other is', () async {
    final area = FullArea()..full.add('items');
    final storage = OrderedPreferences(AreaPreferences(area), independent: const ['count']);
    await expectLater(storage.set('items', 'one'), throwsStateError);
    await storage.set('count', '1');
    await storage.set('count::other', '2');
    await expectLater(storage.set('known', 'one'), throwsStateError);
    expect(area.values, {'count': '1', 'count::other': '2'});
  });

  test('a removal goes through, and drops what was held for its key', () async {
    final area = FullArea()..full.add('items');
    final storage = OrderedPreferences(AreaPreferences(area));
    area.values['other'] = 'x';
    await expectLater(storage.set('items', 'one'), throwsStateError);
    // The removal is made, so it is not told as a failure while another key is still held
    await storage.remove('other');
    expect(area.values, isEmpty);
    expect(storage.failed, isTrue);
    await storage.remove('items');
    expect(storage.failed, isFalse);
  });

  group('with a full disk', () {
    late FullDisk area;
    late CoreService core;

    setUp(() async {
      area = FullDisk();
      core = await startCore(area);
      await core.call('createVault', [password]);
      area.full = true;
    });

    test('a save says it was not stored, and the item is in the vault once', () async {
      await expectLater(core.call('saveLogin', [null, login]), failure(CoreFailure.notStored));
      expect(await logins(core), hasLength(1));
      expect(await object(core, 'state'), containsPair('storageFailed', true));

      // Room again: what was held is stored, and a new start finds it
      area.full = false;
      expect(await object(core, 'state'), isNot(contains('storageFailed')));
      final again = await startCore(MemoryArea(area.values));
      await again.call('unlock', [password]);
      expect(await logins(again), hasLength(1));
    });

    test('the vault still locks, counts a wrong password and opens with the right one', () async {
      await expectLater(core.call('saveLogin', [null, login]), failure(CoreFailure.notStored));
      await core.call('lock');
      expect(await object(core, 'unlock', ['not the password']), {'ok': false, 'wrongPasswords': 1});
      expect(area.values['backmycodes_unlock_failures'], contains('"count":1'));
      expect(await object(core, 'unlock', [password]), {'ok': true, 'wrongPasswords': 1});
      expect(await logins(core), hasLength(1));
    });

    test('a file kept here keeps its bytes, as the item that names it is in the vault', () async {
      final staged = await object(core, 'stageItemFile', [
        base64Encode([1, 2, 3]),
        null,
      ]);
      await expectLater(
        core.call('saveFile', [
          null,
          {
            'name': 'Kit',
            'staged': {'handle': staged['handle'], 'name': 'kit.txt'},
          },
        ]),
        failure(CoreFailure.notStored),
      );
      final file = core.vault.lists.files.single.file;
      expect(await core.sync.fileBlobs.exists(core.vault.registry.active, file.id), isTrue);
    });

    test('a merge whose record can’t be stored is told as not made', () async {
      area.full = false;
      await core.call('saveLogin', [null, login]);
      await core.call('saveLogin', [null, login]);
      final groups = (await object(core, 'duplicates'))['groups']! as List<Object?>;
      final key = (groups.single! as Map<String, Object?>)['key']! as String;
      final kept = core.vault.lists.logins.first.id;
      area.full = true;
      await expectLater(core.call('duplicateMerge', [key, kept, <String, Object?>{}]), failure('mergeNotStored'));
      expect(core.vault.lists.logins.where((held) => !held.isTrashed), hasLength(2));
    });

    test('a merge made and not yet stored keeps the record Undo needs', () async {
      area.full = false;
      await core.call('saveLogin', [null, login]);
      await core.call('saveLogin', [null, login]);
      final groups = (await object(core, 'duplicates'))['groups']! as List<Object?>;
      final key = (groups.single! as Map<String, Object?>)['key']! as String;
      final kept = core.vault.lists.logins.first.id;
      // The disk fills once the record is stored, as the items are written
      core.vault.beforeWrite = (_) async => area.full = true;
      await expectLater(core.call('duplicateMerge', [key, kept, <String, Object?>{}]), failure(CoreFailure.notStored));
      expect(core.vault.lists.logins.where((held) => !held.isTrashed), hasLength(1));
      expect((await object(core, 'duplicates'))['records'], hasLength(1));
    });

    test('the vault can still be removed', () async {
      await expectLater(core.call('saveLogin', [null, login]), failure(CoreFailure.notStored));
      final held = [
        for (final key in area.values.keys)
          if (key.startsWith('backmycodes_vault_')) key,
      ];
      expect(held, contains('backmycodes_vault_config'));
      await core.call('removeVault');
      expect(await object(core, 'state'), containsPair('exists', false));
      // Nothing the vault had is left
      for (final key in held) {
        expect(area.values, isNot(contains(key)));
      }
    });
  });

  test('nothing is answered from the moment a lock is asked for', () async {
    final core = await startCore(MemoryArea());
    await core.call('createVault', [password]);
    final locking = core.call('lock');
    await expectLater(core.call('logins'), failure(CoreFailure.locked));
    expect(await object(core, 'state'), containsPair('unlocked', false));
    // An unlock asked for meanwhile waits for the lock rather than being undone by it
    final unlocked = core.call('unlock', [password]);
    await locking;
    expect(await unlocked, containsPair('ok', true));
    expect(await logins(core), isEmpty);
  });

  test('a vault the browser could not store is not left half made', () async {
    final area = FullArea()..full.add('backmycodes_vault_config');
    final core = await startCore(area);
    await expectLater(core.call('createVault', [password]), failure(CoreFailure.notStored));
    expect(await object(core, 'state'), allOf(containsPair('exists', false), containsPair('unlocked', false)));

    area.full.clear();
    await core.call('createVault', [password]);
    final again = await startCore(MemoryArea(area.values));
    expect(await object(again, 'unlock', [password]), containsPair('ok', true));
  });
}
