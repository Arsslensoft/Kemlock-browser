// The core as the TypeScript side calls it, over a fake browser: the vault in storage, its items, matching, and the session
// a restarted background opens again.
import 'dart:convert';
import 'dart:io';

import 'package:kemlock_core/features/sync/sync_merge.dart' show Lists;
import 'package:kemlock_core/models/item_link.dart';
import 'package:kemlock_core/models/login.dart';
import 'package:kemlock_core/models/secure_note.dart';
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:kemlock_extension_core/src/vault_service.dart' show comparableSecret, keyExtensionReportIgnores;
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';
const link = 'otpauth://totp/Orbit:sam@orbit.test?secret=JBSWY3DPEHPK3PXP&issuer=Orbit';

Future<Map<String, Object?>> object(CoreService core, String method, [List<Object?> args = const []]) async =>
    (await core.call(method, args))! as Map<String, Object?>;

Future<List<Map<String, Object?>>> list(CoreService core, String method, [List<Object?> args = const []]) async =>
    ((await core.call(method, args))! as List<Object?>).cast<Map<String, Object?>>();

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

void main() {
  test('the methods are the ones of the TypeScript CoreApi', () {
    final source = File('../src/background/core/bridge.ts').readAsStringSync();
    final block = RegExp(r'export const methods = \[([^\]]*)\]').firstMatch(source)!.group(1)!;
    final names = RegExp(r"'(\w+)'").allMatches(block).map((m) => m.group(1)!).toSet();
    expect(CoreService.methods, names);
  });

  test('two entries joined under one id keep the pick of the one that had it, in its place', () async {
    final core = await startCore(MemoryArea());
    await core.call('createVault', [password]);
    const old = '11111111-1111-4111-8111-111111111111';
    const other = '22222222-2222-4222-8222-222222222222';
    const next = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
    for (final id in [old, other, next]) {
      await core.call('rememberPick', ['mail.example', id]);
    }
    final before = (await core.call('picks', ['mail.example']))! as List<String>;

    await core.vault.renameKept({old: next});

    expect(await core.call('picks', ['mail.example']), [
      for (final id in before)
        if (id != old) id,
    ]);
  });

  test('a worker stopped before what an id keeps followed it finishes at the next unlock', () async {
    final area = MemoryArea();
    final core = await startCore(area);
    await core.call('createVault', [password]);
    final saved =
        (await core.call('saveLogin', [
              null,
              {'name': 'Mail', 'username': 'sam', 'password': 'pw-1'},
            ]))!
            as Map<String, Object?>;
    final old = saved['id']! as String;
    const next = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
    await core.call('rememberPick', ['mail.example', old]);
    // The lists are stored, and the worker stops
    core.sync.spaces.renamed = (_) async => throw StateError('stopped');
    await expectLater(core.sync.spaces.renameVault({old: next}), throwsStateError);

    final again = await startCore(area);
    await again.call('unlock', [password]);

    expect(await again.call('picks', ['mail.example']), [next]);
    expect(await again.call('takeRenamedIds'), {old: next});
    expect(await again.vault.pendingRenames(), isEmpty);
  });

  test('a worker stopped with the lists half stored leaves no link naming an id nothing holds', () async {
    const old = '11111111-1111-4111-8111-111111111111';
    const next = '22222222-2222-4222-8222-222222222222';
    const other = '33333333-3333-4333-8333-333333333333';
    const theirs = '44444444-4444-4444-8444-444444444444';
    const space = '55555555-5555-4555-8555-555555555555';
    // The renamed entry stored and what links to it not yet, and the other way round
    for (final (stored, linked) in [(next, old), (old, next)]) {
      final area = MemoryArea();
      final core = await startCore(area);
      await core.call('createVault', [password]);
      await core.vault.applySynced(
        Lists(
          logins: [
            Login(id: stored, name: 'Bank', username: 'sam', password: 'pw', addedAt: 1),
            Login(id: other, name: 'Mail', username: 'sam', password: 'pw', addedAt: 1).withLinks([ItemLink(linked)]),
            // A space's, which nothing says this account may edit before a run has checked the space
            Login(id: theirs, name: 'Shared', username: 'sam', password: 'pw', spaceId: space, addedAt: 1).withLinks([ItemLink(linked)]),
          ],
        ),
      );
      await core.vault.expectRenames({old: next});

      final again = await startCore(area);
      await again.call('unlock', [password]);

      final mended = again.vault.lists.logins.firstWhere((login) => login.id == other);
      expect([for (final link in mended.links) link.key], [stored], reason: 'the entry is stored as $stored');
      final shared = again.vault.lists.logins.firstWhere((login) => login.id == theirs);
      expect([for (final link in shared.links) link.key], [linked], reason: 'an entry of an unchecked space is not rewritten');
      await again.call('takeRenamedIds');
      expect(await again.vault.pendingRenames(), isEmpty);
    }
  });

  test('a dismissed reused finding kept on this device names the new ids', () async {
    final area = MemoryArea();
    final core = await startCore(area);
    await core.call('createVault', [password]);
    Map<String, Object?> dismissed(String context) => {
      'held': {
        'reused': {'at': 1, 'context': context},
      },
    };
    await core.vault.vault.saveEncryptedValue(keyExtensionReportIgnores, dismissed('held,old'), core.vault.session!);
    await core.call('lock');
    await core.call('unlock', [password]);

    await core.vault.renameKept({'old': 'new'});

    expect(await core.vault.vault.loadEncryptedValue(keyExtensionReportIgnores, core.vault.session!), dismissed('held,new'));
  });

  test('a rename written down whose entry was never stored is forgotten at the next unlock', () async {
    final area = MemoryArea();
    final core = await startCore(area);
    await core.call('createVault', [password]);
    final saved =
        (await core.call('saveLogin', [
              null,
              {'name': 'Mail', 'username': 'sam', 'password': 'pw-1'},
            ]))!
            as Map<String, Object?>;
    final old = saved['id']! as String;
    await core.vault.expectRenames({old: '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'});

    final again = await startCore(area);
    await again.call('unlock', [password]);

    expect(await again.call('takeRenamedIds'), isEmpty);
    expect(await again.vault.pendingRenames(), isEmpty);
  });

  test('a rename the vault does not make leaves what is kept by that entry under its old id', () async {
    final core = await startCore(MemoryArea());
    await core.call('createVault', [password]);
    const made = '11111111-1111-4111-8111-111111111111';
    const unmade = '22222222-2222-4222-8222-222222222222';
    const free = '44444444-4444-4444-8444-444444444444';
    const taken = '55555555-5555-4555-8555-555555555555';
    await core.vault.applySynced(
      Lists(
        logins: [
          Login(id: made, name: 'Bank', username: 'sam', password: 'pw', addedAt: 1),
          Login(id: unmade, name: 'Mail', username: 'sam', password: 'pw', addedAt: 1),
        ],
        // Another kind of entry under one of the new ids: the two can't be one
        notes: [SecureNote(id: taken, title: 'In the way', text: '', addedAt: 1)],
      ),
    );
    for (final id in [made, unmade]) {
      await core.call('rememberPick', ['mail.example', id]);
    }

    await core.sync.spaces.renameVault({made: free, unmade: taken});

    expect([for (final login in core.vault.lists.logins) login.id], unorderedEquals([free, unmade]));
    expect(await core.call('picks', ['mail.example']), unorderedEquals([free, unmade]));
    expect(await core.call('takeRenamedIds'), {made: free});
    expect(await core.vault.pendingRenames(), isEmpty);
  });

  test('a move that meets a taken id renames the entry and what is kept by it, stored, and tells of it once', () async {
    final area = MemoryArea();
    final core = await startCore(area);
    await core.call('createVault', [password]);
    final saved =
        (await core.call('saveLogin', [
              null,
              {
                'name': 'Mail',
                'username': 'sam',
                'password': 'pw-1',
                'websites': ['mail.example'],
              },
            ]))!
            as Map<String, Object?>;
    final old = saved['id']! as String;
    const next = '7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
    await core.call('rememberPick', ['mail.example', old]);

    await core.sync.spaces.renameVault({old: next});

    expect(core.vault.lists.logins.single.id, next);
    expect(await core.call('takeRenamedIds'), {old: next});
    expect(await core.call('takeRenamedIds'), isEmpty);
    await core.call('lock');
    await core.call('unlock', [password]);
    expect(core.vault.lists.logins.single.id, next);
    expect(await core.call('picks', ['mail.example']), [next]);
  });

  test('a login saved on a one-label or IPv6 page is held in `uris` and offered on exactly that host', () async {
    final core = await startCore(MemoryArea());
    await core.call('createVault', [password]);
    for (final site in ['http://nas:5000', 'http://[fd00::1]']) {
      await core.call('saveLogin', [
        null,
        {
          'name': site,
          'username': 'sam',
          'password': 'pw-1',
          'websites': [site],
        },
      ]);
    }
    final logins = core.vault.lists.logins;
    expect([for (final login in logins) ...?login.websites], isEmpty);
    expect([for (final login in logins) ...?login.uris?.map((rule) => rule.uri)], ['http://nas:5000', '[fd00::1]']);
    Future<Object?> offered(String address) async => ((await core.call('match', [address]))! as Map<String, Object?>)['logins'];

    expect(await offered('http://nas:5000/admin'), [logins.first.id]);
    expect(await offered('http://[fd00::1]/'), [logins.last.id]);
    expect(await offered('http://nas2:5000/'), isEmpty);
    expect(await offered('http://[fd00::2]/'), isEmpty);
  });

  test('a login saved on a home host whose name is a suffix or a country code is kept, and offered there alone', () async {
    // The list as it ships, which has `media`, `cloud` and `box` among its suffixes
    final core = await startCore(MemoryArea(), publicSuffixList: File('data/public_suffix_list.dat').readAsStringSync());
    await core.call('createVault', [password]);
    const sites = ['http://media', 'http://cloud:8080', 'https://box', 'http://pi'];
    for (final site in sites) {
      await core.call('saveLogin', [
        null,
        {
          'name': site,
          'username': 'sam',
          'password': 'pw-1',
          'websites': [site],
          'fromAutofill': true,
        },
      ]);
    }
    final logins = core.vault.lists.logins;
    expect([for (final login in logins) ...?login.uris?.map((rule) => rule.uri)], sites);
    for (final (i, site) in sites.indexed) {
      final match = (await core.call('match', ['$site/sign-in']))! as Map<String, Object?>;
      expect(match['logins'], [logins[i].id], reason: site);
    }
    // Saved again from a form, which sends back what the view lists
    await core.call('saveLogin', [
      logins.first.id,
      {
        'name': 'Media',
        'username': 'sam',
        'password': 'pw-2',
        'websites': ['http://media'],
      },
    ]);
    expect(core.vault.lists.logins.first.uris?.map((rule) => rule.uri), ['http://media']);
  });

  group('the vault', () {
    late MemoryArea area;
    late CoreService core;

    setUp(() async {
      area = MemoryArea();
      core = await startCore(area);
    });

    test('is made, opened, locked and opened again with its password', () async {
      expect(await object(core, 'state'), {'exists': false, 'unlocked': false, 'wrongPasswords': 0, 'fileSync': 'readOnly'});
      await core.call('createVault', [password]);
      expect(await object(core, 'state'), containsPair('unlocked', true));
      expect(area.values.keys, contains('backmycodes_vault_config'));
      await core.call('lock');
      expect(await object(core, 'state'), {'exists': true, 'unlocked': false, 'wrongPasswords': 0, 'fileSync': 'readOnly'});
      expect(await object(core, 'unlock', [password]), {'ok': true, 'wrongPasswords': 0});
      expect(await object(core, 'state'), containsPair('unlocked', true));
    });

    test('keeps what the app\'s storage keys hold, so a new start finds it', () async {
      await core.call('createVault', [password]);
      await core.call('saveLogin', [
        null,
        {
          'name': 'Orbit',
          'username': 'sam',
          'password': 'p4ss',
          'websites': ['orbit-cloud.com'],
        },
      ]);
      final again = await startCore(MemoryArea(area.values));
      await again.call('unlock', [password]);
      expect((await list(again, 'logins')).single['name'], 'Orbit');
    });

    test('a vault cannot be made twice, nor used while shut', () async {
      await core.call('createVault', [password]);
      await expectLater(core.call('createVault', [password]), failure(CoreFailure.exists));
      await core.call('lock');
      await expectLater(core.call('logins'), failure(CoreFailure.locked));
      await expectLater(startCore(MemoryArea()).then((c) => c.call('codes')), failure(CoreFailure.noVault));
    });

    test('counts wrong passwords, writing each down, and clears them when it opens', () async {
      await core.call('createVault', [password]);
      await core.call('lock');
      expect(await object(core, 'unlock', ['wrong']), {'ok': false, 'wrongPasswords': 1});
      expect(await object(core, 'unlock', ['wrong again']), {'ok': false, 'wrongPasswords': 2});
      final state = await object(core, 'state');
      expect(state['wrongPasswords'], 2);
      expect(state['lastWrongAt'], 1700000000000);
      expect(jsonDecode(area.values['backmycodes_unlock_failures']!), containsPair('count', 2));
      expect(await object(core, 'unlock', [password]), {'ok': true, 'wrongPasswords': 2});
      expect((await object(core, 'state'))['wrongPasswords'], 0);
    });

    test('opens again from its sealed session, and only from this browser session\'s', () async {
      await core.call('createVault', [password]);
      await core.call('saveLogin', [
        null,
        {
          'name': 'Orbit',
          'username': 'sam',
          'password': 'p4ss',
          'websites': ['orbit-cloud.com'],
        },
      ]);
      final blob = await core.call('exportSession') as String;
      expect(blob, isNot(contains('Orbit')));
      // The background restarts: a new core over the same storage
      final restarted = await startCore(MemoryArea(area.values));
      expect(await object(restarted, 'state'), containsPair('unlocked', false));
      expect(await restarted.call('restoreSession', [blob]), isTrue);
      expect((await list(restarted, 'logins')).single['name'], 'Orbit');
      expect(await startCore(MemoryArea(area.values)).then((c) => c.call('restoreSession', ['AAAA'])), isFalse);
    });

    test('removing the vault leaves none', () async {
      await core.call('createVault', [password]);
      await core.call('removeVault');
      expect((await object(core, 'state'))['exists'], isFalse);
      expect(area.values.keys.where((key) => key.startsWith('backmycodes_vault')), isEmpty);
    });
  });

  group('logins', () {
    late CoreService core;

    setUp(() async {
      core = await startCore(MemoryArea());
      await core.call('createVault', [password]);
    });

    Future<Map<String, Object?>> save(String? id, Map<String, Object?> input) async => object(core, 'saveLogin', [id, input]);

    test('are saved, listed with no password, revealed one at a time, and deleted', () async {
      final saved = await save(null, {
        'name': 'Orbit',
        'username': 'sam',
        'password': 'Correct-Horse-9!',
        'websites': ['https://accounts.orbit-cloud.com/login'],
        'note': 'work',
        'tags': ['team'],
      });
      expect(saved['websites'], ['accounts.orbit-cloud.com']);
      expect(saved['hasPassword'], isTrue);
      expect(saved['strength'], 4);
      expect(jsonEncode(await core.call('logins')), isNot(contains('Correct-Horse')));
      expect(await object(core, 'revealLogin', [saved['id']]), {'username': 'sam', 'password': 'Correct-Horse-9!'});
      await core.call('deleteLogin', [saved['id']]);
      expect(await list(core, 'logins'), isEmpty);
    });

    test('a changed password keeps the one it replaces', () async {
      final saved = await save(null, {'name': 'Orbit', 'username': 'sam', 'password': 'first', 'websites': <String>[]});
      final changed = await save(saved['id']! as String, {
        'name': 'Orbit',
        'username': 'sam',
        'password': 'second',
        'websites': <String>[],
      });
      expect(changed['previousPasswords'], 1);
      expect(changed['passwordChangedAt'], 1700000000000);
      expect((await object(core, 'revealLogin', [saved['id']]))['password'], 'second');
      // The same password changes nothing
      final same = await save(saved['id']! as String, {'name': 'Orbit', 'username': 'sam', 'password': 'second', 'websites': <String>[]});
      expect(same['previousPasswords'], 1);
    });

    test('need a name and a username or a password', () async {
      await expectLater(save(null, {'name': '', 'username': 'sam', 'password': '', 'websites': <String>[]}), failure(CoreFailure.invalid));
      await expectLater(save(null, {'name': 'x', 'username': '', 'password': '', 'websites': <String>[]}), failure(CoreFailure.invalid));
      await expectLater(
        save('missing', {'name': 'x', 'username': 'a', 'password': '', 'websites': <String>[]}),
        failure(CoreFailure.notFound),
      );
    });

    test('are matched to the page, with the guard when nothing matches', () async {
      await save(null, {
        'name': 'Orbit',
        'username': 'sam',
        'password': 'p',
        'websites': ['orbit-cloud.com'],
      });
      final match = await object(core, 'match', ['https://app.orbit-cloud.com/sign-in']);
      expect(match['site'], 'orbit-cloud.com');
      expect((match['logins']! as List<Object?>), hasLength(1));
      final look = await object(core, 'match', ['https://orbit-c1oud.com/']);
      expect(look['logins'], isEmpty);
      expect(look['lookAlikeOf'], 'orbit-cloud.com');
      expect((await object(core, 'match', ['chrome://extensions'])), {'site': '', 'logins': [], 'codes': []});
    });

    test('the security report names reused and weak passwords, and a dismissal is kept', () async {
      core = await CoreService.start(fakePlatform(MemoryArea()), reportData());
      await core.call('createVault', [password]);
      final a = await save(null, {
        'name': 'A',
        'username': 'a',
        'password': 'samepass',
        'websites': ['a.example.com'],
      });
      final b = await save(null, {
        'name': 'B',
        'username': 'b',
        'password': 'samepass',
        'websites': ['b.example.com'],
      });
      Future<List<Map<String, Object?>>> findings(String kind) async => [
        for (final finding in (await object(core, 'securityReport'))['findings']! as List<Object?>)
          if ((finding! as Map<String, Object?>)['kind'] == kind) finding as Map<String, Object?>,
      ];
      final reused = (await findings('reused')).single;
      expect(reused['itemIds'], unorderedEquals([a['id'], b['id']]));
      expect(reused['severity'], 'high');
      expect((await findings('weak')).map((f) => (f['itemIds']! as List<Object?>).single), unorderedEquals([a['id'], b['id']]));
      var listed = await list(core, 'logins');
      expect((listed.first['health']! as Map<String, Object?>)['reused'], isTrue);

      await core.call('dismissFinding', [reused['id']]);
      expect(await findings('reused'), isEmpty);
      expect(await findings('weak'), hasLength(2));
      listed = await list(core, 'logins');
      expect((listed.first['health']! as Map<String, Object?>)['reused'], isFalse);
      // The dismissal is in each login's own body, where sync and the other clients read it
      expect(core.vault.lists.logins.every((login) => login.extra['healthIgnore'] is Map<String, Object?>), isTrue);
      // A password that changes takes the dismissals about it with it
      await save(a['id'] as String, {
        'name': 'A',
        'username': 'a',
        'password': 'another-p4ss-Word-3',
        'websites': ['a.example.com'],
      });
      expect(core.vault.lists.logins.firstWhere((login) => login.id == a['id']).extra.containsKey('healthIgnore'), isFalse);
      await expectLater(core.call('dismissFinding', ['reused:gone']), failure(CoreFailure.notFound));
    });

    test('a site that offers two-step sign-in is named, and dismissing it also writes the legacy "don\'t warn"', () async {
      core = await CoreService.start(fakePlatform(MemoryArea()), reportData());
      await core.call('createVault', [password]);
      final login = await save(null, {
        'name': 'GitHub',
        'username': 'sam',
        'password': 'Correct-Horse-9!x',
        'websites': ['github.com'],
      });
      Future<List<Object?>> twoStep() async => [
        for (final finding in (await object(core, 'securityReport'))['findings']! as List<Object?>)
          if ((finding! as Map<String, Object?>)['kind'] == 'noTwoStep') finding,
      ];
      final found = (await twoStep()).single! as Map<String, Object?>;
      final detail = found['detail']! as Map<String, Object?>;
      expect(detail['domain'], 'github.com');
      expect(detail['documentation'], startsWith('https://'));
      await core.call('dismissFinding', [found['id']]);
      expect(await twoStep(), isEmpty);
      expect(core.vault.lists.logins.single.codeWarning, isFalse);
      final health = (await list(core, 'logins')).single['health']! as Map<String, Object?>;
      expect(health['ignored'], isTrue);
      expect(health['withoutItsCode'], isFalse);
      expect(login['id'], core.vault.lists.logins.single.id);
    });
  });

  group('codes', () {
    late CoreService core;

    setUp(() async {
      core = await startCore(MemoryArea());
      await core.call('createVault', [password]);
    });

    test('are added from a link, shown with no secret, and counted down', () async {
      final added = await object(core, 'addCode', [link, 'https://orbit-cloud.com/', null]);
      expect(added['issuer'], 'Orbit');
      expect(added['websites'], ['orbit-cloud.com']);
      expect(jsonEncode(await core.call('codes')), isNot(contains('JBSWY3DPEHPK3PXP')));
      final live = (await list(core, 'liveCodes', [
        [added['id']],
        1700000000000,
      ])).single;
      expect(live['code'], matches(RegExp(r'^\d{6}$')));
      expect(live['expiresAt'], greaterThan(1700000000000));
    });

    test('a code tied to a login by the web vault is the login’s code, until it is unlinked', () async {
      final login = await object(core, 'saveLogin', [
        null,
        {
          'name': 'Orbit',
          'username': 'sam',
          'password': 'p4ss',
          'websites': ['orbit-cloud.com'],
        },
      ]);
      final code = await object(core, 'addCode', [link, null, null]);
      // As the web vault's import ties them: on the code, with nothing on the login
      await core.vault.saveChanged(
        (held) => Lists(
          accounts: [for (final account in held.accounts) account.copyWith(linkedLoginId: login['id'])],
          logins: held.logins,
        ),
      );
      expect((await list(core, 'logins')).single['codeId'], code['id']);
      expect((await list(core, 'codes')).single['loginId'], login['id']);
      expect((await object(core, 'match', ['https://orbit-cloud.com/']))['codes'], [code['id']]);

      await core.call('linkCode', [code['id'], null]);
      expect((await list(core, 'logins')).single.containsKey('codeId'), isFalse);
      expect((await object(core, 'match', ['https://orbit-cloud.com/']))['codes'], isEmpty);
    });

    test('a link that is none, and one saved already, are refused', () async {
      await expectLater(core.call('addCode', ['hello', null, null]), failure(CoreFailure.notAnOtpauth));
      await core.call('addCode', [link, null, null]);
      await expectLater(core.call('addCode', [link, null, null]), failure(CoreFailure.duplicate));
    });

    test('a link is previewed without being saved, and names the code that has its secret already', () async {
      final fresh = await object(core, 'previewCode', [link]);
      expect(fresh['issuer'], 'Orbit');
      expect(fresh['existing'], isNull);
      expect(await list(core, 'codes'), isEmpty);

      final added = await object(core, 'addCode', [link, null, null]);
      final held = await object(core, 'previewCode', [link]);
      expect((held['existing']! as Map<String, Object?>)['id'], added['id']);
      expect(jsonEncode(held), isNot(contains('JBSWY3DPEHPK3PXP')));
      await expectLater(core.call('previewCode', ['hello']), failure(CoreFailure.notAnOtpauth));
    });

    test('a counter code counts when it is asked for its next', () async {
      final added = await object(core, 'addCode', ['otpauth://hotp/Orbit:sam?secret=JBSWY3DPEHPK3PXP&issuer=Orbit&counter=4', null, null]);
      final first = await object(core, 'nextHotp', [added['id']]);
      final second = await object(core, 'nextHotp', [added['id']]);
      expect(first['code'], isNot(second['code']));
      expect(first.containsKey('expiresAt'), isFalse);
    });

    test('are linked to a login and unlinked again', () async {
      final added = await object(core, 'addCode', [link, null, null]);
      final login = await object(core, 'saveLogin', [
        null,
        {
          'name': 'Orbit',
          'username': 'sam',
          'password': 'p',
          'websites': ['orbit-cloud.com'],
        },
      ]);
      await core.call('linkCode', [added['id'], login['id']]);
      expect((await list(core, 'codes')).single['loginId'], login['id']);
      expect((await list(core, 'logins')).single['codeId'], added['id']);
      await core.call('linkCode', [added['id'], null]);
      expect((await list(core, 'codes')).single.containsKey('loginId'), isFalse);
    });

    test('are shown with a login the older member ties them to, and untied from it', () async {
      final added = await object(core, 'addCode', [link, null, null]);
      final login = await object(core, 'saveLogin', [
        null,
        {'name': 'Orbit', 'username': 'sam', 'password': 'p', 'websites': <String>[]},
      ]);
      await core.vault.saveChanged(
        (lists) => Lists(
          logins: lists.logins,
          accounts: [for (final code in lists.accounts) code.copyWith(linkedLoginId: login['id']! as String)],
        ),
      );
      expect((await list(core, 'logins')).single['codeId'], added['id']);
      await core.call('linkCode', [added['id'], null]);
      expect((await list(core, 'logins')).single.containsKey('codeId'), isFalse);
    });
  });

  group('picks ("Always suggest here")', () {
    late MemoryArea area;
    late CoreService core;

    setUp(() async {
      area = MemoryArea();
      core = await startCore(area);
      await core.call('createVault', [password]);
    });

    test('are remembered per host, listed both ways, and forgotten', () async {
      await core.call('rememberPick', ['bank.example', 'login-1']);
      await core.call('rememberPick', ['bank.example', 'login-1']);
      await core.call('rememberPick', ['bank.example', 'login-2']);
      await core.call('rememberPick', ['id.bank.example', 'login-1']);
      expect(await core.call('picks', ['bank.example']), ['login-1', 'login-2']);
      expect(await core.call('picks', ['other.example']), isEmpty);
      expect(await core.call('pickedHosts', ['login-1']), ['bank.example', 'id.bank.example']);
      await core.call('forgetPick', ['bank.example', 'login-1']);
      expect(await core.call('picks', ['bank.example']), ['login-2']);
      await core.call('forgetPick', ['bank.example', 'login-2']);
      expect(await core.call('pickedHosts', ['login-2']), isEmpty);
    });

    test('are sealed in the vault: nothing of them is in the clear, and they come back with it', () async {
      await core.call('rememberPick', ['evil-check.example', 'login-secret-id']);
      final stored = area.values.entries.map((e) => '${e.key}=${e.value}').join('\n');
      expect(stored, isNot(contains('evil-check.example')));
      expect(stored, isNot(contains('login-secret-id')));
      expect(area.values.keys.where((key) => key.contains('picks')), isNotEmpty);
      final again = await startCore(MemoryArea(area.values));
      await again.call('unlock', [password]);
      expect(await again.call('picks', ['evil-check.example']), ['login-secret-id']);
    });

    test('do not exist while the vault is locked, and are deleted with it', () async {
      await core.call('rememberPick', ['bank.example', 'login-1']);
      await core.call('lock');
      await expectLater(core.call('picks', ['bank.example']), failure(CoreFailure.locked));
      await expectLater(core.call('rememberPick', ['bank.example', 'x']), failure(CoreFailure.locked));
      await expectLater(core.call('pickedHosts', ['login-1']), failure(CoreFailure.locked));
      await expectLater(core.call('forgetPick', ['bank.example', 'login-1']), failure(CoreFailure.locked));
      await core.call('unlock', [password]);
      await core.call('removeVault');
      expect(area.values.keys.where((key) => key.contains('picks')), isEmpty);
      await core.call('createVault', [password]);
      expect(await core.call('picks', ['bank.example']), isEmpty);
    });
  });

  group('excluded sites', () {
    late MemoryArea area;
    late CoreService core;

    setUp(() async {
      area = MemoryArea();
      core = await startCore(area);
      await core.call('createVault', [password]);
    });

    test('keep the host and what is left out, sorted, and forget a host with nothing left', () async {
      await core.call('setSiteExclusion', ['b.example', 'save', true]);
      await core.call('setSiteExclusion', ['a.example', 'button', true]);
      await core.call('setSiteExclusion', ['a.example', 'passkeys', true]);
      await core.call('setSiteExclusion', ['a.example', 'passkeys', true]);
      expect(await core.call('siteExclusions'), [
        {
          'host': 'a.example',
          'kinds': ['button', 'passkeys'],
        },
        {
          'host': 'b.example',
          'kinds': ['save'],
        },
      ]);
      await core.call('setSiteExclusion', ['a.example', 'button', false]);
      await core.call('setSiteExclusion', ['b.example', 'save', false]);
      expect(await core.call('siteExclusions'), [
        {
          'host': 'a.example',
          'kinds': ['passkeys'],
        },
      ]);
    });

    test('refuse a kind they do not have, are sealed in the vault, and need it open', () async {
      await expectLater(core.call('setSiteExclusion', ['a.example', 'nope', true]), failure(CoreFailure.invalid));
      await core.call('setSiteExclusion', ['secret-site.example', 'save', true]);
      final stored = area.values.entries.map((e) => '${e.key}=${e.value}').join('\n');
      expect(stored, isNot(contains('secret-site.example')));
      final again = await startCore(MemoryArea(area.values));
      await again.call('unlock', [password]);
      expect(await again.call('siteExclusions'), [
        {
          'host': 'secret-site.example',
          'kinds': ['save'],
        },
      ]);
      await core.call('lock');
      await expectLater(core.call('siteExclusions'), failure(CoreFailure.locked));
      await expectLater(core.call('setSiteExclusion', ['a.example', 'save', true]), failure(CoreFailure.locked));
    });

    test('are part of the settings only as the opt-in fill on load, off by default', () async {
      expect((await object(core, 'settings'))['fillOnLoad'], false);
      await core.call('saveSettings', [
        {'fillOnLoad': true},
      ]);
      expect((await object(core, 'settings'))['fillOnLoad'], true);
    });
  });

  group('the rest', () {
    late CoreService core;

    setUp(() async {
      core = await startCore(MemoryArea(), wordList: '11111\tabacus\n11112\tabdomen\n11113\tabdominal\n');
      await core.call('createVault', [password]);
    });

    test('settings have their defaults, and keep what is saved, held to what the extension takes', () async {
      final defaults = await object(core, 'settings');
      expect(defaults['autoLockMinutes'], 5);
      // The list opens on focus and the buttons show from the start: the content script needs the site access to do either
      expect(defaults['listOnFocus'], isTrue);
      expect(defaults['buttonsOnPages'], isTrue);
      final saved = await object(core, 'saveSettings', [
        {'autoLockMinutes': 15, 'clipboardSeconds': 10, 'lockOnSleep': false},
      ]);
      expect(saved['autoLockMinutes'], 15);
      expect(saved['lockOnSleep'], isFalse);
      expect(
        (await object(core, 'saveSettings', [
          {'listOnFocus': false},
        ]))['listOnFocus'],
        isFalse,
      );
      expect(
        (await object(core, 'saveSettings', [
          {'listOnFocus': 'no'},
        ]))['listOnFocus'],
        isFalse,
      );
      expect(
        (await object(core, 'saveSettings', [
          {'autoLockMinutes': 7},
        ]))['autoLockMinutes'],
        15,
      );
      await core.call('lock');
      await core.call('unlock', [password]);
      expect((await object(core, 'settings'))['clipboardSeconds'], 10);
    });

    test('"never lock" is saved only with the vault password, which an unlock would check', () async {
      await expectLater(
        core.call('saveSettings', [
          {'autoLockMinutes': -1},
        ]),
        failure(CoreFailure.invalid),
      );
      await expectLater(
        core.call('saveSettings', [
          {'autoLockMinutes': -1},
          'not the password',
        ]),
        failure('wrongPassword'),
      );
      expect((await object(core, 'settings'))['autoLockMinutes'], 5);
      final saved = await object(core, 'saveSettings', [
        {'autoLockMinutes': -1},
        password,
      ]);
      expect(saved['autoLockMinutes'], -1);
      // Any other time needs nothing, and so does a change that keeps "never"
      expect(
        (await object(core, 'saveSettings', [
          {'lockOnSleep': false},
        ]))['autoLockMinutes'],
        -1,
      );
      expect(
        (await object(core, 'saveSettings', [
          {'autoLockMinutes': 15},
        ]))['autoLockMinutes'],
        15,
      );
    });

    test('generates, with the word list it was given', () async {
      expect(
        await core.call('generate', [
          {'mode': 'random', 'length': 18},
        ]),
        hasLength(18),
      );
      expect(
        (await core.call('generate', [
          {'mode': 'passphrase', 'words': 3, 'separator': '-'},
        ]) as String).split('-'),
        hasLength(3),
      );
    });

    test('keeps the passwords it generated, for a month', () async {
      await core.call('addRecentPassword', [
        {'value': 'abc-def', 'at': 1700000000000, 'site': 'orbit-cloud.com'},
      ]);
      expect(await list(core, 'recentPasswords'), [
        {'value': 'abc-def', 'at': 1700000000000, 'site': 'orbit-cloud.com'},
      ]);
    });

    test('has no sync until the person joins one', () async {
      expect(await core.call('syncStatus'), isNull);
      expect((await object(core, 'state')).containsKey('sync'), isFalse);
      await expectLater(core.call('syncNow'), failure(CoreFailure.invalid));
    });

    test('keeps the passwords it generated newest first, and drops one a saved login holds', () async {
      for (final (i, value) in ['one', 'two', 'three'].indexed) {
        await core.call('addRecentPassword', [
          {'value': value, 'at': 1700000000000 + i},
        ]);
      }
      expect((await list(core, 'recentPasswords')).map((p) => p['value']), ['three', 'two', 'one']);
      await core.call('saveLogin', [
        null,
        {
          'name': 'Orbit',
          'username': 'sam',
          'password': 'two',
          'websites': ['orbit-cloud.com'],
        },
      ]);
      expect((await list(core, 'recentPasswords')).map((p) => p['value']), ['three', 'one']);
      // And it stays dropped when the vault opens again
      await core.call('lock');
      await core.call('unlock', [password]);
      expect((await list(core, 'recentPasswords')).map((p) => p['value']), ['three', 'one']);
    });

    test("marks a login saved from the prompt as AutoFill's, and no other", () async {
      await core.call('saveLogin', [
        null,
        {
          'name': 'Harbor',
          'username': 'sam',
          'password': 'p4ss',
          'websites': ['harbor.app'],
          'fromAutofill': true,
        },
      ]);
      await core.call('saveLogin', [
        null,
        {
          'name': 'Orbit',
          'username': 'sam',
          'password': 'p4ss',
          'websites': ['orbit.app'],
        },
      ]);
      final sources = {for (final login in core.vault.lists.logins) login.name: login.source};
      expect(sources, {'Harbor': 'autofill', 'Orbit': null});
    });

    test("compares a code's secret without case, spaces or padding", () async {
      await core.call('addCode', [link]);
      const same = 'otpauth://totp/Orbit:sam@orbit.test?secret=jbswy3dpehpk3pxp&issuer=Orbit';
      await expectLater(core.call('addCode', [same]), failure(CoreFailure.duplicate));
      expect((await object(core, 'previewCode', [same]))['existing'], isNotNull);
      expect(await list(core, 'codes'), hasLength(1));
      // A saved secret that carries padding (as another app wrote it) is the same one
      expect(comparableSecret('jbsw y3dp-ehpk 3pxp===='), comparableSecret('JBSWY3DPEHPK3PXP'));
    });

    test('refuses a server or a folder that is not https, before anything is sent', () async {
      expect(await object(core, 'checkServer', ['http://k.example']), {'ok': false, 'problem': 'insecure'});
      expect(await object(core, 'checkServer', ['ftp://k.example']), containsPair('ok', false));
      final signIns = {
        'signInKemlock': {'server': 'http://k.example', 'email': 'a@b.c', 'password': 'p'},
        'signInKemlockSso': {'server': 'http://k.example'},
        'signInKemlockPasskey': {'server': 'http://k.example'},
        'signInWebdav': {'folder': 'http://dav.example/k', 'username': 'u', 'password': 'p'},
      };
      for (final MapEntry(:key, :value) in signIns.entries) {
        expect(await object(core, key, [value]), {'step': 'error', 'problem': 'insecure'}, reason: key);
      }
    });

    test('a method it does not have is refused', () async {
      await expectLater(core.call('nope'), failure(CoreFailure.invalid));
    });
  });
}
