// The passkeys of the vault, and the extension as a passkey provider (docs/plans/add-passkeys.md): what the popup lists, the
// relying-party check, and making and signing a passkey. The bytes, the key and the checks are Klavidor-core's
// (features/passkeys/passkey_provider.dart), which the phone's providers are held to; this only reads and writes the vault.
import 'dart:math';
import 'dart:typed_data';

import 'package:kemlock_core/crypto/bytes.dart';
import 'package:kemlock_core/features/passkeys/passkey_provider.dart';
import 'package:kemlock_core/models/json.dart' show keep;
import 'package:kemlock_core/models/passkey.dart';
import 'package:kemlock_core/vault/trash.dart' show TrashKind;

import 'failure.dart';
import 'ui_service.dart' show passkeyDetails;
import 'vault_service.dart';

/// The codes a request the core can't answer is told in: the DOM exception the background answers the page with.
abstract final class PasskeyFailures {
  static const security = 'passkeySecurity';
  static const notSupported = 'passkeyNotSupported';
  static const invalidState = 'passkeyInvalidState';
  static const encoding = 'passkeyEncoding';
  static const notAllowed = 'passkeyNotAllowed';
}

/// A request error as the failure the TypeScript side reads.
CoreFailure passkeyFailure(PasskeyRequestError error) => CoreFailure(switch (error.failure) {
  PasskeyFailure.security => PasskeyFailures.security,
  PasskeyFailure.notSupported => PasskeyFailures.notSupported,
  PasskeyFailure.invalidState => PasskeyFailures.invalidState,
  PasskeyFailure.encoding => PasskeyFailures.encoding,
  PasskeyFailure.notAllowed => PasskeyFailures.notAllowed,
}, error.detail);

/// [passkey] as a `PasskeyView` (src/shared/api.ts): what the popup lists, never the key. [space] says where a passkey of a space is
/// (`SpaceNote`), and [canUse] whether this account may sign in with it (always true for the vault's own).
Map<String, Object?> passkeyView(Passkey passkey, {required int order, Map<String, Object?>? space, bool canUse = true}) => {
  'id': passkey.id,
  'credentialId': passkey.credentialId,
  'rpId': passkey.rpId,
  'rpName': ?passkey.rpName,
  'userName': passkey.userName,
  'userDisplayName': ?passkey.userDisplayName,
  'label': ?passkey.label,
  'note': ?passkey.note,
  'tags': passkey.tags ?? const <String>[],
  'name': passkey.displayName,
  'createdAt': passkey.addedAt,
  'changedAt': passkey.changedAt,
  'order': order,
  'space': ?space,
  if (passkey.spaceId != null && passkey.spaceId!.isNotEmpty) 'canUse': canUse,
};

/// Whether a page at [host] is the site of a passkey for [rpId]: the host is the relying party, or under it.
bool passkeyOnHost(String rpId, String host) => host == rpId || host.endsWith('.$rpId');

class PasskeyService {
  PasskeyService(this.vault);

  final VaultService vault;

  Passkey _passkey(String id) {
    for (final passkey in vault.live.passkeys) {
      if (passkey.id == id) return passkey;
    }
    throw const CoreFailure(CoreFailure.notFound, 'no such passkey');
  }

  /// Whether this account may sign in with [passkey]: always for the vault's own; for one of a space, as the space's verified chain, the
  /// account's grants and the policy "Members can use shared passkeys" say (the core's `mayUseSpacePasskey`), and no when nothing says.
  bool _mayUse(Passkey passkey) {
    final space = passkey.spaceId;
    if (space == null || space.isEmpty) return true;
    return vault.passkeyUse?.call(space, passkey.id) ?? false;
  }

  /// The view of [passkey]: its space's note also says whether its key may go back to the vault (`keyHidden`), which the popup's Move needs.
  Map<String, Object?> _view(Passkey passkey, int order) {
    final note = vault.spaceNote?.call(passkey.spaceId, passkey.id);
    final space = note == null ? null : {...note, 'keyHidden': !(vault.passkeyKeyOut?.call(passkey.spaceId, passkey.id) ?? false)};
    return passkeyView(passkey, order: order, space: space, canUse: _mayUse(passkey));
  }

  /// Every passkey of the vault and of its spaces, those this account may not sign in with included (they say so in `canUse`).
  List<Map<String, Object?>> list() {
    vault.requireSession();
    return [for (final (i, passkey) in vault.live.passkeys.indexed) _view(passkey, i)];
  }

  /// Moves a passkey to the Trash, where it stays 30 days and answers no site (vault_trash.dart): what Delete does. A passkey of a
  /// space is changed only where the verified chain lets this account edit it (docs/plans/add-spaces.md).
  Future<void> delete(String id) async {
    vault.requireSession();
    _passkey(id);
    await vault.trashEntry(TrashKind.passkey, id);
  }

  /// Changes a passkey's label and note ([patch]'s `label` and `note`: a missing member keeps what it has, an empty one takes it
  /// away), and answers its view. The key, the site and the account are never changed here.
  Future<Map<String, Object?>> update(String id, Map<String, Object?> patch) async {
    vault.requireSession();
    final held = _passkey(id);
    vault.editGuard?.call(held.spaceId, held.id);
    final details = passkeyDetails(patch);
    await vault.updatePasskeys(
      (list) => [
        for (final passkey in list)
          if (passkey.id == id) passkey.copyWith(label: details.label ?? keep, note: details.note ?? keep) else passkey,
      ],
    );
    final at = vault.live.passkeys.indexWhere((passkey) => passkey.id == id);
    if (at < 0) throw const CoreFailure(CoreFailure.notFound, 'no such passkey');
    return _view(vault.live.passkeys[at], at);
  }

  /// The relying party id a request from [origin] may use (see `checkPasskeyRp`); needs no open vault, only the Public Suffix List.
  String checkRp(String origin, String? rpId) {
    try {
      return checkPasskeyRp(origin: origin, rpId: rpId, suffixes: vault.matcher.suffixes);
    } on PasskeyRequestError catch (error) {
      throw passkeyFailure(error);
    }
  }

  /// The passkeys that answer a sign-in at [rpId]: exactly that relying party's, and only the credentials in [allowed] (base64url)
  /// when it names any. A passkey of a space this account may not sign in with is not among them, so no provider offers it.
  List<Map<String, Object?>> find(String rpId, List<String> allowed) {
    vault.requireSession();
    final ids = <Uint8List>[];
    for (final id in allowed) {
      try {
        ids.add(unb64url(id));
      } on FormatException {
        continue;
      }
    }
    final wanted = matchingPasskeys(rpId, ids, vault.live.passkeys.where(_mayUse).toList()).map((passkey) => passkey.id).toSet();
    return [
      for (final (i, passkey) in vault.live.passkeys.indexed)
        if (wanted.contains(passkey.id)) _view(passkey, i),
    ];
  }

  /// Makes a passkey for [options] (`PublicKeyCredentialCreationOptionsJSON`) from [origin], keeps it in the vault, and answers
  /// `{passkeyId, response}`: the `RegistrationResponseJSON` the page gets.
  Future<Map<String, Object?>> create(Map<String, Object?> options, String origin, String? topOrigin) async {
    vault.requireSession();
    final CreatedPasskey created;
    try {
      final request = CreationRequest.parse(options);
      final rpId = checkRp(origin, request.rpId);
      created = createPasskey(
        request: request,
        rpId: rpId,
        origin: origin,
        topOrigin: topOrigin,
        now: vault.nowMs,
        held: vault.live.passkeys,
      );
    } on PasskeyRequestError catch (error) {
      throw passkeyFailure(error);
    }
    await vault.updatePasskeys((held) => [...held, created.passkey]);
    return {'passkeyId': created.passkey.id, 'response': created.response};
  }

  /// Signs [challenge] (base64url) with the passkey [id] for [origin], after checking that the passkey's relying party is one the
  /// origin may use, and answers the `AuthenticationResponseJSON`. A passkey that came with a signature counter has it kept, and
  /// the answer then also says `counterSaved`, which the background takes off before the page gets it.
  Future<Map<String, Object?>> sign(String id, String challenge, String origin, String? topOrigin) async {
    vault.requireSession();
    final passkey = _passkey(id);
    // A passkey of a space is signed with only while the space lets this account
    if (!_mayUse(passkey)) throw const CoreFailure(PasskeyFailures.notAllowed, 'this account may not sign in with the passkey');
    if (checkRp(origin, passkey.rpId) != passkey.rpId) {
      throw const CoreFailure(PasskeyFailures.security, 'the passkey is for another site');
    }
    final Uint8List bytes;
    try {
      bytes = unb64url(challenge);
    } on FormatException {
      throw const CoreFailure(PasskeyFailures.encoding, 'the challenge is not base64url');
    }
    if (bytes.isEmpty) throw const CoreFailure(PasskeyFailures.encoding, 'no challenge');
    final asserted = await signPasskey(passkey: passkey, challenge: bytes, origin: origin, topOrigin: topOrigin);
    // Kept before the site gets the response. A passkey made here has no counter (it stays 0), so nothing is written for it
    final saved = asserted.counterChanged && await _keepSignCount(passkey, asserted.signCount);
    return {...asserted.response, if (saved) 'counterSaved': true};
  }

  /// Keeps the counter a sign-in used, so that the next one goes on from it: never back, and not for a passkey of a space this
  /// account may not edit. A save that fails leaves the sign-in be. Answers whether a new counter was saved.
  Future<bool> _keepSignCount(Passkey passkey, int count) async {
    var moved = false;
    try {
      vault.editGuard?.call(passkey.spaceId, passkey.id);
      await vault.updatePasskeys((list) {
        moved = list.any((held) => held.id == passkey.id && held.signCount < count);
        return [
          for (final held in list)
            if (held.id == passkey.id) held.copyWith(signCount: max(held.signCount, count)) else held,
        ];
      });
      return moved;
    } catch (_) {
      // The site has a valid signature either way
      return false;
    }
  }
}
