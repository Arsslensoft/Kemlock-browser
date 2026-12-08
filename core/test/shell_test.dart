// What the shell asks of the vault: a new password, the PIN's wrap, a passkey's label and note, and the longer auto-lock times
// (docs/plans/add-browser-shell.md), over the core with a fake browser.
import 'dart:convert';

import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';
const next = 'a much better password for this';

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

Future<Map<String, Object?>> object(CoreService core, String method, [List<Object?> args = const []]) async =>
    (await core.call(method, args))! as Map<String, Object?>;

void main() {
  late MemoryArea area;
  late CoreService core;

  setUp(() async {
    area = MemoryArea();
    core = await startCore(area);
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
  });

  group('a new vault password', () {
    test('opens the vault, and the old password opens nothing', () async {
      await core.call('changePassword', [password, next]);
      await core.call('lock');
      expect(await object(core, 'unlock', [password]), containsPair('ok', false));
      expect(await object(core, 'unlock', [next]), containsPair('ok', true));
      expect(await core.call('logins'), hasLength(1));
    });

    test('is refused for a wrong current password, which is counted, and changes nothing', () async {
      await expectLater(core.call('changePassword', ['wrong password entirely', next]), failure('wrongPassword'));
      expect((await object(core, 'state'))['wrongPasswords'], 1);
      await core.call('lock');
      expect(await object(core, 'unlock', [password]), containsPair('ok', true));
    });

    test('is refused when it is too short, and when the vault is locked', () async {
      await expectLater(core.call('changePassword', [password, 'short one']), failure(CoreFailure.invalid));
      await core.call('lock');
      await expectLater(core.call('changePassword', [password, next]), failure(CoreFailure.locked));
    });

    test('keeps the PIN wrap and the sealed session opening the vault', () async {
      final blob = (await core.call('makePin', [password, '246810']))! as String;
      final session = (await core.call('exportSession'))! as String;
      await core.call('changePassword', [password, next]);
      await core.call('lock');
      expect(await object(core, 'unlockWithPin', ['246810', blob]), containsPair('ok', true));
      await core.call('lock');
      final again = await startCore(MemoryArea(area.values));
      expect(await again.call('restoreSession', [session]), isTrue);
    });
  });

  group('the PIN', () {
    test('opens the locked vault with the right PIN only', () async {
      final blob = (await core.call('makePin', [password, '246810']))! as String;
      await core.call('lock');
      expect(await object(core, 'unlockWithPin', ['1357', blob]), {'ok': false});
      expect((await object(core, 'state'))['unlocked'], isFalse);
      expect(await object(core, 'unlockWithPin', ['246810', blob]), {'ok': true});
      expect(await core.call('logins'), hasLength(1));
    });

    test('is made only once the password is right, and is not a PIN of fewer than six characters', () async {
      await expectLater(core.call('makePin', ['wrong password entirely', '246810']), failure('wrongPassword'));
      await expectLater(core.call('makePin', [password, '12345']), failure(CoreFailure.invalid));
      await expectLater(core.call('makePin', [password, '1' * 65]), failure(CoreFailure.invalid));
    });

    test('is a wrap that holds no clear key and differs each time', () async {
      final first = (await core.call('makePin', [password, '246810']))! as String;
      final second = (await core.call('makePin', [password, '246810']))! as String;
      expect(first, isNot(second));
      final json = jsonDecode(first) as Map<String, Object?>;
      expect(json.keys, containsAll(['v', 'salt', 'sealed']));
      expect(json.keys, isNot(contains('sk')));
    });

    test('refuses a wrap that is not one', () async {
      await core.call('lock');
      await expectLater(core.call('unlockWithPin', ['246810', 'nope']), failure(CoreFailure.invalid));
      await expectLater(core.call('unlockWithPin', ['246810', '{"v":2}']), failure(CoreFailure.invalid));
      await expectLater(core.call('unlockWithPin', ['246810', '{"v":1,"salt":"%%","sealed":"x"}']), failure(CoreFailure.invalid));
    });

    test('does not open a vault that was removed', () async {
      final blob = (await core.call('makePin', [password, '246810']))! as String;
      await core.call('removeVault');
      await expectLater(core.call('unlockWithPin', ['246810', blob]), failure(CoreFailure.noVault));
    });

    test('says a wrap of keys the vault no longer has is stale', () async {
      final blob = jsonDecode((await core.call('makePin', [password, '246810']))! as String) as Map<String, Object?>;
      // Another vault, made after this one was removed, has other keys
      await core.call('removeVault');
      final other = await startCore(MemoryArea());
      await other.call('createVault', [password]);
      await other.call('lock');
      final active = other.vault.registry.active;
      expect(await object(other, 'unlockWithPin', ['246810', jsonEncode(blob)]), {'ok': false, 'reason': 'stale'});
      // The vault that wasn't opened is not left as the active one
      expect(other.vault.registry.active, active);
    });
  });

  group('a passkey', () {
    Future<String> made() async {
      final result = await object(core, 'createPasskey', [
        {
          'rp': {'id': 'orbit.test', 'name': 'Orbit'},
          'user': {'id': 'dXNlci0x', 'name': 'sam@orbit.test'},
          'challenge': 'a2VtbG9jay1maXh0dXJlLWNoYWxsZW5nZQ',
          'pubKeyCredParams': [
            {'type': 'public-key', 'alg': -7},
          ],
        },
        'https://app.orbit.test',
      ]);
      return result['passkeyId']! as String;
    }

    test('takes a label and a note, and a blank one takes them away again', () async {
      final id = await made();
      final view = await object(core, 'updatePasskey', [
        id,
        {'label': 'Work Orbit', 'note': 'Recovery is on the fridge'},
      ]);
      expect(view, containsPair('label', 'Work Orbit'));
      expect(view, containsPair('name', 'Work Orbit'));
      final listed = ((await core.call('passkeys'))! as List<Object?>).cast<Map<String, Object?>>();
      expect(listed.single, containsPair('note', 'Recovery is on the fridge'));
      final cleared = await object(core, 'updatePasskey', [
        id,
        {'label': '', 'note': null},
      ]);
      expect(cleared.containsKey('label'), isFalse);
      expect(cleared.containsKey('note'), isFalse);
      expect(cleared['name'], 'Orbit');
    });

    test('keeps what a patch does not name, and never changes the key or the site', () async {
      final id = await made();
      await core.call('updatePasskey', [
        id,
        {'label': 'First', 'note': 'Kept'},
      ]);
      final view = await object(core, 'updatePasskey', [
        id,
        {'label': 'Second'},
      ]);
      expect(view, containsPair('note', 'Kept'));
      expect(view, containsPair('rpId', 'orbit.test'));
      expect(view.containsKey('privateKey'), isFalse);
    });

    test('is refused for a passkey the vault does not have, and for a label that is not text', () async {
      await expectLater(core.call('updatePasskey', ['nope', <String, Object?>{}]), failure(CoreFailure.notFound));
      final id = await made();
      await expectLater(
        core.call('updatePasskey', [
          id,
          {'label': 3},
        ]),
        failure(CoreFailure.invalid),
      );
    });
  });

  group('the auto-lock times', () {
    test('take the longer ones, "when the browser restarts" (0) and "never" (-1), and no other', () async {
      for (final minutes in [240, 480, 0, -1, 15]) {
        // "Never" keeps the vault's key on this device, so turning it on asks for the password
        final saved = await object(core, 'saveSettings', [
          {'autoLockMinutes': minutes},
          if (minutes == -1) password,
        ]);
        expect(saved['autoLockMinutes'], minutes);
      }
      final kept = await object(core, 'saveSettings', [
        {'autoLockMinutes': 7},
      ]);
      expect(kept['autoLockMinutes'], 15);
    });
  });
}
