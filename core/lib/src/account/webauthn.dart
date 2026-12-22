// The account's security keys and passkeys (crates/kemlock-api-kem/src/routes/passkeys.rs, and the web vault's `lib/webauthn.ts`,
// `api/twoStep.ts`, `api/passkeys.ts`). A security key is a second step; a passkey signs in and, when its authenticator gives the PRF
// output, keeps a wrap of the root key that opens the vault at sign-in (docs/crypto.md, "The passkey PRF wrap of the root key").
//
// Listing and removing are plain calls. Making one needs `navigator.credentials.create`, and WebAuthn binds an answer to the origin of
// the page that asks (design 13 of add-browser-extension), so the credential is made by the server's own connector page, as the
// passkey sign-in asks it (`PasskeyCreator`, src/background/passkey.ts). The PRF output passes through the background, which hands it
// from the connector page to the core (never to another page or storage); the core wraps the root key with it and wipes it.

import 'package:kemlock_core/crypto/account/encoding.dart';
import 'package:kemlock_core/crypto/account/prf_wrap.dart';
import 'package:kemlock_core/features/sync/kemlock/km_api.dart' show kmPathSegment;

import '../failure.dart';
import '../platform.dart';
import 'account_context.dart';
import 'credentials.dart';

const _factor = '/account/two-factor/webauthn';
const _passkeys = '/account/passkeys';

List<Map<String, Object?>> _keys(Map<String, Object?> answer) => [
  if (answer['keys'] case final List<Object?> keys)
    for (final key in keys)
      if (key is Map<String, Object?> && key['id'] is int) {'id': key['id'], 'name': textOf(key['name']) ?? ''},
];

/// The account's security keys: their slots (1 to 5) and the names they were given.
Future<Object?> securityKeyList(AccountContext c) async => {'keys': _keys(objectOf(await c.call('GET', _factor), 'a list'))};

/// The credential a creation made, which must be an attestation: the server's own connector page of before this feature answers a
/// request to create with an assertion, which is no credential to store.
Map<String, Object?> _attestation(Map<String, Object?> credential) {
  final response = credential['response'];
  if (response is! Map<String, Object?> || response['attestationObject'] is! String || response['clientDataJSON'] is! String) {
    throw const CoreFailure('connectorOld', 'the connector page answered with no attestation');
  }
  return credential;
}

PasskeyCreator _creator(PasskeyCreator? creator) =>
    creator ?? (throw const CoreFailure(CoreFailure.unavailable, 'the browser gave no page that makes passkeys'));

/// The options a creation takes, from the server's `{options}` answer.
Map<String, Object?> _optionsOf(Map<String, Object?> answer) {
  final options = answer['options'];
  if (options is! Map<String, Object?>) throw const CoreFailure(CoreFailure.failed, 'an answer with no options');
  return options;
}

/// Makes a security key and turns it on as a second step. The server always wants a fresh proof: [password] while no second step is on,
/// else [code]. It is made after the key was touched, since a password proof holds a login state that is good for minutes only and the
/// touch can take a while; a wrong password then shows after the touch, and the key is made again.
Future<Object?> securityKeyAdd(
  AccountContext c,
  PasskeyCreator? creator,
  String name, {
  String? code,
  String? password,
  bool webauthn = false,
}) async {
  final asker = _creator(creator);
  final options = _optionsOf(objectOf(await c.call('POST', _factor), 'options'));
  final made = await asker.create(options, c.server, prf: false);
  if (made == null) throw const CoreFailure('cancelled');
  final prf = made.prfOutput;
  if (prf != null) wipe(prf);
  final credential = _attestation(made.credential);
  final proof = await freshProof(c, code: code, password: password, webauthn: webauthn);
  final answer = await asFailure(
    () => c.call('POST', '$_factor/confirm', body: {'name': name.trim(), 'credential': credential, 'proof': ?proof}),
  );
  return {'keys': _keys(objectOf(answer, 'a list'))};
}

/// Removes the key in [slot]; with the last one gone the method is off. The server always asks for a fresh proof.
Future<Object?> securityKeyRemove(AccountContext c, int slot, {String? code, String? password, bool webauthn = false}) async {
  if (slot < 1 || slot > 5) throw const CoreFailure(CoreFailure.invalid, 'a slot is 1 to 5');
  final proof = await freshProof(c, code: code, password: password, webauthn: webauthn);
  if (proof == null) throw const CoreFailure('proofNeeded');
  final answer = await asFailure(() => c.call('DELETE', '$_factor/$slot', body: {'proof': proof}));
  return {'keys': _keys(objectOf(answer, 'a list'))};
}

Map<String, Object?> _passkeyView(Map<String, Object?> json) => {
  'id': textOf(json['id']) ?? '',
  'name': textOf(json['name']) ?? '',
  'prf': json['prf'] == true,
  'createdAt': textOf(json['createdAt']),
  'lastUsedAt': textOf(json['lastUsedAt']),
};

/// The account's passkeys (at most five), and whether each holds a PRF copy of the root key.
Future<Object?> passkeyList(AccountContext c) async {
  final answer = objectOf(await c.call('GET', _passkeys), 'a list');
  return {
    'passkeys': [
      if (answer['passkeys'] case final List<Object?> list)
        for (final passkey in list)
          if (passkey is Map<String, Object?>) _passkeyView(passkey),
    ],
  };
}

/// Makes a passkey and stores it. An authenticator that gives a PRF output also stores a wrap of the open account's root key, which
/// opens the vault at sign-in; one that doesn't stores a passkey that only proves who is asking. The server always wants a fresh proof,
/// made after the credential, as for [securityKeyAdd].
Future<Object?> passkeyAdd(
  AccountContext c,
  PasskeyCreator? creator,
  String name, {
  String? code,
  String? password,
  bool webauthn = false,
}) async {
  final asker = _creator(creator);
  final options = _optionsOf(objectOf(await c.call('POST', '$_passkeys/options'), 'options'));
  final made = await asker.create(options, c.server, prf: true);
  if (made == null) throw const CoreFailure('cancelled');
  final output = made.prfOutput;
  Map<String, Object?>? prf;
  try {
    final credential = _attestation(made.credential);
    final rawId = credential['rawId'];
    if (output != null && output.length == prfOutputLength && rawId is String) {
      final wrapped = await wrapRootWithPrf(
        prfOutput: output,
        credentialId: b64urlDecode(rawId),
        accountId: uuidBytes(c.account.accountId),
        keyVersion: c.account.keyVersion,
        rootKey: c.account.rootKey,
      );
      prf = {'wrappedKey': b64urlEncode(wrapped), 'keyVersion': c.account.keyVersion};
    }
    final proof = await freshProof(c, code: code, password: password, webauthn: webauthn);
    final answer = await asFailure(
      () => c.call('POST', _passkeys, body: {'name': name.trim(), 'credential': credential, 'prf': ?prf, 'proof': ?proof}),
    );
    return {'passkey': _passkeyView(objectOf(answer, 'a passkey'))};
  } finally {
    if (output != null) wipe(output);
  }
}

/// Deletes a passkey, on a fresh proof the server always asks for ([password] while no second step is on, [webauthn] with a key or
/// passkey, else [code]); with none the call stops with `proofNeeded` before anything is sent.
Future<Object?> passkeyRemove(AccountContext c, String id, {String? code, String? password, bool webauthn = false}) async {
  final path = kmPathSegment(id, label: 'passkeyId');
  final proof = await freshProof(c, code: code, password: password, webauthn: webauthn);
  if (proof == null) throw const CoreFailure('proofNeeded');
  await asFailure(() => c.call('DELETE', '$_passkeys/$path', body: {'proof': proof}));
  return const <String, Object?>{};
}

/// Turns the authenticator app off, on a fresh proof (`DELETE /account/two-factor/totp`).
Future<Object?> totpOff(AccountContext c, {String? code, String? password, bool webauthn = false}) async {
  final proof = await freshProof(c, code: code, password: password, webauthn: webauthn);
  if (proof == null) throw const CoreFailure('proofNeeded');
  await asFailure(() => c.call('DELETE', '/account/two-factor/totp', body: {'proof': proof}));
  return const <String, Object?>{};
}
