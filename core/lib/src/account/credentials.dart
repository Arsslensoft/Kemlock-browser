// The account's sign-in credentials (crates/kemlock-api-kem/src/routes/profile.rs and account.rs, and the web vault's
// `features/account/profileModel.ts`, `reauth.ts`): changing the master password, changing the sign-in address, and erasing the
// account. Each takes the password again as a fresh OPAQUE login (the last two messages of it), and a change makes the OPAQUE record
// again under the new password (or the new address, which OPAQUE binds the record to) and wraps the open root key under it; the root
// key itself does not change, so nothing else in the vault is touched. The password goes nowhere but into the key derivation.
//
// Only an account on the first OPAQUE protocol with no secret key can be re-keyed from here, as the web vault does: the web vault
// registers `opaque1` with the default key settings and the server refuses a downgrade, so for any other account the calls stop
// with `passwordProtocol` before anything is sent.
import 'dart:typed_data';

import 'package:kemlock_core/crypto/account/argon2id.dart';
import 'package:kemlock_core/crypto/account/encoding.dart';
import 'package:kemlock_core/crypto/account/kx1.dart';
import 'package:kemlock_core/crypto/account/password_wrap.dart';
import 'package:kemlock_core/crypto/account/prf_wrap.dart' show prfEvalInput;
import 'package:kemlock_core/crypto/account/sig2.dart';
import 'package:kemlock_core/crypto/bytes.dart';
import 'package:kemlock_core/crypto/opaque/opaque2_client.dart' show Opaque2LoginState, opaque2CredentialId, verifyOpaque2ServerKey;
import 'package:kemlock_core/crypto/opaque/opaque_client.dart' show OpaqueException, OpaqueFailure, OpaqueLoginState;
import 'package:kemlock_core/features/sync/kemlock/km_auth_api.dart';
import 'package:kemlock_core/features/sync/kemlock/km_fresh_proof.dart';
import 'package:kemlock_core/features/sync/kemlock/km_passkey.dart';
import 'package:kemlock_core/features/sync/kemlock/km_session.dart';
import 'package:kemlock_core/features/sync/kemlock/km_signin.dart';

import '../failure.dart';
import 'account_context.dart';

const _credentialsRoute = '/account/credentials/start';
const _webauthnProofOptionsRoute = '/account/two-factor/proof/webauthn/options';

/// What `GET /account/profile` says, as the pages read it.
Future<Object?> profileView(AccountContext c) async {
  final profile = objectOf(await c.call('GET', '/account/profile'), 'a profile');
  final profileProtocol = profile['authProtocolVersion'];
  final profileSecretKey = profile['secretKeyVersion'];
  final expectedProtocol = profileProtocol is int ? profileProtocol : 1;
  final profileAllows = (expectedProtocol == 1 || expectedProtocol == 2) && (profileSecretKey == null || profileSecretKey == 0);
  return {
    'email': textOf(profile['email']) ?? '',
    'name': textOf(profile['name']),
    'sso': profile['sso'] == true,
    'hasPassword': profile['hasPassword'] != false,
    'passwordProof': profileAllows && await _passwordProves(c, textOf(profile['email']), expectedProtocol: expectedProtocol),
    'webauthnProof': c.passkeys != null,
    'pendingEmail': textOf(profile['pendingEmail']),
    'twoStep': profile['twoStep'] == true,
    'mail': profile['mail'] == true,
  };
}

/// Whether the master password can be the fresh proof from here: the core makes it as a fresh OPAQUE login (protocol 1 or 2) with no
/// Secret Key (`passwordProof`), and refuses any other account with `passwordProtocol`, so those are asked a code or a key instead.
/// Answers true when the server can't say (the call itself then says why).
Future<bool> _passwordProves(AccountContext c, String? email, {int expectedProtocol = 1}) async {
  if (email == null || email.isEmpty) return true;
  try {
    final prelogin = await KmAuthApi(c.api, clock: c.clock).prelogin(c.server, email);
    return prelogin.authProtocolVersion >= expectedProtocol &&
        (prelogin.authProtocolVersion == 1 || prelogin.authProtocolVersion == 2) &&
        prelogin.secretKeyVersion == 0;
  } on Object {
    return true;
  }
}

/// The address the server holds for the account now (a change of address leaves the one the session was opened with behind).
Future<({String email, bool hasPassword, bool sso, int authProtocolVersion, int secretKeyVersion})> _profile(AccountContext c) async {
  final profile = objectOf(await c.call('GET', '/account/profile'), 'a profile');
  final email = textOf(profile['email']);
  if (email == null || email.isEmpty) throw const CoreFailure(CoreFailure.failed, 'a profile with no address');
  final protocol = profile['authProtocolVersion'];
  final secretKey = profile['secretKeyVersion'];
  return (
    email: email,
    hasPassword: profile['hasPassword'] != false,
    sso: profile['sso'] == true,
    authProtocolVersion: protocol is int ? protocol : 1,
    secretKeyVersion: secretKey is int ? secretKey : 0,
  );
}

/// Verifies the server's `opaque2` `kx1` key and epoch from [prelogin] under its `sig2` identity key before any password-derived bytes
/// leave the browser, matching `KmAccountChanges._verifiedServerKey`.
Future<({int epoch, Uint8List kx1Public})> _verifiedServerKey(
  AccountContext c,
  KmPrelogin prelogin, {
  Uint8List? pinnedOpaque2ServerKey,
}) async {
  CoreFailure refuse(String why) => CoreFailure(CoreFailure.failed, why);
  final key = prelogin.serverKx1Public;
  final signature = prelogin.serverKx1Sig;
  if (key == null || signature == null || key.length != Kx1.publicKeyLength || signature.length != Sig2.signatureLength) {
    throw refuse('missing or malformed opaque2 server key in prelogin');
  }
  final advertised = (await c.api.config(c.server)).opaque2IdentityKey;
  if (pinnedOpaque2ServerKey != null && advertised != null && !constantTimeEquals(pinnedOpaque2ServerKey, advertised)) {
    throw refuse('opaque2 server identity key changed');
  }
  final identity = pinnedOpaque2ServerKey ?? advertised;
  if (identity == null || identity.length != Sig2.publicKeyLength) {
    throw refuse('missing opaque2 server sig2 identity key');
  }
  final ok = await verifyOpaque2ServerKey(
    epoch: prelogin.opaqueEpoch,
    serverKx1Public: key,
    signature: signature,
    identityPublicKey: identity,
  );
  if (!ok) throw refuse('opaque2 serverKx1Sig verification failed');
  return (epoch: prelogin.opaqueEpoch, kx1Public: key);
}

/// Protocol 2 (`opaque2`) fresh password proof over `/kem/v2/auth/login/start`, matching `KmAccountChanges._proveOpaque2`.
Future<Map<String, Object?>> _proveOpaque2(
  KmAuthApi auth,
  Uri server,
  String email,
  Uint8List authSecret,
  ({int epoch, Uint8List kx1Public}) serverKey, {
  required KmOpaque2 opaque2,
}) async {
  final started = await opaque2.start(
    authSecret,
    credentialId: opaque2CredentialId(email),
    epoch: serverKey.epoch,
    serverKx1Public: serverKey.kx1Public,
  );
  try {
    final first = await auth.opaque2LoginStart(server, email, started.request);
    final ({Uint8List finalization, Uint8List exportKey}) finished;
    try {
      finished = await opaque2.finish(started.state, authSecret, first.response);
    } on OpaqueException catch (error) {
      if (error.failure == OpaqueFailure.authentication) throw const CoreFailure('wrongPassword');
      throw const CoreFailure('passwordProtocol');
    }
    wipe(finished.exportKey);
    return {'loginState': first.loginState, 'finalization': b64urlEncode(finished.finalization)};
  } finally {
    final state = started.state;
    if (state is Opaque2LoginState) state.dispose();
  }
}

/// The password again, as a fresh OPAQUE login for [email]: the master key from the server's key settings, followed by protocol 1
/// (`/auth/opaque/start`) or protocol 2 (`/kem/v2/auth/login/start`, verifying the server's `kx1` key before Argon2id runs). A wrong
/// password fails here, in the client, as at sign-in (`wrongPassword`). The export key the login makes is wiped.
Future<Map<String, Object?>> passwordProof(
  AccountContext c,
  String email,
  String password, {
  Argon2idRunner argon2 = isolateArgon2id,
  KmOpaque? opaque,
  KmOpaque2? opaque2,
  Uint8List? pinnedOpaque2ServerKey,
  bool allowProtocol2 = true,
  int expectedProtocol = 1,
}) async {
  if (password.isEmpty) throw const CoreFailure('proofNeeded');
  if (expectedProtocol != 1 && (!allowProtocol2 || expectedProtocol != 2)) {
    throw const CoreFailure('passwordProtocol');
  }
  final auth = KmAuthApi(c.api, clock: c.clock);
  final prelogin = await auth.prelogin(c.server, email);
  final protocol = prelogin.authProtocolVersion;
  if (protocol < expectedProtocol) {
    throw CoreFailure(CoreFailure.failed, 'prelogin downgraded authProtocolVersion from $expectedProtocol to $protocol');
  }
  if ((protocol != 1 && (!allowProtocol2 || protocol != 2)) || prelogin.secretKeyVersion != 0) {
    throw const CoreFailure('passwordProtocol');
  }
  final serverKey = protocol == 2
      ? await _verifiedServerKey(c, prelogin, pinnedOpaque2ServerKey: pinnedOpaque2ServerKey ?? c.pinnedOpaque2ServerKey)
      : null;
  final settings = prelogin.settings;
  final salt = prelogin.salt;
  if (settings == null || salt == null) throw const CoreFailure('noPassword');
  checkArgon2Bounds(settings, salt);
  final masterKey = await deriveMasterKey(password, salt, settings: settings, runner: argon2);
  try {
    if (serverKey != null) {
      return await _proveOpaque2(auth, c.server, email, masterKey, serverKey, opaque2: opaque2 ?? const Opaque2KmOpaque2());
    }
    final protocol1 = opaque ?? OpaqueKmOpaque();
    final started = protocol1.start(masterKey);
    try {
      final first = await auth.opaqueStart(c.server, email, started.request);
      final ({Uint8List finalization, Uint8List exportKey}) finished;
      try {
        finished = protocol1.finish(started.state, first.response);
      } on OpaqueException catch (error) {
        if (error.failure == OpaqueFailure.authentication) throw const CoreFailure('wrongPassword');
        throw const CoreFailure('passwordProtocol');
      }
      wipe(finished.exportKey);
      return {'loginState': first.loginState, 'finalization': b64urlEncode(finished.finalization)};
    } finally {
      final state = started.state;
      if (state is OpaqueLoginState) state.dispose();
    }
  } finally {
    wipe(masterKey);
  }
}

/// Reads the WebAuthn request options for a fresh proof (`POST /account/two-factor/proof/webauthn/options`). Null on 404 (the account
/// has no security key or passkey).
Future<KmPasskeyOptions?> proofWebauthnOptions(AccountContext c) async {
  final json = await c.call('POST', _webauthnProofOptionsRoute, absentIsNull: true);
  if (json == null) return null;
  final wrapped = json['options'];
  if (wrapped is! Map<String, Object?>) throw const CoreFailure(CoreFailure.failed, 'an answer with no options');
  final inner = wrapped['publicKey'];
  final options = inner is Map<String, Object?> ? inner : wrapped;
  final challenge = options['challenge'];
  final rpId = options['rpId'];
  if (challenge is! String || rpId is! String || rpId.isEmpty) {
    throw const CoreFailure(CoreFailure.failed, 'malformed webauthn proof options');
  }
  final allowed = options['allowCredentials'];
  final verification = options['userVerification'];
  try {
    return KmPasskeyOptions(
      sealedChallenge: '',
      challenge: b64urlDecode(challenge),
      rpId: rpId,
      credentialIds: [
        if (allowed is List<Object?>)
          for (final credential in allowed.whereType<Map<String, Object?>>())
            if (credential['id'] is String) b64urlDecode(credential['id']! as String),
      ],
      userVerification: verification is String ? verification : 'required',
    );
  } on MalformedException catch (error) {
    throw CoreFailure(CoreFailure.failed, error.message);
  }
}

/// Proves the owner with a security key or passkey of the account: fetches proof options from the server, verifies the `rpId`, asks the
/// browser's asserter (the server's own connector page), wipes any PRF output, and returns `PublicKeyCredential.toJSON()`.
Future<Map<String, Object?>> webauthnProof(AccountContext c, {KmPasskeyAsserter? passkeys}) async {
  final asserter = passkeys ?? c.passkeys;
  if (asserter == null) {
    throw const CoreFailure(CoreFailure.unavailable, 'the browser gave no page that asks passkeys');
  }
  final options = await proofWebauthnOptions(c);
  if (options == null) throw const CoreFailure('proofNeeded', 'no security key or passkey on the account');
  if (!kmPasskeyRpIdAllowed(options.rpId, c.server, suffixes: c.suffixes)) {
    throw const CoreFailure(CoreFailure.failed, 'passkey rpId does not match server');
  }
  final KmPasskeyAssertion assertion;
  try {
    assertion = await asserter.assertion(options, prfEvalInput, c.server);
  } on KmSignInError catch (error) {
    if (error.issue == KmSignInIssue.cancelled) throw const CoreFailure('cancelled');
    throw CoreFailure(CoreFailure.failed, error.detail ?? error.issue.name);
  }
  final prf = assertion.prfOutput;
  try {
    return kmPasskeyCredential(assertion);
  } finally {
    if (prf != null) wipe(prf);
  }
}

/// The fresh proof a request that takes one carries: a WebAuthn assertion (`{webauthn: ...}`), the password as a fresh OPAQUE login
/// (`{password: {loginState, finalization}}`), else the code typed (a mailed code, an authenticator code or the recovery code), else
/// null. Built through [KmFreshProof] so the wire format matches `kemlock-core`.
Future<Object?> freshProof(
  AccountContext c, {
  String? code,
  String? password,
  bool webauthn = false,
  KmPasskeyAsserter? passkeys,
  Argon2idRunner argon2 = isolateArgon2id,
  KmOpaque? opaque,
  KmOpaque2? opaque2,
  Uint8List? pinnedOpaque2ServerKey,
}) async {
  if (webauthn) {
    final credential = await webauthnProof(c, passkeys: passkeys);
    return KmFreshProof.webauthn(credential).resolve();
  }
  if (password != null && password.isNotEmpty) {
    final profile = await _profile(c);
    if (profile.secretKeyVersion != 0) throw const CoreFailure('passwordProtocol');
    final body = await passwordProof(
      c,
      profile.email,
      password,
      argon2: argon2,
      opaque: opaque,
      opaque2: opaque2,
      pinnedOpaque2ServerKey: pinnedOpaque2ServerKey,
      expectedProtocol: profile.authProtocolVersion,
    );
    return KmFreshProof.password(body).resolve();
  }
  if (code != null) return KmFreshProof.code(code).resolve();
  return null;
}

/// The record that replaces the account's password record: a master key from [password] and a new salt, OPAQUE registered again
/// (under [email] when the address is changing), the registration's ticket, and the open root key wrapped under both keys.
Future<Map<String, Object?>> _newCredential(
  AccountContext c,
  String password, {
  String? email,
  Argon2idRunner argon2 = isolateArgon2id,
  Uint8List Function(int)? random,
  KmOpaque? opaque,
}) async {
  const settings = Argon2idSettings();
  final salt = (random ?? randomBytes)(Argon2idSettings.saltLength);
  final masterKey = await deriveMasterKey(password, salt, settings: settings, runner: argon2);
  Uint8List? exportKey;
  try {
    final protocol = opaque ?? OpaqueKmOpaque();
    final first = protocol.registerStart(masterKey);
    final started = objectOf(
      await c.call('POST', _credentialsRoute, body: {'request': b64urlEncode(first.request), 'email': ?email}),
      'a registration answer',
    );
    final response = started['response'];
    final ticket = started['ticket'];
    if (response is! String || ticket is! String) throw const CoreFailure(CoreFailure.failed, 'a registration answer');
    final second = protocol.registerFinish(first.state, b64urlDecode(response));
    exportKey = second.exportKey;
    final wrapped = await wrapRootWithPassword(
      masterKey: masterKey,
      exportKey: exportKey,
      accountId: uuidBytes(c.account.accountId),
      keyVersion: c.account.keyVersion,
      rootKey: c.account.rootKey,
    );
    return {
      'ticket': ticket,
      'upload': b64urlEncode(second.upload),
      'kdf': {
        'memoryKib': settings.memoryKiB,
        'iterations': settings.iterations,
        'parallelism': settings.parallelism,
        'salt': b64urlEncode(salt),
      },
      'wrappedRootKey': b64urlEncode(wrapped),
    };
  } finally {
    wipe(masterKey);
    if (exportKey != null) wipe(exportKey);
  }
}

/// A server answer of 401 to a request that carried a password proof is a wrong password the client could not see.
Future<T> _asWrongPassword<T>(Future<T> Function() request) async {
  try {
    return await request();
  } on CoreFailure {
    rethrow;
  } on Object catch (error) {
    final failure = accountFailure(error);
    if (failure is CoreFailure && failure.code == 'auth') throw const CoreFailure('wrongPassword');
    rethrow;
  }
}

/// Changes the master password. With [signOutOthers] the other devices' sessions end at once and the server gives this device new
/// tokens, which are stored here: the old ones stopped working with the others.
Future<Object?> changePassword(
  AccountContext c, {
  required String current,
  required String next,
  bool signOutOthers = true,
  String? code,
  Argon2idRunner argon2 = isolateArgon2id,
}) async {
  if (next.isEmpty || next == current) throw const CoreFailure(CoreFailure.invalid, 'the new password is the old one or empty');
  final profile = await _profile(c);
  if (profile.sso && !profile.hasPassword) throw const CoreFailure('noPassword');
  if (profile.authProtocolVersion != 1 || profile.secretKeyVersion != 0) throw const CoreFailure('passwordProtocol');
  final proof = await passwordProof(c, profile.email, current, argon2: argon2, allowProtocol2: false);
  final second = code == null || code.trim().isEmpty ? null : code.trim();
  final credential = await _newCredential(c, next, argon2: argon2);
  final body = {...proof, ...credential, 'signOutOthers': signOutOthers, 'proof': ?second};
  final answer = await _asWrongPassword(
    () => c.connection.callReplacing(
      (token) async => objectOf(await c.api.call('PUT', c.server, '/account/password', token: token, body: body), 'an answer'),
      tokensOf: (answer) => switch (answer['tokens']) {
        final Map<String, Object?> tokens => KmTokens.fromResponse(tokens, c.clock().millisecondsSinceEpoch),
        _ => null,
      },
    ),
  );
  return {'signedOutOthers': answer['tokens'] is Map<String, Object?>};
}

/// Asks to change the sign-in address. The server mails a link to the new one and changes nothing until it is opened; the password is
/// the same, and its record is made again because OPAQUE binds the record to the address.
Future<Object?> requestEmailChange(
  AccountContext c, {
  required String newEmail,
  required String password,
  String? code,
  Argon2idRunner argon2 = isolateArgon2id,
}) async {
  final wanted = newEmail.trim().toLowerCase();
  if (!wanted.contains('@')) throw const CoreFailure(CoreFailure.invalid, 'not an address');
  final profile = await _profile(c);
  if (profile.sso) throw const CoreFailure('forbidden');
  if (profile.email.trim().toLowerCase() == wanted) throw const CoreFailure(CoreFailure.invalid, 'the address is the same');
  if (profile.authProtocolVersion != 1 || profile.secretKeyVersion != 0) throw const CoreFailure('passwordProtocol');
  final proof = await passwordProof(c, profile.email, password, argon2: argon2, allowProtocol2: false);
  final second = code == null || code.trim().isEmpty ? null : code.trim();
  final credential = await _newCredential(c, password, email: wanted, argon2: argon2);
  final body = {...proof, ...credential, 'email': wanted, 'proof': ?second};
  final answer = await _asWrongPassword(() async => objectOf(await c.call('POST', '/account/email', body: body), 'an answer'));
  return {'pendingEmail': textOf(answer['pendingEmail']) ?? wanted, 'expiresAt': textOf(answer['expiresAt'])};
}

/// Takes the pending change of address back.
Future<Object?> cancelEmailChange(AccountContext c) async {
  await c.call('DELETE', '/account/email');
  return const <String, Object?>{};
}

/// Opens the mailed link: [token] is the proof, so no session is needed. Accepts the whole link or the token alone. The sessions end
/// with a new address, so this browser signs in again afterwards.
Future<Object?> confirmEmailChange(AccountContext c, String linkOrToken) async {
  final token = emailTokenOf(linkOrToken);
  if (token == null) throw const CoreFailure(CoreFailure.invalid, 'no token');
  final answer = objectOf(await c.api.call('POST', c.server, '/account/email/confirm', body: {'token': token}, proof: false), 'an answer');
  return {'email': textOf(answer['email']) ?? ''};
}

/// The token of what was pasted: the `token` of a link's query or fragment, or the text itself when it is none.
String? emailTokenOf(String pasted) {
  final text = pasted.trim();
  if (text.isEmpty) return null;
  final uri = Uri.tryParse(text);
  if (uri != null && uri.hasScheme) {
    final fromQuery = uri.queryParameters['token'];
    if (fromQuery != null && fromQuery.isNotEmpty) return fromQuery;
    final fragment = uri.fragment;
    final at = fragment.indexOf('token=');
    if (at >= 0) {
      final rest = fragment.substring(at + 6);
      final end = rest.indexOf('&');
      final value = end < 0 ? rest : rest.substring(0, end);
      return value.isEmpty ? null : Uri.decodeComponent(value);
    }
    return null;
  }
  return RegExp(r'^[A-Za-z0-9_.~-]{8,}$').hasMatch(text) ? text : null;
}

/// Erases the account, its vault, files, Sends and devices, after the address was typed back (the page checks that; the core checks it
/// again) and the password given. [code] is the second step's fresh proof when one is on. The server answers 204, or 202 when deleted
/// accounts get a grace period; either way the sessions are over, and the caller signs this browser out of Klavidor Server.
Future<Object?> deleteAccount(
  AccountContext c, {
  required String typed,
  required String password,
  String? code,
  Argon2idRunner argon2 = isolateArgon2id,
}) async {
  final profile = await _profile(c);
  if (typed.trim().toLowerCase() != profile.email.trim().toLowerCase()) throw const CoreFailure('addressMismatch');
  if (profile.secretKeyVersion != 0) throw const CoreFailure('passwordProtocol');
  final proof = await passwordProof(c, profile.email, password, argon2: argon2, expectedProtocol: profile.authProtocolVersion);
  final second = code == null || code.trim().isEmpty ? null : code.trim();
  await _asWrongPassword(() => c.call('DELETE', '/account', body: {...proof, 'proof': ?second}));
  return const <String, Object?>{};
}
