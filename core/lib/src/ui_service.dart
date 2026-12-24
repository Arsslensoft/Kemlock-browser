// What the extension's shell asks of the vault beside the items (docs/plans/add-browser-shell.md): a new vault password, the
// wrap of a PIN that opens the vault for as long as the browser session lasts, and a passkey's own label and note.
//
// A new password only re-wraps the vault's private key (Klavidor-core's `VaultStore.changePassword`, the app's own change): the
// key pair, the salt and everything sealed to it stay as they are, so the passkey slots (docs/plans/add-passkey-unlock.md), a PIN's
// wrap and the sealed session all go on opening the vault.
//
// A PIN's wrap is the open vault's private key sealed under a key scrypt gives from the PIN and a random salt, with the vault's own
// parameters. The core never stores it: it hands the sealed blob to the background, which keeps it in `storage.session` (memory
// only, gone with the browser) and counts the wrong tries, so a restart or five wrong PINs ends in the password.
import 'dart:convert';
import 'dart:typed_data';

import 'package:kemlock_core/crypto/bytes.dart' show b64, randomBytes, unb64;
import 'package:kemlock_core/models/json.dart' show unset;
import 'package:kemlock_core/vault/vault_store.dart' show PasswordInUseError, ProofIncompleteError, deriveVaultKey;

import 'failure.dart';
import 'passkey_service.dart';
import 'session_seal.dart';
import 'vault_service.dart';

/// The password a vault may be given: the app's own rule of twelve characters.
const minPasswordLength = 12;

/// The shortest and longest PIN.
const minPinLength = 6;
const maxPinLength = 64;

/// The version of a PIN's wrap.
const _pinVersion = 1;

/// The methods of [UiService], as the TypeScript `CoreApi` has them (src/shared/ui-api.ts).
const uiMethods = {'changePassword', 'makePin', 'unlockWithPin', 'updatePasskey'};

class UiService {
  UiService(this.vault, this.passkeys, this.opened);

  final VaultService vault;
  final PasskeyService passkeys;

  /// What opening the vault does besides the vault's own (the core service's: load the sync).
  final Future<void> Function() opened;

  bool handles(String method) => uiMethods.contains(method);

  String _string(List<Object?> args, int at) {
    final value = at < args.length ? args[at] : null;
    if (value is! String) throw CoreFailure(CoreFailure.invalid, 'argument ${at + 1} is not text');
    return value;
  }

  Map<String, Object?> _object(List<Object?> args, int at) {
    final value = at < args.length ? args[at] : null;
    if (value is! Map<String, Object?>) throw CoreFailure(CoreFailure.invalid, 'argument ${at + 1} is not an object');
    return value;
  }

  Future<Object?> call(String method, List<Object?> args) async {
    switch (method) {
      case 'changePassword':
        await changePassword(_string(args, 0), _string(args, 1));
        return null;
      case 'makePin':
        return makePin(_string(args, 0), _string(args, 1));
      case 'unlockWithPin':
        return unlockWithPin(_string(args, 0), _string(args, 1));
      case 'updatePasskey':
        return passkeys.update(_string(args, 0), _object(args, 1));
    }
    throw CoreFailure(CoreFailure.invalid, 'no such method: $method');
  }

  /// Gives the open vault the password [next], once [current] is checked as an unlock checks it (a wrong one is counted and says
  /// `wrongPassword`). `passwordInUse` when the password opens another vault of this browser, `keyNeeded` for a vault that also asks
  /// for a security key, which the extension's own vault never does.
  Future<void> changePassword(String current, String next) async {
    final session = vault.requireSession();
    if (next.runes.length < minPasswordLength) throw const CoreFailure(CoreFailure.invalid, 'the new password is too short');
    await vault.verifyPassword(current);
    final copy = vault.keysOf(session);
    try {
      await vault.vault.changePassword(copy, next);
    } on PasswordInUseError {
      throw const CoreFailure('passwordInUse', 'the password opens another vault');
    } on ProofIncompleteError {
      throw const CoreFailure(CoreFailure.keyNeeded);
    } finally {
      copy.wipe();
    }
    await vault.store.flush();
    // The password was just typed right: the days a passkey may go without it start over
    await vault.passkeyUnlock.passwordUsed();
  }

  /// The wrap of [pin] over the open vault's keys, as one text for the background to keep in the session, once [password] is
  /// checked as an unlock checks it.
  Future<String> makePin(String password, String pin) async {
    final session = vault.requireSession();
    _checkPin(pin);
    await vault.verifyPassword(password);
    final copy = vault.keysOf(session);
    final id = vault.registry.active;
    final salt = randomBytes(32);
    Uint8List? key;
    try {
      key = await deriveVaultKey(pin, salt);
      final sealed = await sealSession(key, SealedSession(vault: id, secretKey: copy.secretKey, authenticated: copy.authenticated));
      return jsonEncode({'v': _pinVersion, 'salt': b64(salt), 'sealed': sealed});
    } finally {
      key?.fillRange(0, key.length, 0);
      copy.wipe();
    }
  }

  /// Opens the vault with [pin] and the wrap [blob] [makePin] gave: `{ok: true}`, or `{ok: false}` for a PIN that opens nothing
  /// (the answer never says more) and `{ok: false, reason: 'stale'}` for a wrap whose keys the vault no longer has. A malformed
  /// wrap is `invalid`.
  Future<Map<String, Object?>> unlockWithPin(String pin, String blob) async {
    if (!vault.vault.isVaultSetup()) throw const CoreFailure(CoreFailure.noVault);
    // Open already: its keys stay as they are, not replaced by a second copy the first would leave unwiped
    if (vault.session != null) return {'ok': true};
    final Object? parsed;
    try {
      parsed = jsonDecode(blob);
    } on FormatException {
      throw const CoreFailure(CoreFailure.invalid, 'the PIN wrap is not JSON');
    }
    final salt = parsed is Map<String, Object?> && parsed['v'] == _pinVersion && parsed['salt'] is String
        ? parsed['salt']! as String
        : null;
    final sealed = parsed is Map<String, Object?> && parsed['sealed'] is String ? parsed['sealed']! as String : null;
    if (salt == null || sealed == null) throw const CoreFailure(CoreFailure.invalid, 'the PIN wrap is not one');
    final Uint8List saltBytes;
    try {
      saltBytes = unb64(salt);
    } on FormatException {
      throw const CoreFailure(CoreFailure.invalid, 'the PIN wrap is not one');
    }
    final key = await deriveVaultKey(pin, saltBytes);
    final SealedSession? keys;
    try {
      keys = await unsealSession(key, sealed);
    } finally {
      key.fillRange(0, key.length, 0);
    }
    if (keys == null) return {'ok': false};
    if (!await vault.openSealed(keys)) return {'ok': false, 'reason': 'stale'};
    await opened();
    return {'ok': true};
  }

  void _checkPin(String pin) {
    final length = pin.runes.length;
    if (length < minPinLength || length > maxPinLength) throw const CoreFailure(CoreFailure.invalid, 'the PIN is too short or too long');
  }
}

/// A passkey's label and note as an edit gives them: a missing member keeps what the passkey has, an empty one takes it away.
({Object? label, Object? note}) passkeyDetails(Map<String, Object?> patch) {
  Object? member(String name) {
    if (!patch.containsKey(name)) return null;
    final value = patch[name];
    if (value == null) return unset;
    if (value is! String) throw CoreFailure(CoreFailure.invalid, '$name is not text');
    return value.trim().isEmpty ? unset : value;
  }

  return (label: member('label'), note: member('note'));
}
