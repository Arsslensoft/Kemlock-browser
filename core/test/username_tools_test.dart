// The username generator over a fake browser: the settings (a token goes in and never comes out), the kinds of username, an alias made
// by a fake service for each forwarder, and the history that keeps what was made.
import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/platform.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';
const token = 'tok-SECRET-123';
const words = '11111\talpha\n11112\tbravo\n11113\tcharlie\n';

Future<Map<String, Object?>> object(CoreService core, String method, [List<Object?> args = const []]) async =>
    (await core.call(method, args))! as Map<String, Object?>;

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

void main() {
  late MemoryArea area;
  late List<http.Request> requests;
  late http.Response Function(http.Request request) answer;
  late CoreService core;

  Future<CoreService> start() => CoreService.start(
    fakePlatform(
      area,
      clientFor: (_) => MockClient((request) async {
        requests.add(request);
        return answer(request);
      }),
    ),
    const CoreData(publicSuffixList: smallSuffixList, wordList: words),
  );

  setUp(() async {
    area = MemoryArea();
    requests = [];
    answer = (_) => http.Response('{}', 500);
    core = await start();
    await core.call('createVault', [password]);
  });

  test('needs the vault open', () async {
    await core.call('lock');
    for (final method in ['usernameSettings', 'generateUsername']) {
      await expectLater(core.call(method), failure(CoreFailure.locked), reason: method);
    }
  });

  group('settings', () {
    test('start as a random word with nothing set', () async {
      final settings = await object(core, 'usernameSettings');
      expect(settings['type'], 'word');
      expect(settings['forwarder'], isNull);
      expect((settings['forwarders']! as Map<String, Object?>).keys, [
        'simplelogin',
        'addy',
        'relay',
        'duckduckgo',
        'fastmail',
        'forwardemail',
      ]);
      expect(((settings['forwarders']! as Map<String, Object?>)['relay']! as Map<String, Object?>)['hasToken'], false);
    });

    test('keep a change, and the other settings with it', () async {
      await core.call('saveUsernameSettings', [
        {'type': 'plus', 'baseEmail': ' me@example.com ', 'capitalise': true},
      ]);
      final saved = await object(core, 'saveUsernameSettings', [
        {'catchAllDomain': 'catch.example.org'},
      ]);
      expect(saved['type'], 'plus');
      expect(saved['baseEmail'], 'me@example.com');
      expect(saved['capitalise'], true);
      expect(saved['catchAllDomain'], 'catch.example.org');
    });

    test('take a token in and never give it back, and an empty token takes it away', () async {
      final saved = await object(core, 'saveUsernameSettings', [
        {
          'forwarder': 'relay',
          'forwarders': {
            'relay': {'token': token},
            'addy': {'domain': 'me.dev', 'baseUrl': 'https://addy.me.dev'},
          },
        },
      ]);
      expect(jsonEncode(saved), isNot(contains(token)));
      final forwarders = saved['forwarders']! as Map<String, Object?>;
      expect((forwarders['relay']! as Map<String, Object?>)['hasToken'], true);
      expect(forwarders['addy'], {'hasToken': false, 'baseUrl': 'https://addy.me.dev', 'domain': 'me.dev'});
      expect(jsonEncode(await object(core, 'usernameSettings')), isNot(contains(token)));

      // A change that names no token keeps it
      await core.call('saveUsernameSettings', [
        {
          'forwarders': {
            'relay': {'domain': 'x.dev'},
          },
        },
      ]);
      final held = await core.vault.usernameSettings();
      expect(held.forwarderSettings(held.forwarder!).token, token);

      final cleared = await object(core, 'saveUsernameSettings', [
        {
          'forwarders': {
            'relay': {'token': ''},
          },
        },
      ]);
      expect(((cleared['forwarders']! as Map<String, Object?>)['relay']! as Map<String, Object?>)['hasToken'], false);
    });

    test('are sealed in the vault, per vault, and read again after a restart', () async {
      await core.call('saveUsernameSettings', [
        {
          'type': 'forwarded',
          'forwarder': 'fastmail',
          'forwarders': {
            'fastmail': {'token': token},
          },
        },
      ]);
      // The token is in no stored value in clear
      for (final value in area.values.values) {
        expect(jsonEncode(value), isNot(contains(token)));
      }
      final again = await start();
      await again.call('unlock', [password]);
      final held = await again.vault.usernameSettings();
      expect(held.forwarderSettings(held.forwarder!).token, token);
      expect((await object(again, 'usernameSettings'))['type'], 'forwarded');
    });

    test('refuse what is not a setting', () async {
      for (final patch in <Map<String, Object?>>[
        {'type': 'nope'},
        {'type': 7},
        {'capitalise': 'yes'},
        {'baseEmail': 'x' * 400},
        {'forwarder': 'nope'},
        {'forwarders': 'x'},
        {
          'forwarders': {'nope': {}},
        },
        {
          'forwarders': {'relay': 'x'},
        },
        {
          'forwarders': {
            'relay': {'token': 3},
          },
        },
      ]) {
        await expectLater(core.call('saveUsernameSettings', [patch]), failure(CoreFailure.invalid), reason: '$patch');
      }
    });
  });

  group('generating', () {
    test('a random word from the list, a plus address and a catch-all address', () async {
      expect(['alpha', 'bravo', 'charlie'], contains((await object(core, 'generateUsername'))['value']));
      await core.call('saveUsernameSettings', [
        {'type': 'plus', 'baseEmail': 'me@example.com'},
      ]);
      expect((await object(core, 'generateUsername'))['value'], matches(RegExp(r'^me\+[a-z0-9]{8}@example\.com$')));
      await core.call('saveUsernameSettings', [
        {'type': 'catchall', 'catchAllDomain': 'catch.example.org'},
      ]);
      expect((await object(core, 'generateUsername'))['value'], matches(RegExp(r'^[a-z0-9]{8}@catch\.example\.org$')));
      expect(requests, isEmpty);
    });

    test('says in a code what is missing', () async {
      await core.call('saveUsernameSettings', [
        {'type': 'plus'},
      ]);
      await expectLater(core.call('generateUsername'), failure('username_noBaseAddress'));
      await core.call('saveUsernameSettings', [
        {'baseEmail': 'nope'},
      ]);
      await expectLater(core.call('generateUsername'), failure('username_badBaseAddress'));
      await core.call('saveUsernameSettings', [
        {'type': 'forwarded'},
      ]);
      await expectLater(core.call('generateUsername'), failure('forwarder_notConfigured'));
    });

    test('an alias from the chosen service, for the website, kept under Recently generated at once', () async {
      answer = (request) => http.Response(jsonEncode({'full_address': 'abc123@mozmail.com'}), 201);
      await core.call('saveUsernameSettings', [
        {
          'type': 'forwarded',
          'forwarder': 'relay',
          'forwarders': {
            'relay': {'token': token},
          },
        },
      ]);

      final made = await object(core, 'generateUsername', [
        {'website': 'https://www.shop.example.com/login'},
      ]);

      expect(made, {'value': 'abc123@mozmail.com', 'via': 'Firefox Relay'});
      final request = requests.single;
      expect(request.url.toString(), 'https://relay.firefox.com/api/v1/relayaddresses/');
      expect(request.headers['Authorization'], 'Token $token');
      expect(jsonDecode(request.body), containsPair('generated_for', 'shop.example.com'));
      final recent = (await core.call('recentPasswords'))! as List<Object?>;
      expect(recent.single, {
        'value': 'abc123@mozmail.com',
        'at': 1700000000000,
        'site': 'shop.example.com',
        'kind': 'username',
        'via': 'Firefox Relay',
      });
    });

    test('says in a code why a service refused, and leaves the token out of it', () async {
      answer = (request) => http.Response(jsonEncode({'error': 'Wrong key $token'}), 401);
      await core.call('saveUsernameSettings', [
        {
          'type': 'forwarded',
          'forwarder': 'simplelogin',
          'forwarders': {
            'simplelogin': {'token': token},
          },
        },
      ]);
      Object? caught;
      try {
        await core.call('generateUsername', [<String, Object?>{}]);
      } catch (error) {
        caught = error;
      }
      expect(caught, isA<CoreFailure>().having((e) => e.code, 'code', 'forwarder_invalidToken'));
      expect('$caught', isNot(contains(token)));
      expect(await core.call('recentPasswords'), isEmpty);
    });

    test('closes the client it made', () async {
      var closed = false;
      core = await CoreService.start(
        fakePlatform(area, clientFor: (_) => _Closing(() => closed = true)),
        const CoreData(publicSuffixList: smallSuffixList, wordList: words),
      );
      await core.call('unlock', [password]);
      await core.call('saveUsernameSettings', [
        {
          'type': 'forwarded',
          'forwarder': 'duckduckgo',
          'forwarders': {
            'duckduckgo': {'token': token},
          },
        },
      ]);
      await expectLater(core.call('generateUsername'), failure('forwarder_network'));
      expect(closed, isTrue);
    });
  });

  group('the history', () {
    test('keeps a username with its kind, apart from a password of the same text', () async {
      await core.call('addRecentPassword', [
        {'value': 'same', 'at': 1700000000000},
      ]);
      await core.call('addRecentPassword', [
        {'value': 'same', 'at': 1700000000001, 'kind': 'username', 'site': 'shop.com'},
      ]);
      expect(await core.call('recentPasswords'), [
        {'value': 'same', 'at': 1700000000001, 'site': 'shop.com', 'kind': 'username'},
        {'value': 'same', 'at': 1700000000000},
      ]);
    });

    test('keeps a username when a login holds the same text as a password, and a username for 90 days', () async {
      await core.call('addRecentPassword', [
        {'value': 'same', 'at': 1700000000000, 'kind': 'username'},
      ]);
      await core.call('saveLogin', [
        null,
        {
          'name': 'Orbit',
          'username': 'sam',
          'password': 'same',
          'websites': ['orbit-cloud.com'],
        },
      ]);
      expect((await core.call('recentPasswords'))! as List<Object?>, hasLength(1));
      // 60 days later it is still there
      final later = await CoreService.start(
        fakePlatform(area, clock: () => DateTime.fromMillisecondsSinceEpoch(1700000000000 + 60 * 86400000, isUtc: true)),
        const CoreData(publicSuffixList: smallSuffixList, wordList: words),
      );
      await later.call('unlock', [password]);
      expect((await later.call('recentPasswords'))! as List<Object?>, hasLength(1));
    });
  });
}

/// A client that fails every request and says when it is closed.
class _Closing extends http.BaseClient {
  _Closing(this.onClose);

  final void Function() onClose;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async => throw http.ClientException('down', request.url);

  @override
  void close() => onClose();
}
