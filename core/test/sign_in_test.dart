// A sign-in to Klavidor Server, up to where it needs a server that answers: what it may touch before it is done.
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:kemlock_core/core/ids.dart';
import 'package:kemlock_core/crypto/account/argon2id.dart';
import 'package:kemlock_core/crypto/account/encoding.dart';
import 'package:kemlock_core/crypto/account/kx1.dart';
import 'package:kemlock_core/crypto/account/sig1.dart';
import 'package:kemlock_core/crypto/account/sig2.dart';
import 'package:kemlock_core/crypto/opaque/opaque2_client.dart' show opaque2ServerKeySigningInput;
import 'package:kemlock_core/features/sync/kemlock/km_session.dart' show keyKemlockSession;
import 'package:kemlock_core/features/sync/kemlock/km_signin.dart' show KmSignInIssue;
import 'package:kemlock_extension_core/src/account/account_context.dart' show maskedFingerprint;
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/platform.dart' show CoreData, CorePlatform;
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:kemlock_extension_core/src/sync_service.dart';
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';

/// A server whose sign-in key is signed by [identity], with the signature spoiled.
Future<http.Client> spoiledServer(({Uint8List publicKey, Uint8List privateKey}) identity) async {
  final kx1 = await Kx1.generate();
  final signature = await Sig2.sign(
    identity.privateKey,
    opaque2ServerKeySigningInput(3, kx1.publicKey),
    context: SignContext.opaque2ServerKey,
  );
  signature[0] ^= 0xff;
  final answers = <String, Object?>{
    '/config': {
      'server': 'kemlock-server',
      'apiVersions': ['v1'],
      'serverId': newUuid(),
      'domain': 'example.com',
      'version': '1.0.0',
      'features': const <String>[],
      'setup': 'complete',
      'opaque2IdentityKey': b64urlEncode(identity.publicKey),
    },
    '/auth/methods': {
      'methods': ['password'],
    },
    '/auth/prelogin': {
      'authProtocolVersion': 2,
      'secretKeyVersion': 0,
      'opaqueEpoch': 3,
      'kdf': {'memoryKib': 65536, 'iterations': 3, 'parallelism': 1, 'salt': b64urlEncode(Uint8List(Argon2idSettings.saltLength))},
      'serverKx1Public': b64urlEncode(kx1.publicKey),
      'serverKx1Sig': b64urlEncode(signature),
    },
  };
  return MockClient((request) async {
    for (final MapEntry(:key, :value) in answers.entries) {
      if (request.url.path.endsWith(key)) return http.Response(jsonEncode(value), 200, headers: {'content-type': 'application/json'});
    }
    return http.Response('not found', 404);
  });
}

/// The provider's page, which says yes: the trip ends with a code, at the address the core knows (`js/host.dart` turns the
/// extension's own into it).
class YesBrowserAuth extends FakeBrowserAuth {
  @override
  Future<Uri?> authenticate(Uri url, {required String state}) async =>
      Uri(scheme: 'kemlock', host: 'sso', queryParameters: {'code': 'once', 'state': state});
}

/// A server that signs [address] in by SSO and answers no approval request, which it keeps the address of.
({http.Client client, List<Object?> asked}) ssoServer(String? address) {
  final asked = <Object?>[];
  final answers = <String, Object? Function(Map<String, Object?> body)>{
    '/config': (_) => {
      'server': 'kemlock-server',
      'apiVersions': ['v1'],
      'serverId': newUuid(),
      'domain': 'example.com',
      'version': '1.0.0',
      'features': const <String>['account-keys'],
      'setup': 'complete',
    },
    '/auth/methods': (_) => {
      'methods': ['sso'],
    },
    '/auth/sso/start': (_) => {'authorizationUrl': 'https://id.example.com/authorize', 'providerName': 'Example'},
    '/auth/sso/finish': (_) => {
      'status': 'signed_in',
      'tokens': {
        'accessToken': 'access',
        'expiresIn': 600,
        'refreshToken': 'refresh',
        'refreshExpiresIn': 86400,
        'userId': '3f1c2a9e-5b7d-4c1e-8a2b-9d4e6f708192',
        'deviceId': '6a0c9a52-5b7d-4c1e-8a2b-9d4e6f708192',
      },
    },
    '/account/profile': (_) => address == null ? null : {'email': address, 'hasPassword': false},
    '/auth/device/request': (body) {
      asked.add(body['email']);
      return null;
    },
  };
  final client = MockClient((request) async {
    final answer = answers.entries.where((entry) => request.url.path.endsWith(entry.key)).firstOrNull;
    final body = answer?.value(request.body.isEmpty ? const {} : jsonDecode(request.body) as Map<String, Object?>);
    return http.Response(jsonEncode(body ?? {'title': 'no'}), body == null ? 500 : 200, headers: {'content-type': 'application/json'});
  });
  return (client: client, asked: asked);
}

void main() {
  test('a bad signature is not called a changed server, and a changed key is', () async {
    final identity = await Sig2.generate();
    final client = await spoiledServer(identity);
    final core = await CoreService.start(fakePlatform(MemoryArea(), clientFor: (_) => client), CoreData(publicSuffixList: smallSuffixList));
    await core.call('createVault', [password]);
    const input = {'server': 'https://kemlock.example.com', 'email': 'sam@example.com', 'password': password};

    Future<Object?> problem() async => ((await core.call('signInKemlock', [input]))! as Map<String, Object?>)['problem'];
    expect(await problem(), 'downgrade');

    // Held to another key than the server now shows
    final old = await Sig2.generate();
    await core.sync.kemlockPins().pinOpaque2ServerKey(Uri.parse('https://kemlock.example.com'), old.publicKey);
    expect(await problem(), 'serverIdentity');
  });

  test('a sign-in that goes nowhere leaves the key of the working session', () async {
    final core = await startCore(MemoryArea());
    await core.call('createVault', [password]);
    final keys = core.vault.platform.deviceKeys as FakeDeviceKeys;
    final tag = deviceKeyTags(core.vault.registry.active).first;
    final inUse = await keys.create(tag);
    await SealedValues(core.vault.vault, core.vault.session!).save(keyKemlockSession, {
      'userId': '3f1c2a9e-5b7d-4c1e-8a2b-9d4e6f708192',
      'deviceId': '6a0c9a52-5b7d-4c1e-8a2b-9d4e6f708192',
      'tokens': <String, Object?>{},
      'deviceKey': {'protection': 'browser', 'tag': tag},
    });
    // The server answers 404 to everything: the sign-in fails once its key is made
    await core.call('signInKemlock', [
      {'server': 'https://kemlock.example.com', 'email': 'sam@example.com', 'password': password},
    ]);
    expect(keys.keys[tag], same(inUse));
  });

  group('after SSO, another device is asked to approve', () {
    Future<List<Object?>> askedFor({String? typed, String? address}) async {
      final server = ssoServer(address);
      final fake = fakePlatform(MemoryArea(), clientFor: (_) => server.client);
      final core = await CoreService.start(
        CorePlatform(
          storage: fake.storage,
          clientFor: fake.clientFor,
          deviceKeys: fake.deviceKeys,
          browserAuth: YesBrowserAuth(),
          ssoRedirect: Uri.parse('https://kemlockid.chromiumapp.org/'),
          browser: fake.browser,
          sessionKey: fake.sessionKey,
          version: fake.version,
          clock: fake.clock,
        ),
        CoreData(publicSuffixList: smallSuffixList, wordList: File('data/eff_large_wordlist.txt').readAsStringSync()),
      );
      await core.call('createVault', [password]);
      await core.call('signInKemlockSso', [
        {'server': 'https://kemlock.example.com', 'email': ?typed},
      ]);
      return server.asked;
    }

    test('for the account that signed in, when no address was typed', () async {
      expect(await askedFor(address: 'ada@example.com'), ['ada@example.com']);
    });

    test('for the account that signed in, when another address was typed', () async {
      expect(await askedFor(typed: 'sam@example.com', address: 'ada@example.com'), ['ada@example.com']);
    });

    test('for the address that was typed, when the server gives none', () async {
      expect(await askedFor(typed: 'sam@example.com'), ['sam@example.com']);
    });

    test('for nobody, when there is no address at all', () async {
      expect(await askedFor(), isEmpty);
    });
  });

  group('what a refusal is called', () {
    /// A server that ends SSO with [status] and [body], and refuses every second step.
    Future<CoreService> core(int status, Map<String, Object?> body) async {
      final signedIn = ssoServer('ada@example.com').client;
      final client = MockClient((request) async {
        final path = request.url.path;
        if (path.endsWith('/auth/sso/finish')) {
          return http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});
        }
        if (path.endsWith('/auth/two-factor')) {
          return http.Response(
            jsonEncode({'type': 'urn:kemlock:problem:unauthorized'}),
            401,
            headers: {'content-type': 'application/json'},
          );
        }
        return http.Response.fromStream(await signedIn.send(http.Request(request.method, request.url)..body = request.body));
      });
      final fake = fakePlatform(MemoryArea(), clientFor: (_) => client);
      final core = await CoreService.start(
        CorePlatform(
          storage: fake.storage,
          clientFor: fake.clientFor,
          deviceKeys: fake.deviceKeys,
          browserAuth: YesBrowserAuth(),
          ssoRedirect: Uri.parse('https://kemlockid.chromiumapp.org/'),
          browser: fake.browser,
          sessionKey: fake.sessionKey,
          version: fake.version,
          clock: fake.clock,
        ),
        CoreData(publicSuffixList: smallSuffixList),
      );
      await core.call('createVault', [password]);
      return core;
    }

    Future<Map<String, Object?>> signIn(CoreService core) async =>
        (await core.call('signInKemlockSso', [
              {'server': 'https://kemlock.example.com'},
            ]))!
            as Map<String, Object?>;

    test('the reason the server names, not a wrong password', () async {
      final step = await signIn(await core(403, {'type': 'urn:kemlock:problem:account-disabled'}));
      expect(step, {'step': 'error', 'problem': 'accountDisabled'});
      expect((await signIn(await core(403, {'type': 'urn:kemlock:problem:sso-no-account'})))['problem'], 'ssoNoAccount');
    });

    test('a wrong code, not a session that ended', () async {
      final service = await core(200, {
        'status': 'two_factor_required',
        'challenge': 'sealed',
        'methods': ['totp'],
      });
      expect((await signIn(service))['step'], 'second');
      final step = await service.call('answerStep', [
        {'step': 'second', 'method': 'authenticator', 'code': '000000', 'remember': false},
      ]);
      expect(step, {'step': 'error', 'problem': 'wrongCode'});
    });

    test('something both languages have words for, whatever stops a sign-in', () {
      for (final language in ['en', 'fr']) {
        final words = {
          for (final part in ['app/$language', 'parts/account.$language', 'parts/signin.$language'])
            ...jsonDecode(File('../locales/$part.json').readAsStringSync()) as Map<String, Object?>,
        };
        for (final problem in [for (final issue in KmSignInIssue.values) issue.name, 'wrongCode', 'rateLimited']) {
          expect(words, contains('sync_problem_$problem'), reason: language);
        }
      }
    });
  });

  test('the groups of a fingerprint that are asked for are left out of what the page is given', () {
    const fingerprint = '11111 22222 33333 44444 55555 66666 77777 88888 99999 00000 12345 67890';
    expect(maskedFingerprint(fingerprint, [1, 12]), '..... 22222 33333 44444 55555 66666 77777 88888 99999 00000 12345 .....');
    expect(maskedFingerprint(fingerprint, [4, 9]), '11111 22222 33333 ..... 55555 66666 77777 88888 ..... 00000 12345 67890');
  });
}
