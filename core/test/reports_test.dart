// The security reports over a fake browser (docs/security-reports.md in Klavidor-core): the findings the engine makes of the open vault,
// the synced settings and this device's answer about the password check, the lookups of Pwned Passwords, the refresh of the lists, a
// finding's dismissal and "Switch to https", and the strength estimator. The engine's own rules are Klavidor-core's, and its vectors hold
// them; this holds what the extension does around it.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:kemlock_core/features/sync/sync_merge.dart' show Lists;
import 'package:kemlock_core/models/identity.dart';
import 'package:kemlock_core/models/login.dart';
import 'package:kemlock_core/models/payment_card.dart';
import 'package:kemlock_core/models/report_settings.dart';
import 'package:kemlock_core/models/website_rule.dart';
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/platform.dart' show CoreData;
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:kemlock_extension_core/src/vault_service.dart'
    show VaultReports, keyExtensionReportHits, keyExtensionSettings, keyExtensionTools;
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';

Future<Map<String, Object?>> object(CoreService core, String method, [List<Object?> args = const []]) async =>
    (await core.call(method, args))! as Map<String, Object?>;

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

Future<List<Map<String, Object?>>> findings(CoreService core, [String? kind]) async => [
  for (final finding in (await object(core, 'securityReport'))['findings']! as List<Object?>)
    if (kind == null || (finding! as Map<String, Object?>)['kind'] == kind) finding! as Map<String, Object?>,
];

void main() {
  final asked = <Uri>[];
  final padded = <bool>[];
  late MemoryArea area;
  late CoreService core;

  /// SHA-1("password") is 5BAA6 1E4C9B93F3F0682250B6CF8331B7EE68FD8
  http.Client pwnedClient(String? pin) => MockClient((request) async {
    asked.add(request.url);
    if (request.url.host == 'api.pwnedpasswords.com') {
      padded.add(request.headers['Add-Padding'] == 'true');
      if (request.url.path == '/range/5BAA6') {
        return http.Response('0018A45C4D1DEF81644B54AB7F969B88D65:0\r\n1E4C9B93F3F0682250B6CF8331B7EE68FD8:3', 200);
      }
      return http.Response('0000000000000000000000000000000000A:0', 200);
    }
    return http.Response('no', 503);
  });

  Future<CoreService> start(MemoryArea at, {http.Client Function(String?)? clientFor}) =>
      CoreService.start(fakePlatform(at, clientFor: clientFor ?? pwnedClient), reportData());

  Future<String> addLogin(String name, String secret, {List<String> websites = const ['orbit-cloud.com'], String username = 'sam'}) async =>
      (await object(core, 'saveLogin', [
            null,
            {'name': name, 'username': username, 'password': secret, 'websites': websites},
          ]))['id']!
          as String;

  setUp(() async {
    asked.clear();
    padded.clear();
    area = MemoryArea();
    core = await start(area);
    await core.call('createVault', [password]);
  });

  test('the report needs the vault open, but the estimator does not', () async {
    await core.call('lock');
    for (final method in ['securityReport', 'openFindings', 'reportSettings', 'checkNow']) {
      await expectLater(core.call(method), failure(CoreFailure.locked), reason: method);
    }
    expect((await object(core, 'passwordStrength', ['password', <String>[]]))['score'], 0);
    expect((await object(core, 'passwordStrength', ['X7#qL!z9vB2\$mQ4w', <String>[]]))['score'], 4);
  });

  group('the findings', () {
    test('an empty vault has none', () async {
      final report = await object(core, 'securityReport');
      expect(report['findings'], isEmpty);
      expect(report['counts'], isEmpty);
      expect(await core.call('openFindings'), 0);
      expect(report['lists'], containsPair('breachesUpdated', matches(RegExp(r'^\d{4}-\d{2}-\d{2}$'))));
    });

    test('name an address that is http://, and leave a local one alone', () async {
      final rules = [const WebsiteRule('http://example.com/login'), const WebsiteRule('http://localhost:3000')];
      final sites = websitesOf(rules);
      await core.vault.saveChanged(
        (lists) => Lists(
          logins: [
            Login(
              id: 'u1',
              name: 'Example',
              username: 'sam',
              password: 'Correct-Horse-9!x',
              websites: sites.websites,
              uris: sites.uris,
              addedAt: 1,
            ),
          ],
        ),
      );
      final unsecured = (await findings(core, 'unsecured')).single;
      expect(unsecured['itemIds'], ['u1']);
      expect((unsecured['detail']! as Map<String, Object?>)['uris'], ['http://example.com/login']);
      expect(unsecured['severity'], 'high');
    });

    test('are counted for the popup\'s home without those that are only information', () async {
      await addLogin('Orbit', 'password');
      final all = ((await object(core, 'securityReport'))['findings']! as List<Object?>).cast<Map<String, Object?>>();
      final asking = all.where((finding) => finding['severity'] != 'info').length;
      expect(asking, greaterThan(0));
      expect(await core.call('openFindings'), asking);
    });

    test('name a site that was breached after the password was set', () async {
      await core.vault.saveChanged(
        (lists) => Lists(
          logins: [
            const Login(
              id: 'c1',
              name: 'Webhost',
              username: 'sam',
              password: 'Correct-Horse-9!x',
              websites: ['000webhost.com'],
              addedAt: 1,
            ),
            const Login(
              id: 'c2',
              name: 'Webhost, changed since',
              username: 'sam',
              password: 'Another-Horse-9!x',
              websites: ['000webhost.com'],
              passwordChangedAt: 1700000000000,
              addedAt: 1,
            ),
          ],
        ),
      );
      final found = (await findings(core, 'compromisedSite')).single;
      expect(found['itemIds'], ['c1']);
      expect(found['context'], '2015-03-01');
      expect(found['severity'], 'critical');
    });

    test('a login linked to a code is not named for two-step sign-in', () async {
      final github = await addLogin('GitHub', 'Correct-Horse-9!x', websites: ['github.com']);
      expect((await findings(core, 'noTwoStep')).single['itemIds'], [github]);
      final code = await object(core, 'addCode', ['otpauth://totp/GitHub:sam?secret=JBSWY3DPEHPK3PXP&issuer=GitHub', null, null]);
      await core.call('linkCode', [code['id'], github]);
      expect(await findings(core, 'noTwoStep'), isEmpty);
    });

    test('count a hidden password for nothing about its password', () async {
      final one = await addLogin('One', 'samepass', websites: ['one.example.com']);
      final two = await addLogin('Two', 'samepass', websites: ['two.example.com']);
      expect((await findings(core, 'reused')).single['itemIds'], unorderedEquals([one, two]));
      core.vault.passwordHides = (space, id) => id == two;
      // What a sync that changed a space's rules does: the report is worked out again
      await core.vault.saveLoginOrder(const []);
      expect(await findings(core, 'reused'), isEmpty);
      expect(await findings(core, 'weak'), hasLength(1));
    });
  });

  group('the password check', () {
    test('is off until turned on, and sends nothing while it is', () async {
      await addLogin('Orbit', 'password');
      expect((await object(core, 'reportSettings')), {
        'leakCheck': false,
        'listRefresh': false,
        'oldPasswordDays': 365,
        'leakDevice': 'unasked',
      });
      await findings(core);
      await object(core, 'checkNow');
      expect(asked, isEmpty);
      expect(await findings(core, 'exposed'), isEmpty);
    });

    test('turned on, it asks the range service for five characters at a time, padded, and names the exposed login', () async {
      final orbit = await addLogin('Orbit', 'password');
      await addLogin('Docs', 'Fresh-and-unseen-4!', username: 'kim');
      await addLogin('Same prefix', 'password', username: 'lee');
      final saved = await object(core, 'saveReportSettings', [
        <String, Object?>{'leakCheck': true},
      ]);
      expect(saved['leakCheck'], isTrue);
      // The person turned it on here, so this device has agreed to it
      expect(saved['leakDevice'], 'confirmed');
      final exposed = await findings(core, 'exposed');
      expect(exposed.map((f) => (f['itemIds']! as List<Object?>).single), contains(orbit));
      expect(exposed, hasLength(2));
      expect((exposed.first['detail']! as Map<String, Object?>)['count'], 3);
      // One request for each distinct prefix, however many logins share it
      final ranges = asked.where((u) => u.host == 'api.pwnedpasswords.com').toList();
      expect(ranges, hasLength(2));
      expect(ranges.every((u) => RegExp(r'^/range/[0-9A-F]{5}$').hasMatch(u.path)), isTrue);
      expect(padded.every((p) => p), isTrue);
      // What it learned this session is not asked again, until "Check now"
      await findings(core);
      expect(asked.where((u) => u.host == 'api.pwnedpasswords.com'), hasLength(2));
      final check = await object(core, 'checkNow');
      expect(check['passwords'], {'on': true, 'breached': 2, 'failed': 0});
      expect(asked.where((u) => u.host == 'api.pwnedpasswords.com'), hasLength(4));
    });

    test('a password the service cannot answer for is counted, not guessed', () async {
      final down = await start(MemoryArea(), clientFor: (_) => MockClient((_) async => http.Response('no', 503)));
      await down.call('createVault', [password]);
      await object(down, 'saveLogin', [
        null,
        {
          'name': 'Orbit',
          'username': 'sam',
          'password': 'password',
          'websites': ['orbit-cloud.com'],
        },
      ]);
      await down.call('saveReportSettings', [
        <String, Object?>{'leakCheck': true},
      ]);
      final report = await object(down, 'securityReport');
      // It is still weak, but nothing claims it leaked
      final kinds = (report['findings']! as List<Object?>).map((f) => (f! as Map<String, Object?>)['kind']);
      expect(kinds, isNot(contains('exposed')));
      expect(report['leakFailed'], 1);
    });

    test('gives up after three misses in a row and counts the rest as not answered', () async {
      final requests = <Uri>[];
      final down = await start(
        MemoryArea(),
        clientFor: (_) => MockClient((request) async {
          requests.add(request.url);
          return http.Response('no', 503);
        }),
      );
      await down.call('createVault', [password]);
      for (var i = 0; i < 6; i++) {
        await object(down, 'saveLogin', [
          null,
          {
            'name': 'Login $i',
            'username': 'sam',
            'password': 'Unique-secret-number-$i!',
            'websites': ['site$i.example.com'],
          },
        ]);
      }
      await down.call('saveReportSettings', [
        <String, Object?>{'leakCheck': true},
      ]);
      final report = await object(down, 'securityReport');
      expect(requests, hasLength(3));
      expect(report['leakFailed'], 6);
    });

    test('a miss that is followed by an answer does not count towards giving up', () async {
      var calls = 0;
      final flaky = await start(
        MemoryArea(),
        clientFor: (_) => MockClient((request) async {
          calls++;
          // Every other request fails: never three in a row
          return calls.isEven ? http.Response('no', 503) : http.Response('0000000000000000000000000000000000A:0', 200);
        }),
      );
      await flaky.call('createVault', [password]);
      for (var i = 0; i < 6; i++) {
        await object(flaky, 'saveLogin', [
          null,
          {
            'name': 'Login $i',
            'username': 'sam',
            'password': 'Unique-secret-number-$i!',
            'websites': ['site$i.example.com'],
          },
        ]);
      }
      await flaky.call('saveReportSettings', [
        <String, Object?>{'leakCheck': true},
      ]);
      final report = await object(flaky, 'securityReport');
      expect(calls, 6);
      expect(report['leakFailed'], 3);
    });

    test('a synced "on" that this device has not agreed to sends nothing until the person says so, and a refusal stays here', () async {
      await addLogin('Orbit', 'password');
      final id = localSettingsItemId(core.vault.registry.active);
      // What another device's sync brought
      await core.vault.applySynced(
        Lists(
          logins: core.vault.lists.logins,
          settings: [ReportSettings(id: id, leakCheck: const SettingValue(true, 50))],
        ),
      );
      expect(await object(core, 'reportSettings'), containsPair('leakCheck', true));
      expect(await object(core, 'reportSettings'), containsPair('leakDevice', 'unasked'));
      expect(await findings(core, 'exposed'), isEmpty);
      expect(asked, isEmpty);

      expect(await object(core, 'decideLeakCheck', [false]), containsPair('leakDevice', 'declined'));
      expect(await findings(core, 'exposed'), isEmpty);
      expect(asked, isEmpty);
      // The synced setting is as it was: only this device said no
      expect(core.vault.reportSettings.leakCheck.value, isTrue);

      expect(await object(core, 'decideLeakCheck', [true]), containsPair('leakDevice', 'confirmed'));
      expect(await findings(core, 'exposed'), hasLength(1));
      expect(asked, isNotEmpty);

      // Turned off somewhere else later: the confirmation here goes
      await core.vault.applySynced(
        Lists(
          logins: core.vault.lists.logins,
          settings: [ReportSettings(id: id, leakCheck: const SettingValue(false, 90))],
        ),
      );
      expect(await object(core, 'reportSettings'), containsPair('leakDevice', 'unasked'));
      await expectLater(core.call('decideLeakCheck', [true]), failure(CoreFailure.invalid));
    });

    test('a confirmation given before the check was turned off and on elsewhere counts as not asked', () async {
      await addLogin('Orbit', 'password');
      await core.call('saveReportSettings', [
        <String, Object?>{'leakCheck': true},
      ]);
      expect(await object(core, 'reportSettings'), containsPair('leakDevice', 'confirmed'));
      asked.clear();
      // Off and on again on another device: the synced value is on, with a later stamp than this device's answer
      final id = localSettingsItemId(core.vault.registry.active);
      await core.vault.applySynced(
        Lists(
          logins: core.vault.lists.logins,
          settings: [ReportSettings(id: id, leakCheck: const SettingValue(true, 1700000000500))],
        ),
      );
      expect(await object(core, 'reportSettings'), containsPair('leakDevice', 'unasked'));
      expect(await findings(core, 'exposed'), isEmpty);
      expect(asked, isEmpty);
      expect(await object(core, 'decideLeakCheck', [true]), containsPair('leakDevice', 'confirmed'));
      expect(await findings(core, 'exposed'), hasLength(1));
    });

    test('this device\'s answer is written at once, so it is still there after a restart', () async {
      await addLogin('Orbit', 'password');
      final id = localSettingsItemId(core.vault.registry.active);
      await core.vault.applySynced(
        Lists(
          logins: core.vault.lists.logins,
          settings: [ReportSettings(id: id, leakCheck: const SettingValue(true, 50))],
        ),
      );
      await core.call('decideLeakCheck', [false]);
      // What the browser holds now, as a worker that is stopped now and started again finds it
      final again = await start(MemoryArea(area.values));
      await again.call('unlock', [password]);
      expect(await object(again, 'reportSettings'), containsPair('leakDevice', 'declined'));
    });

    test('turned off here, it forgets the confirmation and what it learned', () async {
      await addLogin('Orbit', 'password');
      await core.call('saveReportSettings', [
        <String, Object?>{'leakCheck': true},
      ]);
      expect(await findings(core, 'exposed'), hasLength(1));
      final off = await object(core, 'saveReportSettings', [
        <String, Object?>{'leakCheck': false},
      ]);
      expect(off['leakDevice'], 'unasked');
      expect(await findings(core, 'exposed'), isEmpty);
    });

    test('two reports at once share one run: each prefix is asked once and the failures are counted once', () async {
      await addLogin('Orbit', 'password');
      await addLogin('Docs', 'Fresh-and-unseen-4!', username: 'kim');
      await core.call('saveReportSettings', [
        <String, Object?>{'leakCheck': true},
      ]);
      asked.clear();
      await Future.wait([findings(core), findings(core), object(core, 'checkNow')]);
      // The two reports took one run's answers; "Check now" waited for it and asked for everything anew
      expect(asked.where((u) => u.host == 'api.pwnedpasswords.com'), hasLength(4));
    });

    test('concurrent runs do not reset the count of what could not be answered', () async {
      final down = await start(
        MemoryArea(),
        clientFor: (_) => MockClient((request) async {
          await Future<void>.delayed(const Duration(milliseconds: 5));
          return http.Response('no', 503);
        }),
      );
      await down.call('createVault', [password]);
      for (final (name, secret) in [('Orbit', 'password'), ('Docs', 'Fresh-and-unseen-4!')]) {
        await object(down, 'saveLogin', [
          null,
          {
            'name': name,
            'username': 'sam',
            'password': secret,
            'websites': ['$name.example.com'],
          },
        ]);
      }
      await down.call('saveReportSettings', [
        <String, Object?>{'leakCheck': true},
      ]);
      final both = await Future.wait([object(down, 'checkNow'), object(down, 'checkNow')]);
      for (final check in both) {
        expect(check['passwords'], {'on': true, 'breached': 0, 'failed': 2});
      }
    });

    group('while lookups are in flight', () {
      late Completer<void> gate;

      /// A core whose first answer from the range service waits for [gate], with two logins that have different prefixes.
      Future<CoreService> held() async {
        final slow = await start(
          MemoryArea(),
          clientFor: (_) => MockClient((request) async {
            asked.add(request.url);
            await gate.future;
            return http.Response('0000000000000000000000000000000000A:0', 200);
          }),
        );
        await slow.call('createVault', [password]);
        for (final (name, secret) in [('Orbit', 'password'), ('Docs', 'Fresh-and-unseen-4!')]) {
          await object(slow, 'saveLogin', [
            null,
            {
              'name': name,
              'username': 'sam',
              'password': secret,
              'websites': ['$name.example.com'],
            },
          ]);
        }
        await slow.call('saveReportSettings', [
          <String, Object?>{'leakCheck': true},
        ]);
        return slow;
      }

      Future<void> untilAsked() async {
        while (asked.isEmpty) {
          await Future<void>.delayed(Duration.zero);
        }
      }

      setUp(() => gate = Completer<void>());

      tearDown(() {
        if (!gate.isCompleted) gate.complete();
      });

      test('a lock ends them: nothing more is sent and what they were told is dropped', () async {
        final slow = await held();
        final done = expectLater(slow.call('securityReport'), failure(CoreFailure.locked));
        await untilAsked();
        await slow.call('lock');
        gate.complete();
        await done;
        // One of the two prefixes was asked, and the loop stopped there
        expect(asked, hasLength(1));
      });

      test('the check turned off ends them too', () async {
        final slow = await held();
        final done = slow.call('securityReport');
        await untilAsked();
        await slow.call('saveReportSettings', [
          <String, Object?>{'leakCheck': false},
        ]);
        gate.complete();
        final report = (await done)! as Map<String, Object?>;
        expect(asked, hasLength(1));
        expect(report['settings'], containsPair('leakDevice', 'unasked'));
        expect(report['leakFailed'], 0);
      });
    });

    test('a hidden password is never asked, not even as the five characters of its hash', () async {
      final id = await addLogin('Orbit', 'password');
      core.vault.passwordHides = (space, item) => item == id;
      await core.call('saveReportSettings', [
        <String, Object?>{'leakCheck': true},
      ]);
      await findings(core);
      expect(asked, isEmpty);
    });
  });

  group('the settings', () {
    test('are sealed with the vault, in one synced item the sync carries', () async {
      await core.call('saveReportSettings', [
        <String, Object?>{'listRefresh': true},
      ]);
      final item = core.vault.lists.settings.single;
      expect(item.id, localSettingsItemId(core.vault.registry.active));
      expect(item.listRefresh.value, isTrue);
      expect(item.listRefresh.changedAt, 1700000000000);
      expect(item.leakCheck.changedAt, 0);
      // Changing something else keeps the item
      await addLogin('Orbit', 'Correct-Horse-9!x');
      expect(core.vault.lists.settings.single.listRefresh.value, isTrue);
      final again = await start(MemoryArea(area.values));
      await again.call('unlock', [password]);
      expect((await object(again, 'reportSettings'))['listRefresh'], isTrue);
    });

    test('take the old local switches once, and confirm the password check on this device', () async {
      final session = core.vault.requireSession();
      await core.vault.vault.saveEncryptedValue(keyExtensionSettings, <String, Object?>{
        'breachedPasswords': true,
        'clipboardSeconds': 60,
      }, session);
      await core.vault.vault.saveEncryptedValue(keyExtensionTools, <String, Object?>{'breachRefresh': true}, session);
      await core.vault.store.flush();
      await core.call('lock');
      await core.call('unlock', [password]);
      expect(await object(core, 'reportSettings'), {
        'leakCheck': true,
        'listRefresh': true,
        'oldPasswordDays': 365,
        'leakDevice': 'confirmed',
      });
      expect(await core.vault.vault.loadEncryptedValue(keyExtensionTools, core.vault.requireSession()), isNull);
      final old = await core.vault.vault.loadEncryptedValue(keyExtensionSettings, core.vault.requireSession()) as Map<String, Object?>;
      expect(old.containsKey('breachedPasswords'), isFalse);
      expect(old['clipboardSeconds'], 60);
      expect((await object(core, 'settings')).containsKey('breachedPasswords'), isFalse);
    });

    test('keep what the account already chose over the old local switch', () async {
      await core.call('saveReportSettings', [
        <String, Object?>{'leakCheck': true},
      ]);
      await core.call('saveReportSettings', [
        <String, Object?>{'leakCheck': false},
      ]);
      final session = core.vault.requireSession();
      await core.vault.vault.saveEncryptedValue(keyExtensionSettings, <String, Object?>{'breachedPasswords': true}, session);
      await core.call('lock');
      await core.call('unlock', [password]);
      expect(await object(core, 'reportSettings'), containsPair('leakCheck', false));
    });
  });

  group('the lists', () {
    test('are not asked for until the refresh is turned on, and then once a day', () async {
      await findings(core);
      await object(core, 'breaches');
      expect(asked, isEmpty);
      await core.call('saveReportSettings', [
        <String, Object?>{'listRefresh': true},
      ]);
      await findings(core);
      final hosts = asked.map((u) => u.host).toSet();
      expect(hosts, containsAll(['haveibeenpwned.com', 'api.2fa.directory', 'passkeys-api.2fa.directory']));
      expect(asked.every((u) => u.scheme == 'https'), isTrue);
    });
  });

  group('a dismissal', () {
    test('of a finding on an item that cannot be edited stays on this device, and is never synced', () async {
      final one = await addLogin('One', 'samepass', websites: ['one.example.com']);
      final two = await addLogin('Two', 'samepass', websites: ['two.example.com']);
      core.vault.editGuard = (space, id) {
        if (id == two) throw const CoreFailure('space_notChecked');
      };
      final reused = (await findings(core, 'reused')).single;
      final before = core.vault.lists.logins.map((l) => l.toJson()).toList();
      await core.call('dismissFinding', [reused['id']]);
      expect(await findings(core, 'reused'), isEmpty);
      // The login that can be edited carries it, and the one that cannot does not
      expect(core.vault.lists.logins.firstWhere((l) => l.id == one).extra, contains('healthIgnore'));
      expect(core.vault.lists.logins.firstWhere((l) => l.id == two).toJson(), before.firstWhere((j) => j['id'] == two));
      // It is still dismissed after the vault is locked and opened again
      await core.call('lock');
      await core.call('unlock', [password]);
      expect(await findings(core, 'reused'), isEmpty);
    });

    test('is undone by restoring it: the synced entry and this device\'s own go, and stay gone after a restart', () async {
      final one = await addLogin('One', 'samepass', websites: ['one.example.com']);
      final two = await addLogin('Two', 'samepass', websites: ['two.example.com']);
      core.vault.editGuard = (space, id) {
        if (id == two) throw const CoreFailure('space_notChecked');
      };
      final id = (await findings(core, 'reused')).single['id']! as String;
      await core.call('dismissFinding', [id]);
      expect(await findings(core, 'reused'), isEmpty);
      await core.call('restoreFinding', [id]);
      expect((await findings(core, 'reused')).single['id'], id);
      expect(core.vault.lists.logins.firstWhere((l) => l.id == one).extra, isNot(contains('healthIgnore')));
      await core.call('lock');
      await core.call('unlock', [password]);
      core.vault.editGuard = (space, item) {
        if (item == two) throw const CoreFailure('space_notChecked');
      };
      expect((await findings(core, 'reused')).single['id'], id);
      // Nothing left to restore is not a failure
      await core.call('restoreFinding', [id]);
    });

    test('restoring "no two-step" clears the legacy "don\'t warn" too', () async {
      final github = await addLogin('GitHub', 'Correct-Horse-9!x', websites: ['github.com']);
      final id = (await findings(core, 'noTwoStep')).single['id']! as String;
      await core.call('dismissFinding', [id]);
      expect(core.vault.lists.logins.firstWhere((l) => l.id == github).codeWarning, isFalse);
      expect(await findings(core, 'noTwoStep'), isEmpty);
      await core.call('restoreFinding', [id]);
      expect(core.vault.lists.logins.firstWhere((l) => l.id == github).codeWarning, isNull);
      expect((await findings(core, 'noTwoStep')).single['itemIds'], [github]);
    });

    test('cannot restore a finding that is not named properly', () async {
      for (final bad in ['', 'nope', 'nope:abc', 'reused:', 'reused:@x']) {
        await expectLater(core.call('restoreFinding', [bad]), failure(CoreFailure.notFound), reason: bad);
      }
      await expectLater(core.call('restoreFinding', [7]), failure(CoreFailure.invalid));
    });

    test('brings a reused password back when another login joins the group', () async {
      await addLogin('One', 'samepass', websites: ['one.example.com']);
      await addLogin('Two', 'samepass', websites: ['two.example.com']);
      await core.call('dismissFinding', [(await findings(core, 'reused')).single['id']]);
      expect(await findings(core, 'reused'), isEmpty);
      await addLogin('Three', 'samepass', websites: ['three.example.com']);
      final back = (await findings(core, 'reused')).single;
      expect(back['itemIds'], unorderedEquals([for (final login in core.vault.lists.logins) login.id]));
    });
  });

  group('Switch to https', () {
    test('changes only the http:// addresses the report names, keeps their rules and ends the finding', () async {
      final rules = [
        const WebsiteRule('http://example.com/login', match: WebsiteMatch.startsWith),
        const WebsiteRule('http://localhost:3000'),
      ];
      final sites = websitesOf(rules);
      await core.vault.saveChanged(
        (lists) => Lists(
          logins: [
            Login(
              id: 'u1',
              name: 'Example',
              username: 'sam',
              password: 'Correct-Horse-9!x',
              websites: sites.websites,
              uris: sites.uris,
              addedAt: 1,
            ),
          ],
        ),
      );
      expect(await object(core, 'switchToHttps', ['u1']), {'changed': 1});
      final uris = core.vault.lists.logins.single.uris!;
      expect(uris.map((r) => r.uri), ['https://example.com/login', 'http://localhost:3000']);
      expect(uris.first.match, WebsiteMatch.startsWith);
      expect(await findings(core, 'unsecured'), isEmpty);
      // Nothing left to change
      expect(await object(core, 'switchToHttps', ['u1']), {'changed': 0});
      await expectLater(core.call('switchToHttps', ['nope']), failure(CoreFailure.notFound));
    });
  });

  group('the strength', () {
    test('of a login is the estimator\'s score, and a hidden password has none', () async {
      final weak = await addLogin('Weak', 'password', websites: ['weak.example.com']);
      final strong = await addLogin('Strong', 'X7#qL!z9vB2\$mQ4w', websites: ['strong.example.com']);
      final views = ((await core.call('logins'))! as List<Object?>).cast<Map<String, Object?>>();
      expect(views.firstWhere((v) => v['id'] == weak)['strength'], lessThan(3));
      expect(views.firstWhere((v) => v['id'] == strong)['strength'], 4);
    });

    test('uses what the login says of itself as words the attacker knows', () async {
      final plain = await object(core, 'passwordStrength', ['orbitcloud2026', <String>[]]);
      final known = await object(core, 'passwordStrength', [
        'orbitcloud2026',
        ['orbitcloud'],
      ]);
      expect(known['guessesLog10'] as num, lessThan(plain['guessesLog10']! as num));
    });
  });

  group('phase 2', () {
    // The clock of these tests is 2023-11-14T22:13:20Z
    Map<String, Object?> card(String id, int month, int year) => {
      'id': id,
      'name': 'Card $id',
      'expMonth': month,
      'expYear': year,
      'addedAt': 1,
    };

    Login login(String id, {String password = 'Correct-Horse-9!x', List<String>? websites, int? changedAt}) =>
        Login(id: id, name: 'Login $id', username: 'sam', password: password, websites: websites, passwordChangedAt: changedAt, addedAt: 1);

    /// Puts exactly these items in the vault (an item the report names by its id, with the dates the test wants).
    Future<void> seed({
      List<Login> logins = const [],
      List<Map<String, Object?>> cards = const [],
      List<Map<String, Object?>> identities = const [],
    }) => core.vault.saveChanged(
      (lists) => Lists(
        logins: logins,
        cards: [for (final json in cards) PaymentCard.fromJson(json)],
        identities: [for (final json in identities) Identity.fromJson(json)],
      ),
    );

    Future<Map<String, Object?>> view() => object(core, 'securityReport');

    /// A second core over a copy of the first one's storage, with a clock the test moves.
    Future<(CoreService, void Function(DateTime))> clocked() async {
      var now = DateTime.fromMillisecondsSinceEpoch(1700000000000, isUtc: true);
      final platform = fakePlatform(MemoryArea(area.values), clientFor: pwnedClient, clock: () => now);
      final other = await CoreService.start(platform, reportData());
      await other.call('unlock', [password]);
      return (other, (DateTime next) => now = next);
    }

    test('name an old password, a login with nothing to fill, and the cards and documents that are expired or about to be', () async {
      await seed(
        logins: [
          login('o1', websites: ['old.example.net'], changedAt: 1600000000000),
          login('m1', password: ''),
        ],
        cards: [card('k1', 10, 2023), card('k2', 11, 2023), card('k3', 12, 2026)],
        identities: [
          {
            'id': 'i1',
            'name': 'Sam',
            'addedAt': 1,
            'documents': [
              {'id': 'd1', 'type': 'passport', 'number': 'X1', 'expiresOn': '2024-03-01'},
            ],
          },
        ],
      );
      final report = await view();
      final all = (report['findings']! as List<Object?>).cast<Map<String, Object?>>();
      Map<String, Object?> one(String kind) => all.singleWhere((f) => f['kind'] == kind);
      expect(one('old')['itemIds'], ['o1']);
      expect((one('old')['detail']! as Map<String, Object?>)['days'], 1157);
      expect(one('missingFields')['detail'], {'password': true, 'website': true});
      expect(one('expired')['itemIds'], ['k1']);
      expect(one('expired')['context'], '2023-10-31');
      final expiring = all.where((f) => f['kind'] == 'expiring').toList();
      expect(expiring.map((f) => f['id']), unorderedEquals(['expiring:k2@2023-11-30', 'expiring:i1@2024-03-01']));
      expect(expiring.firstWhere((f) => f['itemIds'].toString() == '[i1]')['detail'], {'type': 'passport', 'days': 108});
      // k3 is far off, so it has no finding; the page is given the names of what the dated findings name
      expect(report['items'], {
        'k1': {'kind': 'card', 'name': 'Card k1'},
        'k2': {'kind': 'card', 'name': 'Card k2'},
        'i1': {'kind': 'identity', 'name': 'Sam'},
      });
      expect((report['counts']! as Map<String, Object?>)['expiring'], 2);
    });

    test('score the vault, or say there is no score yet', () async {
      expect((await view())['score'], isNull);
      await addLogin('Quiet', 'X7#qL!z9vB2\$mQ4w', websites: ['quiet.example.net']);
      expect((await view())['score'], 100);
      await addLogin('Weak', 'password', websites: ['weak.example.net']);
      final lower = (await view())['score']! as int;
      expect(lower, inInclusiveRange(0, 99));
      // A dismissed finding is not counted against the vault
      await core.call('dismissFinding', [(await findings(core, 'weak')).single['id']]);
      expect((await view())['score']! as int, greaterThan(lower));
    });

    test('are worked out again as the day goes by: a card that was expiring is expired once its month is over', () async {
      final (other, setNow) = await clocked();
      await other.vault.saveChanged((lists) => Lists(cards: [PaymentCard.fromJson(card('k2', 11, 2023))]));
      Future<List<Object?>> kinds() async => [
        for (final finding in (await object(other, 'securityReport'))['findings']! as List<Object?>)
          (finding! as Map<String, Object?>)['kind'],
      ];
      expect(await kinds(), ['expiring']);
      setNow(DateTime.utc(2023, 12, 1, 0, 30));
      expect(await kinds(), ['expired']);
    });

    test('offer the site of a password finding, built from a public hostname, and nothing for an address that is not one', () async {
      final public = await addLogin('Public', 'password', websites: ['Weak.Example.COM']);
      final local = await addLogin('Local', 'password2', websites: ['192.168.1.20']);
      final single = await addLogin('Single', 'password3', websites: ['intranet']);
      final quiet = await addLogin('Quiet', 'X7#qL!z9vB2\$mQ4w', websites: ['quiet.example.net']);
      final links = (await view())['links']! as Map<String, Object?>;
      expect(links[public], {'change': 'https://weak.example.com/.well-known/change-password', 'site': 'https://weak.example.com/'});
      expect(links.containsKey(local), isFalse);
      expect(links.containsKey(single), isFalse);
      // A login that no password finding names has none
      expect(links.containsKey(quiet), isFalse);
    });

    test('write the age at which a password is old into the synced settings, and 0 turns the finding off', () async {
      await seed(
        logins: [
          login('o1', websites: ['old.example.net'], changedAt: 1600000000000),
        ],
      );
      expect(await findings(core, 'old'), hasLength(1));
      final off = await object(core, 'saveReportSettings', [
        <String, Object?>{'oldPasswordDays': 0},
      ]);
      expect(off['oldPasswordDays'], 0);
      final stored = core.vault.lists.settings.single.oldPasswordDays;
      expect((stored.value, stored.changedAt), (0, 1700000000000));
      expect(await findings(core, 'old'), isEmpty);
      await core.call('saveReportSettings', [
        <String, Object?>{'oldPasswordDays': 3000},
      ]);
      expect(await findings(core, 'old'), isEmpty);
      await core.call('saveReportSettings', [
        <String, Object?>{'oldPasswordDays': 90},
      ]);
      expect(await findings(core, 'old'), hasLength(1));
    });

    group('a dismissal of a card, an identity or a key', () {
      test('goes in the item, is not read again for a renewed date, and is undone by restoring it', () async {
        await seed(cards: [card('k2', 11, 2023)]);
        const id = 'expiring:k2@2023-11-30';
        expect((await findings(core, 'expiring')).single['id'], id);
        await core.call('dismissFinding', [id]);
        expect(await findings(core, 'expiring'), isEmpty);
        expect(core.vault.lists.cards.single.extra['healthIgnore'], {'expiring': containsPair('context', '2023-11-30')});
        // Renewed to another month, the card alerts again
        await core.vault.saveChanged((lists) => Lists(cards: [lists.cards.single.copyWith(expMonth: 12)]));
        expect((await findings(core, 'expiring')).single['id'], 'expiring:k2@2023-12-31');
        await core.vault.saveChanged((lists) => Lists(cards: [lists.cards.single.copyWith(expMonth: 11)]));
        expect(await findings(core, 'expiring'), isEmpty);
        await core.call('restoreFinding', [id]);
        expect((await findings(core, 'expiring')).single['id'], id);
        expect(core.vault.lists.cards.single.extra, isNot(contains('healthIgnore')));
        // Nothing left to restore is not a failure
        await core.call('restoreFinding', [id]);
      });

      test('of an item that cannot be edited stays on this device, and is never synced', () async {
        await seed(cards: [card('k1', 10, 2023)]);
        void readOnly(String? space, String id) {
          if (id == 'k1') throw const CoreFailure('space_notChecked');
        }

        core.vault.editGuard = readOnly;
        final before = core.vault.lists.cards.single.toJson();
        const id = 'expired:k1@2023-10-31';
        await core.call('dismissFinding', [id]);
        expect(await findings(core, 'expired'), isEmpty);
        expect(core.vault.lists.cards.single.toJson(), before);
        await core.call('lock');
        await core.call('unlock', [password]);
        core.vault.editGuard = readOnly;
        expect(await findings(core, 'expired'), isEmpty);
        await core.call('restoreFinding', [id]);
        expect((await findings(core, 'expired')).single['id'], id);
      });

      test('of what is expiring leaves the finding that follows when it has expired', () async {
        final (other, setNow) = await clocked();
        await other.vault.saveChanged((lists) => Lists(cards: [PaymentCard.fromJson(card('k2', 11, 2023))]));
        await other.call('dismissFinding', ['expiring:k2@2023-11-30']);
        setNow(DateTime.utc(2023, 12, 1, 0, 30));
        final found = ((await object(other, 'securityReport'))['findings']! as List<Object?>).cast<Map<String, Object?>>();
        expect([for (final finding in found) finding['id']], ['expired:k2@2023-11-30']);
      });
    });

    test('a key\'s expiry day makes its finding, and the key takes the dismissal', () async {
      final made = await object(core, 'generateKey', [
        {'kind': 'ssh', 'algorithm': 'ed25519', 'name': 'deploy'},
      ]);
      await core.call('saveKey', [
        {'id': made['id'], 'expiresOn': '2023-12-01'},
      ]);
      final found = (await findings(core, 'expiring')).single;
      expect(found['itemIds'], [made['id']]);
      expect(found['detail'], {'type': 'sshKey', 'days': 17});
      expect(((await view())['items']! as Map<String, Object?>)[made['id']], {'kind': 'key', 'name': 'deploy'});
      await core.call('dismissFinding', [found['id']]);
      expect(await findings(core, 'expiring'), isEmpty);
      expect(core.vault.lists.keys.single.extra, contains('healthIgnore'));
    });

    group('a list refresh that hits logins', () {
      // The webhost breach is of 2015, and these logins were added before it
      Login hit(String id) => login(id, password: 'Correct-Horse-$id!x', websites: ['000webhost.com']);

      // A breach that only a newer list holds
      Login fresh(String id) => login(id, password: 'Correct-Horse-$id!x', websites: ['fresh-breach.example']);

      Future<int> hits([CoreService? on]) async => (await object(on ?? core, 'securityReport'))['newHits']! as int;

      Future<void> refreshOn() async {
        await core.call('saveReportSettings', [
          <String, Object?>{'listRefresh': true},
        ]);
      }

      /// The extension's data with a later breach list that also names fresh-breach.example, as a refresh would leave it.
      CoreData newerLists() {
        final list = jsonDecode(File('data/reports/breaches.json').readAsStringSync()) as Map<String, Object?>;
        final rows = [
          ...(list['rows']! as List<Object?>),
          ['Fresh', 'Fresh', 'fresh-breach.example', '2024-01-01', '2024-02-01', 1000, 1],
        ];
        final data = reportData();
        return CoreData(
          publicSuffixList: data.publicSuffixList,
          breachList: jsonEncode({...list, 'generated': '2099-01-01', 'rows': rows}),
          twoFactorList: data.twoFactorList,
          passkeyList: data.passkeyList,
          strengthData: data.strengthData,
        );
      }

      /// The same vault, as it opens once the lists in use are [newerLists].
      Future<CoreService> withNewerLists() async {
        final other = await CoreService.start(fakePlatform(MemoryArea(area.values), clientFor: pwnedClient), newerLists());
        await other.call('unlock', [password]);
        return other;
      }

      test('is told when newer lists hit a login, once, and only as a count', () async {
        await refreshOn();
        await seed(logins: [hit('c1'), fresh('f1')]);
        // The first report only keeps what it found
        expect(await hits(), 0);
        expect(await hits(), 0);
        final other = await withNewerLists();
        expect(await hits(other), 1);
        expect(await hits(other), 0);
      });

      test('is not told of a login that is imported, synced or edited onto a breached site while the lists are as they were', () async {
        await refreshOn();
        await seed(logins: [hit('c1')]);
        expect(await hits(), 0);
        await seed(logins: [hit('c1'), hit('c2')]);
        expect(await hits(), 0);
        // Edited onto a site the lists hold
        await seed(logins: [hit('c1'), hit('c2'), hit('c3')]);
        expect(await hits(), 0);
        expect(await findings(core, 'compromisedSite'), hasLength(3));
      });

      test('keeps what it found without a word when the refresh was off, and when it holds an old value', () async {
        await seed(logins: [hit('c1'), fresh('f1')]);
        expect(await hits(), 0);
        final other = await withNewerLists();
        // The refresh is off: the newer lists' hit is kept without a word
        expect(await hits(other), 0);
        await other.call('saveReportSettings', [
          <String, Object?>{'listRefresh': true},
        ]);
        expect(await hits(other), 0);
        // A value kept before the lists were noted with the ids has nothing to compare with
        await other.vault.vault.saveEncryptedValue(keyExtensionReportHits, {'ids': <String>[]}, other.vault.requireSession());
        expect(await hits(other), 0);
        expect(await hits(other), 0);
      });

      test('is not told again for a dismissal that is undone', () async {
        await refreshOn();
        await seed(logins: [hit('c1'), fresh('f1')]);
        expect(await hits(), 0);
        final other = await withNewerLists();
        const id = 'compromisedSite:f1@2024-01-01';
        expect(await hits(other), 1);
        await other.call('dismissFinding', [id]);
        expect(await hits(other), 0);
        await other.call('restoreFinding', [id]);
        expect(await hits(other), 0);
      });

      test('keeps the ids and the lists across a lock, so the worker stopping does not make them new or lose a hit', () async {
        await refreshOn();
        await seed(logins: [hit('c1'), fresh('f1')]);
        expect(await hits(), 0);
        await core.call('lock');
        await core.call('unlock', [password]);
        expect(await hits(), 0);
        final other = await withNewerLists();
        expect(await hits(other), 1);
      });
    });
  });
}
