// What every call of the account's own routes has: a connection to the server with the session's tokens, the opened account, and the
// words an approval is shown in. The connection renews the access token and seals each new session before it is used (KmConnection).
import 'dart:typed_data';

import 'package:kemlock_core/core/public_suffix_list.dart';
import 'package:kemlock_core/crypto/account/bundle.dart' show KeyBundle;
import 'package:kemlock_core/crypto/account/encoding.dart';
import 'package:kemlock_core/crypto/account/sig2.dart' show SigSuite;
import 'package:kemlock_core/features/sync/kemlock/km_account.dart';
import 'package:kemlock_core/features/sync/kemlock/km_api.dart';
import 'package:kemlock_core/features/sync/kemlock/km_approvals.dart';
import 'package:kemlock_core/features/sync/kemlock/km_passkey.dart';

import '../failure.dart';
import 'kit_pieces.dart';

class AccountContext {
  AccountContext({
    required this.connection,
    required this.account,
    this.words,
    this.passkeys,
    this.suffixes,
    this.pinnedOpaque2ServerKey,
    this.clock = DateTime.now,
  });

  /// The server's `opaque2` identity key as this browser first saw it: a password proof checks the server against it.
  final Uint8List? pinnedOpaque2ServerKey;

  final KmConnection connection;

  /// The opened account. Its keys are wiped when the call that made this ends.
  final KmAccount account;

  /// EFF's large list, for the five words of an approval; null when the extension was given none.
  final List<String>? words;

  /// The browser's passkey/security-key asserter (via the server's connector page), for WebAuthn fresh proofs; null where unavailable.
  final KmPasskeyAsserter? passkeys;

  /// The Public Suffix List, for checking a WebAuthn rpId against [server].
  final PublicSuffixList? suffixes;
  final DateTime Function() clock;

  KmApi get api => connection.api;
  Uri get server => connection.server;

  /// One request under `/kem/v1` with the access token. A 204 answers an empty object, and a 404 null when [absentIsNull]. A body that
  /// carries the password proved again (`loginState`, at the top or in `proof.password`) or any fresh `proof` (a one-time code or a
  /// WebAuthn assertion) is not run again after a 401: its proof is spent, and the answer is the server refusing the proof, not a token
  /// that ended.
  Future<Map<String, Object?>?> call(String method, String route, {Object? body, bool absentIsNull = false}) => connection.call(
    (token) => api.call(method, server, route, token: token, body: body, absentIsNull: absentIsNull),
    replay: !kmCarriesLoginState(body) && !_carriesProof(body),
  );
}

bool _carriesProof(Object? body) {
  if (body is! Map<String, Object?>) return false;
  final proof = body['proof'];
  if (proof is String) return proof.trim().isNotEmpty;
  if (proof is Map<String, Object?>) return proof.isNotEmpty;
  return false;
}

/// The 60 digits of [account]'s own public-key bundle, worked out from the keys it holds and never taken from the server: what
/// the two devices of an approval each show.
String fingerprintOfAccount(KmAccount account) => KeyBundle(
  accountId: uuidBytes(account.accountId),
  keyVersion: account.keyVersion,
  kx1PublicKey: account.kx1PublicKey,
  sig1PublicKey: account.sig1PublicKey,
  sigSuite: SigSuite.fromPublicKeyLength(account.sig1PublicKey.length),
).fingerprintDigits;

/// [fingerprint] with the groups [asked] names (from 1) left out, for the person to type from the other device.
String maskedFingerprint(String fingerprint, List<int> asked) {
  final groups = fingerprint.split(' ');
  return [for (final (i, group) in groups.indexed) asked.contains(i + 1) ? '.....' : group].join(' ');
}

/// A time as the pages take it: epoch milliseconds, or null.
int? millis(DateTime? time) => time?.millisecondsSinceEpoch;

/// The text of [value] if it is a string, else null.
String? textOf(Object? value) => value is String ? value : null;

/// [value] as an object, or a [CoreFailure] when it is none.
Map<String, Object?> objectOf(Object? value, String what) =>
    value is Map<String, Object?> ? value : throw CoreFailure(CoreFailure.failed, 'an answer without $what');

const _problemPrefix = 'urn:kemlock:problem:';

/// The refusal code a server problem `type` slug (`urn:kemlock:problem:<slug>`) stands for, or null when the slug has no dedicated
/// page message (so [accountFailure] falls back to the status code and message).
String? _slugRefusal(String? slug) {
  if (slug == null || slug.isEmpty) return null;
  final name = slug.startsWith(_problemPrefix) ? slug.substring(_problemPrefix.length) : slug;
  return switch (name) {
    'add-passkey-first' => 'addPasskeyFirst',
    'sign-in-again' => 'signInAgain',
    'last-way-in' => 'lastWayIn',
    'email-change-stale' => 'emailChangeStale',
    'account-disabled' => 'accountDisabled',
    'account-changed' => 'accountChanged',
    'sso-managed' => 'ssoManaged',
    'mail-off' || 'no-mail' => 'noMail',
    'already-exists' => 'conflict',
    _ => null,
  };
}

/// The code a 400 or 422 stands for. Matches a known problem `type` [slug] first; otherwise most are `badRequest`, and the refusals of
/// a fresh proof (`crates/kemlock-api-kem/src/routes/two_step.rs`) have words of their own, so the page says what to do instead of a
/// generic refusal.
String _refusal(String? detail, {String? slug}) {
  final bySlug = _slugRefusal(slug);
  if (bySlug != null) return bySlug;
  final text = (detail ?? '').toLowerCase();
  if (text.contains('fresh proof is needed')) return 'proofNeeded';
  if (text.contains('not the password')) return 'proofNotPassword';
  if (text.contains('wrong or has run out')) return 'proofWrong';
  if (text.contains('login state') || text.contains('login has expired')) return 'proofExpired';
  return 'badRequest';
}

/// What [error] is as the one code the pages read: the engine's own failures named by their kind (`rateLimited`, `sessionEnded`,
/// `phraseMismatch`, `pieceChecksum`, ...), never their text, which can carry what was typed.
Object accountFailure(Object error) {
  switch (error) {
    case CoreFailure():
      return error;
    case KmError(:final problem, :final status, :final message, :final slug):
      final code =
          _slugRefusal(slug) ??
          switch (problem) {
            KmProblem.server => switch (status) {
              400 || 422 => _refusal(message, slug: slug),
              403 => 'forbidden',
              404 => 'notFound',
              409 => 'conflict',
              _ => 'server',
            },
            _ => problem.name,
          };
      return CoreFailure(code, 'the server answered $status${message == null ? '' : ': $message'}');
    case KmApprovalError(:final issue):
      return CoreFailure(issue.name);
    case PieceError(:final problem):
      return CoreFailure('piece${problem.name[0].toUpperCase()}${problem.name.substring(1)}');
    case MalformedException() || CorruptedException():
      return const CoreFailure('unreadable');
    default:
      return error;
  }
}

/// Runs [request] and throws what a failure of it is as the one code the pages read ([accountFailure]), so the words of the server's
/// refusal of a fresh proof reach the page from the call itself, not only through the service that dispatches it.
Future<T> asFailure<T>(Future<T> Function() request) async {
  try {
    return await request();
  } on Object catch (error) {
    final failure = accountFailure(error);
    if (identical(failure, error)) rethrow;
    throw failure;
  }
}
