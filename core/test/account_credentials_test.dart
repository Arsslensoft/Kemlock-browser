// The account's credentials, keys and the email breach lookup over a fake server (lib/src/account/credentials.dart, webauthn.dart,
// breach.dart): the pieces that need no OPAQUE exchange. The server is a `MockClient` that answers by `METHOD path`.
import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:kemlock_core/core/ids.dart';
import 'package:kemlock_core/crypto/account/argon2id.dart';
import 'package:kemlock_core/crypto/account/encoding.dart';
import 'package:kemlock_core/crypto/account/keys.dart';
import 'package:kemlock_core/crypto/account/kx1.dart';
import 'package:kemlock_core/crypto/account/sig1.dart';
import 'package:kemlock_core/crypto/account/sig2.dart';
import 'package:kemlock_core/crypto/opaque/opaque2_client.dart' show opaque2ServerKeySigningInput;
import 'package:kemlock_core/crypto/opaque/opaque_client.dart' show OpaqueException, OpaqueFailure;
import 'package:kemlock_core/features/sync/kemlock/km_account.dart';
import 'package:kemlock_core/features/sync/kemlock/km_api.dart';
import 'package:kemlock_core/features/sync/kemlock/km_auth_api.dart' show KmPasskeyOptions;
import 'package:kemlock_core/features/sync/kemlock/km_passkey.dart' show KmPasskeyAsserter, KmPasskeyAssertion;
import 'package:kemlock_core/features/sync/kemlock/km_session.dart';
import 'package:kemlock_core/features/sync/kemlock/km_signin.dart' show KmOpaque2, KmSignInError, KmSignInIssue;
import 'package:kemlock_extension_core/src/account/account_context.dart';
import 'package:kemlock_extension_core/src/account/breach.dart';
import 'package:kemlock_extension_core/src/account/credentials.dart';
import 'package:kemlock_extension_core/src/account/two_step.dart';
import 'package:kemlock_extension_core/src/account/webauthn.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/platform.dart' show NewCredential, PasskeyCreator;
import 'package:test/test.dart';

final _server = Uri.parse('https://km.example');

http.Response _json(Object? body, [int status = 200]) =>
    http.Response(jsonEncode(body), status, headers: {'content-type': 'application/json'});

Matcher _failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

Future<AccountContext> _context(http.Client client, {KmPasskeyAsserter? passkeys}) async {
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
  return AccountContext(connection: connection, account: account, passkeys: passkeys);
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

/// A creator that makes an attestation (and no PRF output), and counts the times it is asked.
class _MakingCreator implements PasskeyCreator {
  int asked = 0;

  @override
  Future<NewCredential?> create(Map<String, Object?> options, Uri server, {required bool prf}) async {
    asked += 1;
    return (
      credential: <String, Object?>{
        'id': 'cred-1',
        'rawId': 'AAEC',
        'type': 'public-key',
        'response': {'attestationObject': 'YXR0', 'clientDataJSON': 'Y2xp'},
      },
      prfOutput: null,
    );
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

  group('the profile', () {
    test('says whether the master password can be the fresh proof from here: protocol 1 or 2 and no Secret Key', () async {
      final server = _Routes();
      server.routes['GET /kem/v1/account/profile'] = (_) => _json({'email': 'me@example.com', 'hasPassword': true});
      final c = await _context(server.client);
      const cases = {
        <String, Object?>{'authProtocolVersion': 1, 'secretKeyVersion': 0}: true,
        <String, Object?>{}: true,
        <String, Object?>{'authProtocolVersion': 2, 'secretKeyVersion': 0}: true,
        <String, Object?>{'authProtocolVersion': 3, 'secretKeyVersion': 0}: false,
        <String, Object?>{'authProtocolVersion': 1, 'secretKeyVersion': 1}: false,
        <String, Object?>{'authProtocolVersion': 2, 'secretKeyVersion': 1}: false,
        <String, Object?>{'authProtocolVersion': 1, 'secretKeyVersion': 2}: false,
      };
      for (final MapEntry(key: prelogin, value: proves) in cases.entries) {
        server.routes['POST /kem/v1/auth/prelogin'] = (_) => _json(prelogin);
        final view = await profileView(c) as Map<String, Object?>;
        expect(view['passwordProof'], proves, reason: '$prelogin');
        expect(view['hasPassword'], isTrue);
        expect(view['webauthnProof'], isFalse);
      }
      expect(server.bodies['POST /kem/v1/auth/prelogin'], {'email': 'me@example.com'});
    });

    test('leaves the password offered when the server can not say, as the call itself then says why', () async {
      final server = _Routes();
      server.routes['GET /kem/v1/account/profile'] = (_) => _json({'email': 'me@example.com'});
      final c = await _context(server.client);

      expect((await profileView(c) as Map<String, Object?>)['passwordProof'], isTrue);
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

    test('take their fresh proof after the credential is made, since a login state is short-lived', () async {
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
      final creator = _MakingCreator();
      final c = await _context(server.client);
      // The profile the password proof starts from is not there, so the proof fails, and only after the credential was made
      await expectLater(securityKeyAdd(c, creator, 'Key', password: 'a password'), throwsA(anything));
      await expectLater(passkeyAdd(c, creator, 'Key', password: 'a password'), throwsA(anything));
      expect(options, 2);
      expect(creator.asked, 2);
      expect(server.bodies.keys.where((key) => key.contains('confirm') || key == 'POST /kem/v1/account/passkeys'), isEmpty);
    });

    test('are stored with the code proof, a key on the confirm route and a passkey on its own', () async {
      final server = _Routes();
      server.routes['POST /kem/v1/account/two-factor/webauthn'] = (_) => _json({'options': <String, Object?>{}});
      server.routes['POST /kem/v1/account/two-factor/webauthn/confirm'] = (_) => _json({
        'enabled': true,
        'keys': [
          {'id': 1, 'name': 'Key'},
        ],
      });
      server.routes['POST /kem/v1/account/passkeys/options'] = (_) => _json({'options': <String, Object?>{}});
      server.routes['POST /kem/v1/account/passkeys'] = (_) => _json({'id': 'p1', 'name': 'Laptop', 'prf': false}, 201);
      final c = await _context(server.client);

      await securityKeyAdd(c, _MakingCreator(), ' Key ', code: ' 123456 ');
      final key = server.bodies['POST /kem/v1/account/two-factor/webauthn/confirm']! as Map<String, Object?>;
      expect(key['name'], 'Key');
      expect(key['proof'], '123456');

      await passkeyAdd(c, _MakingCreator(), 'Laptop', code: '654321');
      final passkey = server.bodies['POST /kem/v1/account/passkeys']! as Map<String, Object?>;
      expect(passkey['proof'], '654321');
      expect(passkey.containsKey('prf'), isFalse);
    });

    test('are sent with no proof when none was given, which the server answers in its own words', () async {
      final server = _Routes();
      server.routes['POST /kem/v1/account/passkeys/options'] = (_) => _json({'options': <String, Object?>{}});
      server.routes['POST /kem/v1/account/passkeys'] = (_) => _json({'detail': 'a fresh proof is needed to add a sign-in method'}, 400);
      final c = await _context(server.client);

      await expectLater(
        passkeyAdd(c, _MakingCreator(), 'Laptop'),
        throwsA(isA<CoreFailure>().having((e) => e.toString(), 'text', contains('a fresh proof is needed'))),
      );
      expect((server.bodies['POST /kem/v1/account/passkeys']! as Map<String, Object?>).containsKey('proof'), isFalse);
    });

    test('a passkey is removed with its fresh proof in the body, and not without one', () async {
      final server = _Routes();
      const id = '77777777-7777-4777-8777-777777777777';
      server.routes['DELETE /kem/v1/account/passkeys/$id'] = (_) => http.Response('', 204);
      final c = await _context(server.client);

      await expectLater(passkeyRemove(c, id), _failure('proofNeeded'));
      await expectLater(passkeyRemove(c, id, code: '  '), _failure('proofNeeded'));
      expect(server.bodies, isEmpty, reason: 'nothing is sent without a proof');
      await passkeyRemove(c, id, code: ' 111111 ');
      expect(server.bodies['DELETE /kem/v1/account/passkeys/$id'], {'proof': '111111'});
      await expectLater(passkeyRemove(c, '../x', code: '1'), throwsA(anything));
    });

    test('a request that carries the password proved again is not run again after a 401', () async {
      final server = _Routes();
      var asked = 0;
      server.routes['POST /kem/v1/account/passkeys'] = (_) {
        asked += 1;
        return _json({'title': 'no'}, 401);
      };
      final c = await _context(server.client);

      await expectLater(
        c.call(
          'POST',
          '/account/passkeys',
          body: {
            'proof': {
              'password': {'loginState': 'LS', 'finalization': 'Zmlu'},
            },
          },
        ),
        throwsA(isA<KmError>()),
      );
      expect(asked, 1, reason: 'its login state is spent: no token renewal and second try');
    });

    test('are not made when the browser gives no page that makes them', () async {
      final server = _Routes();
      final c = await _context(server.client);
      await expectLater(securityKeyAdd(c, null, 'Key'), _failure('unavailable'));
      await expectLater(passkeyAdd(c, null, 'Key'), _failure('unavailable'));
    });
  });

  group('protocol 2 password proof', () {
    Future<Uint8List> cheapArgon2(Uint8List password, Uint8List salt, Argon2idSettings settings) async => Uint8List(32);

    Future<({Uint8List identityPublic, Map<String, Object?> prelogin, Map<String, Object?> config})> signedPrelogin({
      bool tamperSig = false,
    }) async {
      final identity = await Sig2.generate();
      final kx1 = await Kx1.generate();
      final sig = await Sig2.sign(
        identity.privateKey,
        opaque2ServerKeySigningInput(3, kx1.publicKey),
        context: SignContext.opaque2ServerKey,
      );
      if (tamperSig) sig[0] ^= 0xff;
      return (
        identityPublic: identity.publicKey,
        config: <String, Object?>{
          'server': 'kemlock-server',
          'apiVersions': ['v1'],
          'serverId': newUuid(),
          'domain': 'km.example',
          'version': '1.0.0',
          'features': const <String>[],
          'setup': 'complete',
          'opaque2IdentityKey': b64urlEncode(identity.publicKey),
        },
        prelogin: <String, Object?>{
          'authProtocolVersion': 2,
          'secretKeyVersion': 0,
          'opaqueEpoch': 3,
          'kdf': {
            'memoryKib': 65536,
            'iterations': 3,
            'parallelism': 1,
            'salt': b64urlEncode(Uint8List(Argon2idSettings.saltLength)),
          },
          'serverKx1Public': b64urlEncode(kx1.publicKey),
          'serverKx1Sig': b64urlEncode(sig),
        },
      );
    }

    test('proves the master password over /kem/v2/auth/login/start after verifying the server key', () async {
      final server = _Routes();
      final data = await signedPrelogin();
      server.routes['GET /kem/v1/account/profile'] = (_) => _json({'email': 'me@example.com', 'authProtocolVersion': 2});
      server.routes['GET /kem/v1/config'] = (_) => _json(data.config);
      server.routes['POST /kem/v1/auth/prelogin'] = (_) => _json(data.prelogin);
      server.routes['POST /kem/v2/auth/login/start'] = (_) => _json({
        'loginState': 'state-v2',
        'response': b64urlEncode(Uint8List.fromList([4, 5, 6])),
      });
      final fakeOpaque2 = _FakeOpaque2(finalization: Uint8List.fromList([7, 8, 9]));
      final c = await _context(server.client);

      final proof = await freshProof(c, password: 'my password', argon2: cheapArgon2, opaque2: fakeOpaque2);
      expect(proof, {
        'password': {'loginState': 'state-v2', 'finalization': b64urlEncode(Uint8List.fromList([7, 8, 9]))},
      });
      expect(fakeOpaque2.seenEpoch, 3);
      expect(server.bodies['POST /kem/v2/auth/login/start'], {
        'email': 'me@example.com',
        'request': b64urlEncode(Uint8List.fromList([1, 2, 3])),
      });
    });

    test('refuses an unverified opaque2 server key before running Argon2id or sending login start', () async {
      final server = _Routes();
      final data = await signedPrelogin(tamperSig: true);
      server.routes['GET /kem/v1/config'] = (_) => _json(data.config);
      server.routes['POST /kem/v1/auth/prelogin'] = (_) => _json(data.prelogin);
      var kdfRan = false;
      final c = await _context(server.client);

      await expectLater(
        passwordProof(
          c,
          'me@example.com',
          'my password',
          argon2: (pw, salt, settings) async {
            kdfRan = true;
            return Uint8List(32);
          },
          opaque2: _FakeOpaque2(),
        ),
        _failure(CoreFailure.failed),
      );
      expect(kdfRan, isFalse);
      expect(server.bodies.containsKey('POST /kem/v2/auth/login/start'), isFalse);
    });

    test('maps opaque2 authentication failure to wrongPassword', () async {
      final server = _Routes();
      final data = await signedPrelogin();
      server.routes['GET /kem/v1/config'] = (_) => _json(data.config);
      server.routes['POST /kem/v1/auth/prelogin'] = (_) => _json(data.prelogin);
      server.routes['POST /kem/v2/auth/login/start'] = (_) => _json({
        'loginState': 'state-v2',
        'response': b64urlEncode(Uint8List.fromList([4, 5, 6])),
      });
      final c = await _context(server.client);

      await expectLater(
        passwordProof(c, 'me@example.com', 'wrong', argon2: cheapArgon2, opaque2: _FakeOpaque2(failAuth: true)),
        _failure('wrongPassword'),
      );
    });

    test('refuses prelogin protocol downgrade or secret-key stripping before Argon2id runs', () async {
      final server = _Routes();
      var kdfRan = false;
      Future<Uint8List> spyArgon2(Uint8List pw, Uint8List salt, Argon2idSettings settings) async {
        kdfRan = true;
        return Uint8List(32);
      }

      // Authenticated profile says protocol 2, unauthenticated prelogin attempts downgrade to protocol 1
      server.routes['GET /kem/v1/account/profile'] = (_) =>
          _json({'email': 'me@example.com', 'authProtocolVersion': 2, 'secretKeyVersion': 0});
      server.routes['POST /kem/v1/auth/prelogin'] = (_) => _json({
        'authProtocolVersion': 1,
        'secretKeyVersion': 0,
        'kdf': {
          'memoryKib': 65536,
          'iterations': 3,
          'parallelism': 1,
          'salt': b64urlEncode(Uint8List(Argon2idSettings.saltLength)),
        },
      });
      final c = await _context(server.client);

      await expectLater(freshProof(c, password: 'my password', argon2: spyArgon2), _failure(CoreFailure.failed));
      await expectLater(
        deleteAccount(c, typed: 'me@example.com', password: 'my password', argon2: spyArgon2),
        _failure(CoreFailure.failed),
      );
      expect(kdfRan, isFalse);
      expect(server.bodies.containsKey('POST /kem/v1/auth/opaque/start'), isFalse);

      // Authenticated profile says account has a Secret Key, unauthenticated prelogin claims secretKeyVersion 0
      server.routes['GET /kem/v1/account/profile'] = (_) =>
          _json({'email': 'me@example.com', 'authProtocolVersion': 2, 'secretKeyVersion': 1});
      await expectLater(freshProof(c, password: 'my password', argon2: spyArgon2), _failure('passwordProtocol'));
      await expectLater(
        deleteAccount(c, typed: 'me@example.com', password: 'my password', argon2: spyArgon2),
        _failure('passwordProtocol'),
      );
      expect(kdfRan, isFalse);
    });
  });

  group('webauthn fresh proof', () {
    Map<String, Object?> proofOptionsResponse({String rpId = 'km.example'}) => {
      'options': {
        'publicKey': {
          'challenge': b64urlEncode(Uint8List.fromList([1, 2, 3, 4])),
          'rpId': rpId,
          'allowCredentials': [
            {'type': 'public-key', 'id': b64urlEncode(Uint8List.fromList([9, 8, 7]))},
          ],
          'userVerification': 'required',
        },
      },
    };

    test('fetches proof options, asserts via passkeys, wipes prfOutput, and sends {"webauthn": ...}', () async {
      final server = _Routes();
      server.routes['POST /kem/v1/account/two-factor/proof/webauthn/options'] = (_) => _json(proofOptionsResponse());
      server.routes['DELETE /kem/v1/account/two-factor/totp'] = (_) => http.Response('', 204);
      server.routes['DELETE /kem/v1/account/two-factor/email'] = (_) => http.Response('', 204);
      server.routes['DELETE /kem/v1/account/two-factor/webauthn/1'] = (_) => _json({'keys': <Object?>[]});
      const passkeyId = '77777777-7777-4777-8777-777777777777';
      server.routes['DELETE /kem/v1/account/passkeys/$passkeyId'] = (_) => http.Response('', 204);
      final prfBytes = Uint8List.fromList(List.filled(32, 0xaa));
      final asserter = _FakeAsserter(prfOutput: prfBytes);
      final c = await _context(server.client, passkeys: asserter);

      await totpOff(c, webauthn: true);
      expect(prfBytes.every((b) => b == 0), isTrue, reason: 'any PRF output must be wiped');
      final sentTotp = server.bodies['DELETE /kem/v1/account/two-factor/totp']! as Map<String, Object?>;
      expect(sentTotp['proof'], {
        'webauthn': {
          'id': b64urlEncode(Uint8List.fromList([9, 8, 7])),
          'rawId': b64urlEncode(Uint8List.fromList([9, 8, 7])),
          'type': 'public-key',
          'response': {
            'authenticatorData': b64urlEncode(Uint8List.fromList([11, 12])),
            'clientDataJSON': b64urlEncode(Uint8List.fromList([13, 14])),
            'signature': b64urlEncode(Uint8List.fromList([15, 16])),
            'userHandle': null,
          },
          'clientExtensionResults': <String, Object?>{},
        },
      });
      expect(asserter.lastOptions?.sealedChallenge, '');
      expect(asserter.lastOptions?.rpId, 'km.example');

      await emailOff(c, null, webauthn: true);
      expect((server.bodies['DELETE /kem/v1/account/two-factor/email']! as Map<String, Object?>)['proof'], isA<Map<String, Object?>>());
      await securityKeyRemove(c, 1, webauthn: true);
      expect(
        (server.bodies['DELETE /kem/v1/account/two-factor/webauthn/1']! as Map<String, Object?>)['proof'],
        isA<Map<String, Object?>>(),
      );
      await passkeyRemove(c, passkeyId, webauthn: true);
      expect(
        (server.bodies['DELETE /kem/v1/account/passkeys/$passkeyId']! as Map<String, Object?>)['proof'],
        isA<Map<String, Object?>>(),
      );
    });

    test('fails cleanly when unavailable, no key exists (404), rpId mismatches, or cancelled', () async {
      final server = _Routes();
      final noPasskeys = await _context(server.client);
      await expectLater(freshProof(noPasskeys, webauthn: true), _failure('unavailable'));

      final c = await _context(server.client, passkeys: _FakeAsserter());
      // 404 from options -> proofNeeded
      await expectLater(freshProof(c, webauthn: true), _failure('proofNeeded'));

      // Disallowed rpId -> failed before asserter is called
      server.routes['POST /kem/v1/account/two-factor/proof/webauthn/options'] = (_) => _json(proofOptionsResponse(rpId: 'evil.example'));
      await expectLater(freshProof(c, webauthn: true), _failure(CoreFailure.failed));

      // Cancelled by user -> cancelled
      server.routes['POST /kem/v1/account/two-factor/proof/webauthn/options'] = (_) => _json(proofOptionsResponse());
      final cancelled = await _context(server.client, passkeys: _FakeAsserter(cancel: true));
      await expectLater(freshProof(cancelled, webauthn: true), _failure('cancelled'));
    });
  });
}

class _FakeOpaque2 implements KmOpaque2 {
  _FakeOpaque2({Uint8List? finalization, this.failAuth = false}) : _finalization = finalization ?? Uint8List.fromList([7, 8, 9]);

  final Uint8List _finalization;
  final bool failAuth;
  int? seenEpoch;

  @override
  Future<({Uint8List request, Object state})> start(
    Uint8List authSecret, {
    required Uint8List credentialId,
    required int epoch,
    required Uint8List serverKx1Public,
  }) async {
    seenEpoch = epoch;
    return (request: Uint8List.fromList([1, 2, 3]), state: Object());
  }

  @override
  Future<({Uint8List finalization, Uint8List exportKey})> finish(Object state, Uint8List authSecret, Uint8List response) async {
    if (failAuth) throw const OpaqueException(OpaqueFailure.authentication, 'bad password');
    return (finalization: Uint8List.fromList(_finalization), exportKey: Uint8List(32));
  }

  @override
  Future<({Uint8List request, Object state})> registerStart(
    Uint8List authSecret, {
    required Uint8List credentialId,
    required int epoch,
    required Uint8List serverKx1Public,
  }) => throw UnimplementedError();

  @override
  Future<({Uint8List upload, Uint8List exportKey})> registerFinish(Object state, Uint8List authSecret, Uint8List response) =>
      throw UnimplementedError();
}

class _FakeAsserter implements KmPasskeyAsserter {
  _FakeAsserter({this.prfOutput, this.cancel = false});

  final Uint8List? prfOutput;
  final bool cancel;
  KmPasskeyOptions? lastOptions;

  @override
  Future<KmPasskeyAssertion> assertion(KmPasskeyOptions options, Uint8List prfInput, Uri server) async {
    lastOptions = options;
    if (cancel) throw const KmSignInError(KmSignInIssue.cancelled);
    return KmPasskeyAssertion(
      credentialId: Uint8List.fromList([9, 8, 7]),
      authenticatorData: Uint8List.fromList([11, 12]),
      clientData: Uint8List.fromList([13, 14]),
      signature: Uint8List.fromList([15, 16]),
      prfOutput: prfOutput,
    );
  }
}
