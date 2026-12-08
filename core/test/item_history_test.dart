// The history of an item through the core's calls (kemlock-core docs/item-history.md): a save records what it replaced, the list carries
// no secret, one secret is revealed at a time, and a restore makes a version the item again.
import 'dart:convert';

import 'package:kemlock_core/models/item_history.dart';
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';

Future<Map<String, Object?>> object(CoreService core, String method, [List<Object?> args = const []]) async =>
    (await core.call(method, args))! as Map<String, Object?>;

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

Map<String, Object?> ref(String kind, String id) => {'kind': kind, 'id': id};

List<Map<String, Object?>> versionsOfView(Map<String, Object?> view) => (view['versions']! as List<Object?>).cast<Map<String, Object?>>();

void main() {
  late CoreService core;
  late String id;

  setUp(() async {
    core = await startCore(MemoryArea());
    await core.call('createVault', [password]);
    final saved = await object(core, 'saveLogin', [
      null,
      {'name': 'Orbit', 'username': 'sam', 'password': 'old-secret'},
    ]);
    id = saved['id']! as String;
  });

  Future<void> change(Map<String, Object?> input) async {
    await core.call('saveLogin', [
      id,
      {'name': 'Orbit', 'username': 'sam', 'password': 'old-secret', ...input},
    ]);
  }

  test('an item never changed has no versions', () async {
    final view = await object(core, 'itemHistory', [ref('login', id)]);

    expect(versionsOfView(view), isEmpty);
    expect(view['passwordsHidden'], isFalse);
  });

  test('a save records what it replaced, and the list says what differs without a secret', () async {
    await change({'name': 'Orbit 2', 'password': 'new-secret'});

    final view = await object(core, 'itemHistory', [ref('login', id)]);
    final version = versionsOfView(view).single;
    expect(version['index'], 0);
    expect(version['conflict'], isFalse);
    final changes = {for (final c in (version['changes']! as List<Object?>).cast<Map<String, Object?>>()) c['key']! as String: c};
    expect((changes['name']!['before'], changes['name']!['after']), ('Orbit', 'Orbit 2'));
    expect(changes['password']!['secret'], isTrue);
    expect(changes['password']!.containsKey('before'), isFalse);
    expect(jsonEncode(view), allOf(isNot(contains('old-secret')), isNot(contains('new-secret'))));
  });

  test('a secret of a version is revealed one call at a time, and only a secret', () async {
    await change({'password': 'new-secret'});

    expect(await core.call('revealHistoryValue', [ref('login', id), 0, 'password']), 'old-secret');
    await expectLater(core.call('revealHistoryValue', [ref('login', id), 0, 'name']), failure(CoreFailure.notFound));
    await expectLater(core.call('revealHistoryValue', [ref('login', id), 5, 'password']), failure(CoreFailure.notFound));
  });

  test('restores a version: it is the item again, and what it replaced is kept', () async {
    await change({'name': 'Orbit 2', 'password': 'new-secret'});
    final at = versionsOfView(await object(core, 'itemHistory', [ref('login', id)])).single['at']! as int;

    await core.call('restoreHistory', [ref('login', id), 0, at]);

    final login = core.vault.lists.logins.single;
    expect((login.name, login.password), ('Orbit', 'old-secret'));
    expect(login.previousPasswords!.map((p) => p.password), contains('new-secret'));
    expect(versionsOf(login).first.data['name'], 'Orbit 2');
  });

  test('refuses a restore of a version that moved, or is not there', () async {
    await change({'name': 'Orbit 2'});

    await expectLater(core.call('restoreHistory', [ref('login', id), 0, 1]), failure(CoreFailure.stale));
    await expectLater(core.call('restoreHistory', [ref('login', id), 3, 1]), failure(CoreFailure.stale));
    expect(core.vault.lists.logins.single.name, 'Orbit 2');
  });

  test('keeps at most five versions', () async {
    for (var i = 1; i <= 7; i++) {
      await change({'name': 'Orbit $i'});
    }

    expect(versionsOf(core.vault.lists.logins.single), hasLength(historyKept));
  });

  test('keeps history for notes too, and refuses an item that is not there', () async {
    final note = await object(core, 'saveNote', [
      null,
      {'title': 'Plan', 'text': 'one'},
    ]);
    final noteId = note['id']! as String;
    await core.call('saveNote', [
      noteId,
      {'title': 'Plan', 'text': 'two'},
    ]);

    final view = await object(core, 'itemHistory', [ref('note', noteId)]);

    final changes = (versionsOfView(view).single['changes']! as List<Object?>).cast<Map<String, Object?>>();
    expect(changes.single['key'], 'text');
    await expectLater(core.call('itemHistory', [ref('login', 'missing')]), failure(CoreFailure.notFound));
  });

  test('an item in the Trash shows no history and takes no restore, until it is restored (TH-L4)', () async {
    await change({'name': 'Orbit 2'});
    final at = versionsOfView(await object(core, 'itemHistory', [ref('login', id)])).single['at']! as int;

    await core.call('deleteLogin', [id]);

    await expectLater(core.call('itemHistory', [ref('login', id)]), failure(CoreFailure.notFound));
    await expectLater(core.call('restoreHistory', [ref('login', id), 0, at]), failure(CoreFailure.notFound));
    expect(core.vault.lists.logins.single.name, 'Orbit 2');

    await core.call('restoreFromTrash', [
      [id],
    ]);

    expect(versionsOfView(await object(core, 'itemHistory', [ref('login', id)])), hasLength(1));
  });

  test('a locked vault answers nothing', () async {
    await core.call('lock');

    await expectLater(core.call('itemHistory', [ref('login', id)]), failure(CoreFailure.locked));
  });
}
