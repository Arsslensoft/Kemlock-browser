// The account's credentials, keys and the email breach lookup over a fake server (lib/src/account/credentials.dart, webauthn.dart,
// breach.dart): the pieces that need no OPAQUE exchange. The server is a `MockClient` that answers by `METHOD path`.
import 'dart:convert';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:kemlock_core/core/ids.dart';
import 'package:kemlock_core/crypto/account/keys.dart';
import 'package:kemlock_core/crypto/account/kx1.dart';
import 'package:kemlock_core/crypto/account/sig1.dart';
import 'package:kemlock_core/features/sync/kemlock/km_account.dart';
import 'package:kemlock_core/features/sync/kemlock/km_api.dart';
import 'package:kemlock_core/features/sync/kemlock/km_session.dart';
import 'package:kemlock_extension_core/src/account/account_context.dart';
import 'package:kemlock_extension_core/src/account/breach.dart';
import 'package:kemlock_extension_core/src/account/credentials.dart';
import 'package:kemlock_extension_core/src/account/webauthn.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/platform.dart' show NewCredential, PasskeyCreator;
import 'package:test/test.dart';

final _server = Uri.parse('https://km.example');

http.Response _json(Object? body, [int status = 200]) =>
    http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});

Matcher _failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

Future<AccountContext> _context(http.Client client) async {
  final kx1 = await Kx1.generate();
  final sig1 = await Sig1.generate();
  final account = KmAccount(
    accountId: newUuid(),
    keyVersion: 1,
    rootKey: newRootKey(),
    kx1PrivateKey: kx1.privateKey,
    sig1PrivateKey: sig1.privateKey,
    kx1PublicKey: kx1.publicKey,
    sig1PublicKey: sig1.publicKey,
  );
  final later = DateTime.now().add(const Duration(days: 1)).millisecondsSinceEpoch;
  final session = KmSession(
    userId: account.accountId,
    deviceId: newUuid(),
    tokens: KmTokens(access: 'access', refresh: 'refresh', accessExpiresAt: later, refreshExpiresAt: later),
  );
  final connection = KmConnection(api: KmApi(client), server: _server, session: session, save: (_) async {});
  return AccountContext(connection: connection, account: account);
}

/// A client that answers by `METHOD path` and remembers the bodies it was sent.
class _Routes {
  final routes = <String, http.Response Function(http.Request request)>{};
  final bodies = <String, Object?>{};

  late final client = MockClient((request) async {
    final key = '${request.method} ${request.url.path}';
    if (request.body.isNotEmpty) bodies[key] = jsonDecode(request.body);
    final route = routes[key];
    return route == null ? http.Response('{"title":"not found"}', 404, headers: {'content-type': 'application/json'}) : route(request);
  });
}

/// A creator that only counts the times it is asked, and says the person dismissed the prompt.
class _CountingCreator implements PasskeyCreator {
  int asked = 0;

  @override
  Future<NewCredential?> create(Map<String, Object?> options, Uri server, {required bool prf}) async {
    asked += 1;
    return null;
  }
}

void main() {
  group('the addresses of a vault', () {
    test('are the usernames that look like email addresses, lower case, once each, sorted', () {
      expect(emailsOf(['Zed@Example.com', 'plain-name', ' amy@example.org ', 'zed@example.com', null, 'a b@example.com', 'x@y']), [
        'amy@example.org',
        'zed@example.com',
      ]);
    });

    test('are at most $maxVaultEmails', () {
      final many = [for (var i = 0; i < 80; i++) 'user${i.toString().padLeft(2, '0')}@example.com'];
      expect(emailsOf(many), hasLength(maxVaultEmails));
      expect(emailsOf(many).first, 'user00@example.com');
    });
  });

  group('the token of a mailed link', () {
    test('is the token of a link, in its query or its fragment, or the text itself', () {
      expect(emailTokenOf('https://km.example/account/email?token=abc12345XYZ'), 'abc12345XYZ');
      expect(emailTokenOf('https://km.example/#/confirm?token=abc%2Fdef&x=1'), 'abc/def');
      expect(emailTokenOf('  abc12345XYZ  '), 'abc12345XYZ');
    });

    test('is none for what holds no token', () {
      expect(emailTokenOf(''), isNull);
      expect(emailTokenOf('   '), isNull);
      expect(emailTokenOf('https://km.example/account/email'), isNull);
      expect(emailTokenOf('https://km.example/?token='), isNull);
      expect(emailTokenOf('short'), isNull);
      expect(emailTokenOf('has spaces in it, not a token'), isNull);
    });
  });

  group('the email breach lookup', () {
    test('offers the account address, and the vault addresses only when the operator allows them', () async {
      final server = _Routes();
      var vaultEmails = true;
      server.routes['GET /kem/v1/reports/config'] = (_) => _json({
        'breachedAccount': {'enabled': true, 'vaultEmails': vaultEmails, 'proofRequired': true, 'proven': false},
      });
      final c = await _context(server.client);
      expect(await breachConfig(c, 'Me@Example.com', ['me@example.com', 'work@example.org', 'nope']), {
        'enabled': true,
        'vaultEmails': true,
        'proofRequired': true,
        'proven': false,
        'accountEmail': 'Me@Example.com',
        'emails': ['work@example.org'],
      });
      vaultEmails = false;
      final config = await breachConfig(c, 'me@example.com', ['work@example.org']) as Map<String, Object?>;
      expect(config['emails'], isEmpty);
    });

    test('is off when the server says nothing of it', () async {
      final server = _Routes();
      server.routes['GET /kem/v1/reports/config'] = (_) => _json(<String, Object?>{});
      final c = await _context(server.client);
      final config = await breachConfig(c, 'me@example.com', const []) as Map<String, Object?>;
      expect(config['enabled'], false);
    });

    test('keeps the six fields of each breach, and sends the address trimmed', () async {
      final server = _Routes();
      server.routes['POST /kem/v1/reports/breached-account'] = (_) => _json({
        'breaches': [
          {
            'name': 'Orbit',
            'title': 'Orbit Cloud',
            'domain': 'orbit.example',
            'breachDate': '2021-03-04',
            'dataClasses': ['Email addresses', 7, 'Passwords'],
            'isVerified': true,
            'description': 'dropped',
          },
          'not a breach',
        ],
      });
      final c = await _context(server.client);
      expect(await breachCheck(c, ' me@example.com '), {
        'breaches': [
          {
            'name': 'Orbit',
            'title': 'Orbit Cloud',
            'domain': 'orbit.example',
            'breachDate': '2021-03-04',
            'dataClasses': ['Email addresses', 'Passwords'],
            'isVerified': true,
          },
        ],
      });
      expect(server.bodies['POST /kem/v1/reports/breached-account'], {'email': 'me@example.com'});
    });

    test('words the refusals by their status', () async {
      final server = _Routes();
      final c = await _context(server.client);
      const refusals = {503: 'breachOff', 502: 'breachUnavailable', 403: 'emailNotAllowed', 409: 'emailProofRequired'};
      for (final MapEntry(key: status, value: code) in refusals.entries) {
        server.routes['POST /kem/v1/reports/breached-account'] = (_) => _json({'title': 'no'}, status);
        await expectLater(breachCheck(c, 'me@example.com'), _failure(code));
      }
      server.routes['POST /kem/v1/reports/breached-account'] = (_) => _json({'title': 'slow down'}, 429);
      await expectLater(breachCheck(c, 'me@example.com'), _failure('rateLimited'));
    });

    test('mails a code and takes it, and says when the server cannot mail', () async {
      final server = _Routes();
      server.routes['POST /kem/v1/reports/email-proof/start'] = (_) => http.Response('', 204);
      server.routes['POST /kem/v1/reports/email-proof/finish'] = (_) => http.Response('', 204);
      final c = await _context(server.client);
      expect(await breachProofStart(c), isEmpty);
      expect(await breachProofFinish(c, ' 246810 '), isEmpty);
      expect(server.bodies['POST /kem/v1/reports/email-proof/finish'], {'code': '246810'});
      server.routes['POST /kem/v1/reports/email-proof/start'] = (_) => _json({'type': 'urn:kemlock:problem:no-mail'}, 409);
      await expectLater(breachProofStart(c), _failure('noMail'));
    });
  });

  group('the security keys and passkeys', () {
    test('are listed, a key with its slot and name, a passkey with whether it opens the vault', () async {
      final server = _Routes();
      final c = await _context(server.client);
      server.routes['GET /kem/v1/account/two-factor/webauthn'] = (_) => _json({
        'keys': [
          {'id': 1, 'name': 'YubiKey', 'extra': true},
          {'id': 'bad', 'name': 'ignored'},
        ],
      });
      server.routes['GET /kem/v1/account/passkeys'] = (_) => _json({
        'passkeys': [
          {'id': 'p1', 'name': 'Laptop', 'prf': true, 'createdAt': '2026-01-01T00:00:00Z'},
          {'id': 'p2', 'name': 'Phone'},
        ],
      });
      expect(await securityKeyList(c), {
        'keys': [
          {'id': 1, 'name': 'YubiKey'},
        ],
      });
      expect(await passkeyList(c), {
        'passkeys': [
          {'id': 'p1', 'name': 'Laptop', 'prf': true, 'createdAt': '2026-01-01T00:00:00Z', 'lastUsedAt': null},
          {'id': 'p2', 'name': 'Phone', 'prf': false, 'createdAt': null, 'lastUsedAt': null},
        ],
      });
    });

    test('are removed only on a fresh proof, and a key only from slots 1 to 5', () async {
      final server = _Routes();
      server.routes['DELETE /kem/v1/account/two-factor/webauthn/2'] = (_) => _json({'keys': <Object?>[]});
      server.routes['DELETE /kem/v1/account/two-factor/totp'] = (_) => http.Response('', 204);
      final c = await _context(server.client);
      await expectLater(securityKeyRemove(c, 0, code: '111111'), _failure('invalid'));
      await expectLater(securityKeyRemove(c, 6, code: '111111'), _failure('invalid'));
      await expectLater(securityKeyRemove(c, 2), _failure('proofNeeded'));
      await expectLater(securityKeyRemove(c, 2, code: '  '), _failure('proofNeeded'));
      expect(await securityKeyRemove(c, 2, code: ' 111111 '), {'keys': <Object?>[]});
      expect(server.bodies['DELETE /kem/v1/account/two-factor/webauthn/2'], {'proof': '111111'});
      await expectLater(totpOff(c), _failure('proofNeeded'));
      await totpOff(c, code: '222222');
      expect(server.bodies['DELETE /kem/v1/account/two-factor/totp'], {'proof': '222222'});
    });

    test('take their fresh proof before the person is asked to make a credential', () async {
      final server = _Routes();
      var options = 0;
      server.routes['POST /kem/v1/account/two-factor/webauthn'] = (_) {
        options += 1;
        return _json({'options': <String, Object?>{}});
      };
      server.routes['POST /kem/v1/account/passkeys/options'] = (_) {
        options += 1;
        return _json({'options': <String, Object?>{}});
      };
      final creator = _CountingCreator();
      final c = await _context(server.client);
      // The profile the password proof starts from is not there, so the proof fails
      await expectLater(securityKeyAdd(c, creator, 'Key', password: 'a password'), throwsA(anything));
      await expectLater(passkeyAdd(c, creator, 'Key', password: 'a password'), throwsA(anything));
      expect(creator.asked, 0);
      expect(options, 0);
    });

    test('are not made when the browser gives no page that makes them', () async {
      final server = _Routes();
      final c = await _context(server.client);
      await expectLater(securityKeyAdd(c, null, 'Key'), _failure('unavailable'));
      await expectLater(passkeyAdd(c, null, 'Key'), _failure('unavailable'));
    });
  });
}
