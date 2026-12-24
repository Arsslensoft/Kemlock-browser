// The account's own calls as the TypeScript side makes them: one `account` call with an `op` and its arguments (src/shared/account.ts
// holds the list and validates each before it gets here), answered with JSON. Every op that needs the server runs through the Klavidor
// host's connection (`KmHost.withAccount`), which renews the access token, seals each new session before it is used, and wipes the
// account's keys when the call ends.
import '../failure.dart';
import '../sync_service.dart';
import '../vault_service.dart';
import 'account_context.dart';
import 'breach.dart';
import 'credentials.dart';
import 'devices.dart';
import 'emergency.dart';
import 'kit.dart';
import 'kit_service.dart';
import 'two_step.dart';
import 'webauthn.dart';

class AccountService {
  AccountService(this._sync, this._vault);

  final SyncService _sync;
  final VaultService _vault;

  /// A kit made and not kept: its pieces were shown once, and it is sent to the server when one is typed back.
  MadeKit? _kit;

  /// Forgets what is held between calls, when the vault locks.
  void unload() => _kit = null;

  /// Answers one op, or throws a [CoreFailure] whose code the pages read.
  Future<Object?> call(Map<String, Object?> request) async {
    final op = request['op'];
    if (op is! String) throw const CoreFailure(CoreFailure.invalid, 'no op');
    _vault.requireSession();
    try {
      return await _dispatch(op, request);
    } catch (error) {
      final failure = accountFailure(error);
      if (identical(failure, error)) rethrow;
      throw failure;
    }
  }

  String _text(Map<String, Object?> args, String name) {
    final value = args[name];
    if (value is! String) throw CoreFailure(CoreFailure.invalid, '$name is not text');
    return value;
  }

  /// A bool argument, [fallback] when it is absent.
  bool _flag(Map<String, Object?> args, String name, {required bool fallback}) {
    final value = args[name];
    if (value == null) return fallback;
    if (value is! bool) throw CoreFailure(CoreFailure.invalid, '$name is not true or false');
    return value;
  }

  String? _optional(Map<String, Object?> args, String name) {
    final value = args[name];
    if (value == null) return null;
    if (value is! String) throw CoreFailure(CoreFailure.invalid, '$name is not text');
    return value;
  }

  int _number(Map<String, Object?> args, String name) {
    final value = args[name];
    if (value is! int) throw CoreFailure(CoreFailure.invalid, '$name is not a number');
    return value;
  }

  /// Runs [run] with the open account over the connection to the server in use.
  Future<T> _withAccount<T>(Future<T> Function(AccountContext c) run) {
    final host = _sync.kemlockHost();
    final target = _sync.kemlockTarget ?? (throw const CoreFailure('notKemlock', 'the vault does not sync with Klavidor Server'));
    final words = CoreDataAccess(_vault).approvalWords;
    final pins = _sync.kemlockPins();
    return host.withAccount(target, (connection, account) async {
      final pinned =
          await pins.opaque2ServerKey(connection.server) ??
          (target.servers.isEmpty ? null : await pins.opaque2ServerKey(Uri.parse(target.servers.first.url)));
      return run(
        AccountContext(
          connection: connection,
          account: account,
          words: words,
          passkeys: _vault.platform.passkeys,
          suffixes: _vault.matcher.suffixes,
          pinnedOpaque2ServerKey: pinned,
          clock: _vault.platform.clock,
        ),
      );
    });
  }

  /// The upgrade request of the live socket, `/kem/v1/live`: its `wss` address, and the access token and a fresh DPoP proof as the
  /// headers of the upgrade. Only the background asks (it is no op of the pages: the answer holds a token), and each answer is good for
  /// one attempt. Null when the vault doesn't sync with Klavidor Server.
  Future<Object?> liveUpgrade() async {
    _vault.requireSession();
    final target = _sync.kemlockTarget;
    if (target == null) return null;
    try {
      final upgrade = await _sync.kemlockHost().liveUpgrade(target);
      return {'url': upgrade.url.toString(), 'headers': upgrade.headers};
    } catch (error) {
      final failure = accountFailure(error);
      if (identical(failure, error)) rethrow;
      throw failure;
    }
  }

  Future<Object?> _dispatch(String op, Map<String, Object?> a) {
    switch (op) {
      // Making an account, and moving a vault: the sync's own steps
      case 'register':
        return _sync.registerKemlock(a);
      case 'moveStatus':
        return _sync.moveStatus();
      case 'moveStart':
        return _sync.moveStart(a);
      case 'moveCancel':
        return _sync.moveCancel();
      // Devices and their approvals
      case 'devices':
        return _withAccount(listDevices);
      case 'signOutDevice':
        return _withAccount((c) => signOutDevice(c, _text(a, 'deviceId')));
      case 'fingerprint':
        return _withAccount((c) async => <String, Object?>{'fingerprint': fingerprintOfAccount(c.account)});
      case 'approvals':
        return _withAccount(listApprovals);
      case 'approve':
        return _withAccount((c) => approveDevice(c, _text(a, 'id')));
      case 'deny':
        return _withAccount((c) => denyDevice(c, _text(a, 'id')));
      // Emergency access
      case 'emergency':
        return _withAccount(emergencyOverview);
      case 'emergencyInvite':
        return _withAccount((c) => emergencyInvite(c, _text(a, 'email'), _text(a, 'kind'), _number(a, 'waitDays')));
      case 'emergencyRevoke':
        return _withAccount((c) => emergencyRevoke(c, _text(a, 'id')));
      case 'emergencyStep':
        return _withAccount(
          (c) => emergencyStep(c, _text(a, 'id'), _text(a, 'step'), code: _code(a), password: _pw(a), webauthn: _webauthn(a)),
        );
      case 'emergencyContact':
        return _withAccount((c) => emergencyContact(c, _text(a, 'id')));
      case 'emergencyConfirm':
        return _withAccount((c) => emergencyConfirm(c, _text(a, 'id'), _text(a, 'fingerprint')));
      case 'emergencyKey':
        return _withAccount((c) => emergencyKey(c, _text(a, 'id')));
      // The Recovery Kit
      case 'recoveryKit':
        return _withAccount((c) async => {'kit': await kitRecord(c)});
      case 'proofRequest':
        return _withAccount(proofRequest);
      case 'kitMake':
        return _withAccount((c) async {
          final kit = await makeKitFor(c);
          _kit = kit;
          return {'kitId': kit.kitId, 'pieces': kit.pieces};
        });
      case 'kitCancel':
        _kit = null;
        return Future.value(const <String, Object?>{});
      case 'kitKeep':
        return _withAccount((c) async {
          final kit = _kit;
          if (kit == null) throw const CoreFailure(CoreFailure.invalid, 'no kit was made');
          final kept = await keepKit(c, kit, typed: _text(a, 'piece'), proof: _optional(a, 'proof'));
          _kit = null;
          return {'kit': kept};
        });
      case 'kitRemove':
        return _withAccount((c) => removeKit(c, _text(a, 'proof')));
      // Second steps
      case 'twoStep':
        return _withAccount(twoStepList);
      case 'totpBegin':
        return _withAccount(totpBegin);
      case 'totpConfirm':
        return _withAccount((c) => totpConfirm(c, _text(a, 'code'), proofCode: _code(a), password: _pw(a), webauthn: _webauthn(a)));
      case 'emailBegin':
        return _withAccount((c) => emailBegin(c, _text(a, 'address')));
      case 'emailConfirm':
        return _withAccount(
          (c) => emailConfirm(c, _text(a, 'address'), _text(a, 'code'), proofCode: _code(a), password: _pw(a), webauthn: _webauthn(a)),
        );
      case 'emailOff':
        return _withAccount((c) => emailOff(c, _code(a), password: _pw(a), webauthn: _webauthn(a)));
      case 'recoveryCode':
        return _withAccount((c) => recoveryCode(c, _optional(a, 'proof')));
      case 'totpOff':
        return _withAccount((c) => totpOff(c, code: _code(a), password: _pw(a), webauthn: _webauthn(a)));
      // Security keys and passkeys
      case 'securityKeys':
        return _withAccount(securityKeyList);
      case 'securityKeyAdd':
        return _withAccount(
          (c) =>
              securityKeyAdd(c, _vault.platform.passkeyCreator, _text(a, 'name'), code: _code(a), password: _pw(a), webauthn: _webauthn(a)),
        );
      case 'securityKeyRemove':
        return _withAccount((c) => securityKeyRemove(c, _number(a, 'slot'), code: _code(a), password: _pw(a), webauthn: _webauthn(a)));
      case 'passkeys':
        return _withAccount(passkeyList);
      case 'passkeyAdd':
        return _withAccount(
          (c) => passkeyAdd(c, _vault.platform.passkeyCreator, _text(a, 'name'), code: _code(a), password: _pw(a), webauthn: _webauthn(a)),
        );
      case 'passkeyRemove':
        return _withAccount((c) => passkeyRemove(c, _text(a, 'id'), code: _code(a), password: _pw(a), webauthn: _webauthn(a)));
      // The master password, the sign-in address and erasing the account
      case 'profile':
        return _withAccount(profileView);
      case 'changePassword':
        return _changePassword(a);
      case 'emailChange':
        return _withAccount((c) => requestEmailChange(c, newEmail: _text(a, 'newEmail'), password: _text(a, 'password'), code: _code(a)));
      case 'emailChangeCancel':
        return _withAccount(cancelEmailChange);
      case 'emailChangeConfirm':
        return _withAccount((c) => confirmEmailChange(c, _text(a, 'token')));
      case 'deleteAccount':
        return _deleteAccount(a);
      // Data breach by email
      case 'breachConfig':
        return _breachConfig();
      case 'breachCheck':
        return _withAccount((c) => breachCheck(c, _text(a, 'email')));
      case 'breachProofStart':
        return _withAccount(breachProofStart);
      case 'breachProofFinish':
        return _withAccount((c) => breachProofFinish(c, _text(a, 'code')));
    }
    throw CoreFailure(CoreFailure.invalid, 'no such op: $op');
  }

  /// The fresh proof's code, master password, or WebAuthn flag, as a request that takes one carries them.
  String? _code(Map<String, Object?> a) => _optional(a, 'proof');
  String? _pw(Map<String, Object?> a) => _optional(a, 'password');
  bool _webauthn(Map<String, Object?> a) => _flag(a, 'webauthn', fallback: false);

  Future<Object?> _changePassword(Map<String, Object?> a) {
    final current = _text(a, 'current');
    final next = _text(a, 'next');
    final others = _flag(a, 'signOutOthers', fallback: true);
    return _withAccount((c) => changePassword(c, current: current, next: next, signOutOthers: others, code: _code(a)));
  }

  /// The breach lookup's settings, with the addresses of the vault's logins to offer.
  Future<Object?> _breachConfig() {
    final usernames = [for (final login in _vault.lists.logins) login.username];
    return _withAccount((c) => breachConfig(c, _sync.kemlockTarget?.email ?? '', usernames));
  }

  /// Erases the account on the server, then signs this browser out of Klavidor Server (its session ended with the account).
  Future<Object?> _deleteAccount(Map<String, Object?> a) async {
    final typed = _text(a, 'typed');
    final password = _text(a, 'password');
    await _withAccount((c) => deleteAccount(c, typed: typed, password: password, code: _code(a)));
    // The account is gone, so what its spaces were never sent can't be: it goes into the person's own vault
    await _sync.signOut('keep');
    return const <String, Object?>{};
  }
}
