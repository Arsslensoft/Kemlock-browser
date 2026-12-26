// Sync in the browser (browser-sync spec, design decision 12, and docs/plans/add-kemlock-server-sync.md): the engines of
// Klavidor-core run unchanged, over `fetch`, for the one place the browser's vault syncs with, the way the phone's scheduler runs
// them for its own entries. This holds the sign-in steps as data, the settings and state the app keeps (same keys, sealed in the
// vault), and a run: read the scope, merge, take what changed, write down what was held.
import 'dart:async';
import 'dart:math' show max;
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:kemlock_core/core/storage/key_value_store.dart' show StorageWriteError, storagePrefix;
import 'package:kemlock_core/crypto/account/bundle.dart' show KeyBundle;
import 'package:kemlock_core/crypto/account/encoding.dart';
import 'package:kemlock_core/crypto/account/kx1.dart';
import 'package:kemlock_core/crypto/account/prf_wrap.dart' show prfEvalInput;
import 'package:kemlock_core/crypto/bytes.dart';
import 'package:kemlock_core/features/duplicates/duplicate_normalise.dart' show SiteResolver;
import 'package:kemlock_core/features/spaces/space_bridge.dart' show SpaceOnServerNote;
import 'package:kemlock_core/features/spaces/space_head_store.dart';
import 'package:kemlock_core/features/sync/attachment_sync.dart';
import 'package:kemlock_core/features/sync/kemlock/km_account.dart';
import 'package:kemlock_core/features/sync/kemlock/km_api.dart';
import 'package:kemlock_core/features/sync/kemlock/km_approvals.dart';
import 'package:kemlock_core/features/sync/kemlock/km_auth_api.dart';
import 'package:kemlock_core/features/sync/kemlock/km_cache.dart' show kmSentKey;
import 'package:kemlock_core/features/sync/kemlock/km_dedup_api.dart' show KmHints;
import 'package:kemlock_core/features/sync/kemlock/km_device_key.dart';
import 'package:kemlock_core/features/sync/kemlock/km_dpop.dart';
import 'package:kemlock_core/features/sync/kemlock/km_failover.dart' show KmHomeAway;
import 'package:kemlock_core/features/sync/kemlock/km_files.dart' show KmFileStore, kmUnsentFilesOf;
import 'package:kemlock_core/features/sync/kemlock/km_host.dart';
import 'package:kemlock_core/features/sync/kemlock/km_kinds.dart' show kmEntriesOf, kmEntryId;
import 'package:kemlock_core/features/sync/kemlock/km_models.dart';
import 'package:kemlock_core/features/sync/kemlock/km_move.dart';
import 'package:kemlock_core/features/sync/kemlock/km_move_end.dart';
import 'package:kemlock_core/features/sync/kemlock/km_move_old_store.dart';
import 'package:kemlock_core/features/sync/kemlock/km_move_plan.dart';
import 'package:kemlock_core/features/sync/kemlock/km_move_record.dart';
import 'package:kemlock_core/features/sync/kemlock/km_move_server.dart';
import 'package:kemlock_core/features/sync/kemlock/km_move_source.dart';
import 'package:kemlock_core/features/sync/kemlock/km_passkey.dart';
import 'package:kemlock_core/features/sync/kemlock/km_phrase.dart';
import 'package:kemlock_core/features/sync/kemlock/km_reads.dart';
import 'package:kemlock_core/features/sync/kemlock/km_session.dart';
import 'package:kemlock_core/features/sync/kemlock/km_signin.dart';
import 'package:kemlock_core/features/sync/kemlock/km_sso.dart';
import 'package:kemlock_core/features/sync/kemlock/km_sync.dart';
import 'package:kemlock_core/features/sync/kemlock/km_trust.dart';
import 'package:kemlock_core/features/sync/removal_guard.dart';
import 'package:kemlock_core/features/sync/sync.dart';
import 'package:kemlock_core/features/sync/sync_crypto.dart';
import 'package:kemlock_core/features/sync/sync_merge.dart';
import 'package:kemlock_core/features/sync/sync_personal.dart';
import 'package:kemlock_core/features/sync/webdav.dart';
import 'package:kemlock_core/vault/attachment_blob_store.dart';
import 'package:kemlock_core/vault/vault_store.dart';

import 'account/account_context.dart' show maskedFingerprint;
import 'account/kit.dart' show openKitRoot;
import 'account/kit_pieces.dart' show PieceError;
import 'account/register.dart';
import 'entry_names.dart';
import 'failure.dart';
import 'generate.dart' show parseWordList;
import 'item_files.dart' show HeldFiles, PendingFiles;
import 'kemlock_pins.dart';
import 'matching.dart' show isSharedHost;
import 'spaces_service.dart';
import 'vault_service.dart';

part 'account/sync_account.dart';

/// Why [address] can't be signed in to before anything is sent, or null when it is an https address: the sync problem's name
/// (`insecure` for http, [other] for anything else that isn't a URL with a host: `kemlockAddress` for a Klavidor Server's address).
/// The engines check again; this keeps a password from reaching a client at all.
String? addressProblem(Object? address, {String other = 'kemlockAddress'}) {
  if (address is! String) return other;
  final url = Uri.tryParse(address.trim());
  if (url == null || !url.hasScheme) return other;
  if (url.scheme == 'http') return 'insecure';
  return url.scheme == 'https' && url.host.isNotEmpty ? null : other;
}

Map<String, Object?> _refused(String problem) => {'step': 'error', 'problem': problem};

/// Where the vault's sync settings and state are kept, as the app keeps them: sealed in the vault.
const keySyncSettings = 'backmycodes_sync';
const keySyncState = 'backmycodes_sync_state';

/// What an earlier version stored for a sync place that is gone, sealed in the vault.
const _removedPlaceSession = 'backmycodes_vaultwarden';
const _removedPlaceCache = 'backmycodes_vaultwarden_cache';

/// The two tags of the vault's device key. Keys are tagged by vault, as the phone does; there are two so that a new sign-in makes
/// its key beside the one the current session is bound to, which stays good until the new one is done.
List<String> deviceKeyTags(String vaultId) => ['dpop.$vaultId', 'dpop.$vaultId.next'];

/// How one scope's last run went.
class ScopeStatus {
  const ScopeStatus({this.lastSyncAt, this.problem, this.count = 0, this.scope = 0, this.items = const []});

  /// Epoch ms of the last run that went through, or null.
  final int? lastSyncAt;

  /// Why the last try failed, or null when it went through.
  final SyncProblem? problem;

  /// With [SyncProblem.removals], how many entries would go.
  final int count;

  /// With [SyncProblem.removals], how many entries the scope holds (on its larger side): "6 of 22".
  final int scope;

  /// With [SyncProblem.removals], what would go, by name and kind, when the run can tell (a folder's can; the two servers'
  /// engines stop with the count only).
  final List<RemovalItem> items;
}

/// An entry a run stopped by the removal guard would remove, as the "Review" list shows it.
typedef RemovalItem = ({String name, String kind});

/// What each entry of [lists] is called and what kind it is, by id.

/// The most entries a "Review" list names.
const _removalListLimit = 200;

/// A folder's run the removal guard stopped: it knows what would go, which the two servers' engines don't say.
class _FolderRemovals extends KmSyncError {
  _FolderRemovals(int count, int scope, this.items) : super(KmSyncIssue.removals, count: count, scope: scope);

  final List<RemovalItem> items;
}

/// The vault's sealed values as `KmHost` reads and writes them: the session, the account and the cache.
class SealedValues implements KmFlushedValues {
  SealedValues(this.vault, this.session);

  final VaultStore vault;
  final VaultSession session;

  @override
  Future<Object?> load(String key) => vault.loadEncryptedValue(key, session);

  @override
  Future<void> save(String key, Object? value) => vault.saveEncryptedValue(key, value, session);

  @override
  void remove(String key) => vault.removeEncryptedValue(key);

  @override
  Future<void> flush() => vault.flush();
}

/// Holds back a renewal of the session while [stores] says this browser can't keep one. Renewing spends the stored token: a
/// worker stopped before the new one is stored would be left with a spent token, which the server takes once more for a minute
/// only, and after that ends the session.
class RenewsOnlyWhenStored extends http.BaseClient {
  RenewsOnlyWhenStored(this._inner, this.stores);

  final http.Client _inner;
  final Future<bool> Function() stores;

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    final renews = request is http.Request && request.url.path.endsWith('/auth/token') && request.body.contains('"refresh_token"');
    // Not a network error, which would send the sync looking for another server
    if (renews && !await stores()) throw const KmError(KmProblem.server, message: 'the browser has no room to keep a renewed session');
    return _inner.send(request);
  }

  @override
  void close() => _inner.close();
}

/// The hardware's side of "Trust this phone", which a browser has none of: nothing is trusted, so an account opens by an
/// approval from another device or by the master password.
class NoTrust implements KmKeyWrapper {
  const NoTrust();

  @override
  String get protection => DeviceKeyProtection.browser;

  @override
  Future<void> create(String tag) => Future.error(const KmTrustUnavailable());

  @override
  Future<bool> exists(String tag) async => false;

  @override
  Future<Uint8List> wrap(String tag, Uint8List key) => Future.error(const KmTrustUnavailable());

  @override
  Future<Uint8List> unwrap(String tag, Uint8List wrapped) => Future.error(const KmTrustUnavailable());

  @override
  Future<void> delete(String tag) async {}
}

// ─── A sign-in under way ────────────────────────────────────────────────────────────────────────

sealed class _Pending {
  /// Lets go of what it holds: its client, the keys derived from the password, the one-time key of an approval.
  void close();
}

class _PendingKemlock extends _Pending {
  _PendingKemlock({required this.signIn, required this.client, required this.server, required this.email, required this.tag});

  final KmSignIn signIn;
  final http.Client client;
  final Uri server;

  /// The account's address: what was typed, then what the server says once SSO or a passkey has said who signed in.
  String email;
  final String tag;

  /// SSO or a passkey says who signs in, so what was typed (it may be nothing, or another account's) is only a hint.
  var namedByServer = false;

  /// The sign-in the second step is for, or the approval waits on.
  KmSignedIn? signed;
  KmSecondStep? second;
  _Approval? approval;

  /// What an approval opened, held until the person has compared its fingerprint: nothing of it is saved before.
  KmApprovalCompare? compare;

  /// A sign-in with another account, held until the person has said what becomes of the shared items not sent yet.
  KmSignedIn? leaving;

  @override
  void close() {
    approval?.close();
    signIn.close();
    final compared = compare;
    final held = leaving;
    final begun = signed;
    compare = null;
    leaving = null;
    signed = null;
    // Signed in and never confirmed: the session ends, and nothing of the account is kept
    if (compared != null) {
      unawaited(compared.reject().whenComplete(client.close));
    } else if (held != null) {
      held.account?.wipeSecrets();
      unawaited(endSession(held.session).whenComplete(client.close));
    } else if (begun != null) {
      // The server gave tokens and the sign-in stopped before this browser kept them: left as it is, the session stays in the
      // account's list of devices
      unawaited(endSession(begun.session).whenComplete(client.close));
    } else {
      client.close();
    }
  }

  Future<void> endSession(KmSession session) async {
    try {
      await signIn.auth.signOutDevice(server, session.tokens.access, session.deviceId);
    } catch (_) {
      // A server that can't be asked keeps a session whose tokens this browser has thrown away
    }
  }
}

/// A new device's request for approval: the one-time key, the five words and when it started.
class _Approval {
  _Approval({required this.privateKey, required this.ticket, required this.phrase, required this.startedAt});

  final Uint8List privateKey;
  final KmApprovalTicket ticket;
  final String phrase;
  final DateTime startedAt;

  void close() => wipe(privateKey);
}

class _PendingDav extends _Pending {
  _PendingDav({required this.dav, required this.existing, required this.kdf});

  final DavAccount dav;
  final DavFile? existing;
  final Kdf kdf;

  /// What the passphrase opened, once it has: the place to join, kept until the first sync is confirmed.
  SyncTarget? target;

  /// The first sync waits for what becomes of the shared items not sent yet.
  var asked = false;

  @override
  void close() {}
}

/// Sync for the open vault.
class SyncService implements SpacesHost {
  SyncService(this._vault);

  final VaultService _vault;

  SyncSettings _settings = const SyncSettings();
  var _loaded = false;
  Map<String, ScopeState> _states = {};
  final Map<String, ScopeStatus> _status = {};
  var _running = false;
  Future<void>? _current;
  var _again = false;
  RemovalChoice? _removalChoice;

  /// The person said to take what a restored server serves ([acceptRestored]): the next run of the vault's own scope does it first.
  var _acceptRestored = false;

  /// The scopes whose WebDAV file the person said to start again from this browser, each until one run of it has used that.
  final _restartFiles = <String>{};

  /// How many seconds the server wants this browser to wait, when it refused part of the last run for asking too often.
  int? _wait;
  _Pending? _pending;

  final Map<String, KmDpop> _dpops = {};
  KmHost? _kemlock;

  /// The vault's shared spaces, which run as scopes after the vault's own (docs/plans/add-spaces.md).
  late final SpacesService spaces = SpacesService(_vault, this);
  SyncedSpaceAnchorStore? _anchorStore;

  /// What the account's own flows hold between calls (account/sync_account.dart).
  final _accountState = AccountState();

  /// The sealed bytes of the files waiting to be uploaded, which a run with Klavidor Server asks for (item_files.dart). Files the
  /// browser kept in its own store (a vault that synced with WebDAV or nowhere) go up with their items once the vault syncs with
  /// Klavidor Server.
  late final PendingFiles pendingFiles = PendingFiles(fallback: HeldFiles(() => _vault.registry.active, fileBlobs));

  /// The sealed files this browser keeps for the open vault, in IndexedDB: those of a vault that syncs with WebDAV or nowhere.
  late final BlobAttachmentStore fileBlobs = BlobAttachmentStore(_vault.platform.fileBlobs);

  /// The files of the vault's WebDAV scopes: the run uploads the ones the folder lacks and deletes the ones nothing names. A file is
  /// fetched when it is opened, never by the run (`openItemFile`).
  @override
  AttachmentSync filesOn(WebDav dav) => AttachmentSync(webDav: dav, store: fileBlobs, vaultId: _vault.registry.active);

  /// The WebDAV folder that holds the files of [space] (null or empty for the vault's own entries), or null when there is none: the
  /// vault's own entries need a WebDAV place; a space needs to be a WebDAV space that hasn't moved to Klavidor Server.
  DavAccount? davFor(String? space) {
    if (!_loaded) return null;
    if (space == null || space.isEmpty) return _settings.personal?.dav;
    for (final held in _settings.spaces) {
      if (held.id == space && !held.movedToServer) return held.target.dav;
    }
    return null;
  }

  /// What files can do with this vault's sync: 'kemlock' (Klavidor Server holds them), 'webdav' (the folder does), or 'local' (this
  /// browser keeps them, and an export that includes files is the backup).
  String get fileSync => switch (syncPlace) {
    'kemlock' => 'kemlock',
    'webdav' => 'webdav',
    _ => 'local',
  };

  /// Called after a run that merged (item_files.dart takes out the entry of a file that never went up, which only a merge can say),
  /// and, after any run, once the loop is over (custom_fields.dart reads the admin's fields again). Set by the core service.
  Future<void> Function()? afterMerge;
  void Function()? afterRun;

  /// Purges what the Trash holds past its 30 days; run after a merge and after a run of spaces that sync no personal entries.
  Future<void> Function()? afterMergePurge;

  /// Whether the vault's own entries or a space's sync with a place: its Trash is purged after a merge, not when the vault opens.
  bool get syncsAnywhere => _settings.syncsOwnEntries || _settings.spaces.isNotEmpty;

  /// What the popup says once about the place the vault synced with before (`syncRemoved`), until the vault locks or a place is set up.
  String? notice;

  /// Whether a run of this loop merged what it read.
  var _merged = false;

  @override
  KmFileStore get fileStore => pendingFiles;

  CoreDataAccess get _data => CoreDataAccess(_vault);

  DateTime Function() get _clock => _vault.platform.clock;
  VaultStore get _store => _vault.vault;

  KmDeviceInfo _deviceInfo() =>
      KmDeviceInfo(name: _vault.platform.browser.deviceName, kind: 'kemlock-browser', deviceType: _vault.platform.browser.sentDeviceType);

  // ─── Loading ────────────────────────────────────────────────────────

  /// Reads the open vault's sync settings and what each scope held after its last run.
  Future<void> load() async {
    final session = _vault.requireSession();
    final settings = await _store.loadEncryptedValue(keySyncSettings, session);
    final stored = await _store.loadEncryptedValue(keySyncState, session);
    _settings = settings == null ? const SyncSettings() : SyncSettings.fromJson(settings);
    _states = {
      if (stored is Map<String, Object?>)
        for (final MapEntry(:key, :value) in stored.entries)
          if (value is Map<String, Object?>) key: ScopeState.fromJson(value),
    };
    _status.clear();
    // A Vaultwarden the vault synced with before is let go once: the browser has nothing to do with it
    if (_settings.vaultwarden != null) await _forgetRemovedPlace();
    // Whether a move that stopped is waiting, which the status says (it can't read the record itself)
    try {
      _accountState.moveUnfinished = kmMoveUnfinished(await KmMoveStore(SealedValues(_store, session)).load());
    } catch (_) {
      _accountState.moveUnfinished = false;
    }
    _loaded = true;
  }

  /// Drops what an earlier version kept of a sync place this one doesn't have: its settings, the scope's state, its session and
  /// its cache. Said to the person once, by [notice].
  Future<void> _forgetRemovedPlace() async {
    _store.removeEncryptedValue(_removedPlaceSession);
    _store.removeEncryptedValue(_removedPlaceCache);
    _states.remove(vaultwardenScope);
    await _saveStates();
    await _saveSettings(_settings.copyWith(vaultwarden: null));
    notice = 'syncRemoved';
  }

  /// Forgets everything when the vault locks: a sign-in under way is dropped, and so are the hosts.
  void unload() {
    _loaded = false;
    notice = null;
    _settings = const SyncSettings();
    _states = {};
    _status.clear();
    _removalChoice = null;
    _acceptRestored = false;
    _restartFiles.clear();
    kemlockHints = null;
    _dropPending();
    _accountState.reset();
    _kemlock?.dispose();
    _kemlock = null;
    _dpops.clear();
    pendingFiles.clear();
    spaces.unload();
  }

  void _dropPending() {
    _pending?.close();
    _pending = null;
  }

  Future<void> _saveSettings(SyncSettings next) async {
    await _store.saveEncryptedValue(keySyncSettings, next.toJson(), _vault.requireSession());
    _settings = next;
    await _vault.store.flush();
  }

  Future<void> _saveStates() async {
    await _store.saveEncryptedValue(keySyncState, {
      for (final MapEntry(:key, :value) in _states.entries) key: value.toJson(),
    }, _vault.requireSession());
    await _vault.store.flush();
  }

  Future<void> _forgetScope(String scope) async {
    _restartFiles.remove(scope);
    _states.remove(scope);
    _status.remove(scope);
    await _saveStates();
  }

  // ─── Status ─────────────────────────────────────────────────────────

  /// Where the vault syncs and how the last run went, or null when it syncs nowhere.
  Map<String, Object?>? status() {
    if (!_loaded) return null;
    final (:place, :scope, :server, :account, :device) = switch (_settings) {
      SyncSettings(:final kemlock?) => (
        place: 'kemlock',
        scope: kemlockScope,
        server: kemlock.home.url,
        account: kemlock.email,
        device: _vault.platform.browser.deviceName,
      ),
      SyncSettings(:final personal?) => (
        place: 'webdav',
        scope: personalScope,
        server: personal.dav.url,
        account: personal.dav.username,
        device: null,
      ),
      _ => (place: '', scope: '', server: '', account: null, device: null),
    };
    if (place.isEmpty) return null;
    final status = _status[scope];
    final lastSync = status?.lastSyncAt ?? _states[scope]?.lastSyncAt;
    // A space that stopped on a restored server is said here too: this is where the person takes the server's copy
    final problem = status?.problem ?? (place == 'kemlock' && spaces.anyRestored ? SyncProblem.kemlockOlder : null);
    // A move that stopped keeps the vault's own entries from syncing, and the status says so
    final stopped = place == 'kemlock' && _accountState.moveUnfinished;
    final (:blocked, :unsent) = _notStoredThere();
    return {
      'place': place,
      'blockedItems': ?(blocked.isEmpty ? null : blocked),
      'unsentFiles': ?(unsent.isEmpty ? null : unsent),
      // Where files are kept: Klavidor Server, the WebDAV folder, or this browser alone
      'fileSync': fileSync,
      'server': server,
      'account': ?account,
      'deviceName': ?device,
      'lastSync': ?lastSync,
      'running': _running,
      'problem': ?(stopped ? 'moveUnfinished' : problem?.name),
      'retryAfter': ?_wait,
      'againIn': ?spaces.lastRunOwed?.inSeconds,
      'pendingRemovals': ?(problem == SyncProblem.removals ? status?.count : null),
      'scopeSize': ?(problem == SyncProblem.removals && (status?.scope ?? 0) > 0 ? status?.scope : null),
      'pendingRemovalItems': ?(problem == SyncProblem.removals && (status?.items.isNotEmpty ?? false)
          ? [
              for (final item in status!.items) {'name': item.name, 'kind': item.kind},
            ]
          : null),
    };
  }

  /// By name, the entries and files the place refused to store at the last runs: they are in this browser only.
  ({List<String> blocked, List<String> unsent}) _notStoredThere() {
    final blockedIds = <String>{};
    final fileIds = <String>{};
    for (final state in _states.values) {
      blockedIds.addAll(kmBlockedItemsOf(state.extra));
      fileIds.addAll(kmUnsentFilesOf(state.extra));
    }
    if ((blockedIds.isEmpty && fileIds.isEmpty) || _vault.session == null) return (blocked: const [], unsent: const []);
    final names = entryNames(_vault.lists);
    final files = {
      for (final note in _vault.lists.notes)
        for (final file in note.files) file.id: file.name,
      for (final item in _vault.lists.files) item.file.id: item.file.name,
    };
    return (blocked: [for (final id in blockedIds) ?names[id]?.name], unsent: [for (final id in fileIds) ?files[id]]);
  }

  Map<String, Object?> _statusOrDone() => status() ?? (throw const CoreFailure(CoreFailure.invalid, 'sync is off'));

  // ─── Sign-in steps ─────────────────────────────────────────────────

  Map<String, Object?> _done() => {'step': 'done', 'status': _statusOrDone()};

  /// An engine's failure as the step the sign-in ends with. [code]: it answers a second step, so a refusal is about the code or
  /// the key, not about a session: there is none yet.
  Map<String, Object?> _errorStep(Object error, {bool code = false}) {
    final failure = kmSignInFailure(error);
    final String problem;
    String? message;
    switch (failure) {
      // The server's key is not the one this browser holds it to: said apart, since the person may know why
      case KmSignInError(issue: KmSignInIssue.downgrade, :final detail) when _identityChanged.contains(detail):
        problem = 'serverIdentity';
        message = null;
      case KmSignInError(:final issue, :final detail):
        problem = issue.name;
        message = detail;
      case KmError(problem: KmProblem.auth):
        problem = code ? 'wrongCode' : KmSignInIssue.wrongPassword.name;
        message = null;
      case KmError(problem: KmProblem.rateLimited):
        problem = 'rateLimited';
        message = null;
      case CoreFailure():
        throw failure;
      default:
        problem = problemOf(failure).name;
        message = null;
    }
    return {'step': 'error', 'problem': problem, 'message': ?message};
  }

  /// Runs a step, and says how it failed as the step it ends with. A sign-in's first step that fails ends it; an answer that
  /// fails ([keep]: a wrong code, a wrong passphrase) leaves the sign-in waiting for another, unless the second step came too
  /// late, which only a sign-in started again can pass.
  Future<Map<String, Object?>> _guard(Future<Map<String, Object?>> Function() step, {bool keep = false, bool code = false}) {
    final run = _guarded(step, keep: keep, code: code);
    _underWay = run.then<void>((_) {}, onError: (Object _) {});
    return run;
  }

  /// The last step of a sign-in: done once it has ended.
  Future<void>? _underWay;

  /// The setup page left the sign-in (closed, or gone back from a waiting step): a session the server gave for it and this
  /// browser never kept is ended. A step still running is waited for, so a session being kept is not ended under it; a
  /// sign-in started meanwhile is left alone.
  Future<void> cancelSignIn() async {
    final step = _underWay;
    if (step != null) await step;
    if (identical(step, _underWay)) _dropPending();
  }

  Future<Map<String, Object?>> _guarded(Future<Map<String, Object?>> Function() step, {required bool keep, required bool code}) async {
    try {
      return await step();
    } on CoreFailure {
      rethrow;
    } catch (error) {
      final tooLate = switch (kmSignInFailure(error)) {
        KmSignInError(issue: KmSignInIssue.challengeExpired) => true,
        _ => false,
      };
      if (!keep || tooLate) _dropPending();
      return _errorStep(error, code: code);
    }
  }

  /// A step that was answered when none is under way.
  CoreFailure get _noStep => const CoreFailure(CoreFailure.invalid, 'no sign-in is waiting for an answer');

  Future<Map<String, Object?>> answer(Map<String, Object?> answer) async {
    _vault.requireSession();
    final pending = _pending;
    final step = answer['step'];
    if (pending == null) throw _noStep;
    return _guard(
      () async {
        if (step == 'unsent') return _answerUnsent(pending, answer['choice']);
        switch (pending) {
          case _PendingKemlock():
            return _answerKemlock(pending, answer);
          case _PendingDav():
            return switch (step) {
              'passphrase' => _answerDav(pending, answer['passphrase'] as String? ?? ''),
              'firstSync' => _firstSyncDav(pending, go: answer['go'] == true),
              _ => throw _noStep,
            };
        }
      },
      keep: true,
      code: step == 'second',
    );
  }

  /// Leaving the Klavidor Server account takes the shared spaces' items off this browser. What waits is sent by one run
  /// first; what still has not gone is answered by space, empty when nothing would be lost.
  Future<List<Map<String, Object?>>> _unsentOnLeaving() async {
    if ((await spaces.unsentServerItems()).isEmpty) return const [];
    try {
      await syncNow();
    } catch (_) {
      // A run that does not go through is what leaves them unsent: they are listed
    }
    _vault.requireSession();
    return spaces.unsentServerItems();
  }

  /// What the person said of the items not sent: `keep` (into their own vault) and `leave` go on with the sign-in that
  /// leaves the account, anything else drops it and stays.
  Future<Map<String, Object?>> _answerUnsent(_Pending pending, Object? choice) {
    final held = pending is _PendingKemlock ? pending.leaving : null;
    if (held == null && !(pending is _PendingDav && pending.asked)) throw _noStep;
    if (choice != 'keep' && choice != 'leave') {
      _dropPending();
      return Future.value({'step': 'error', 'problem': 'cancelled'});
    }
    final spaceItems = choice as String;
    switch (pending) {
      case _PendingDav():
        return _firstSyncDav(pending, go: true, spaceItems: spaceItems);
      case _PendingKemlock():
        return _finishLeaving(pending, held!, spaceItems);
    }
  }

  Future<Map<String, Object?>> _finishLeaving(_PendingKemlock pending, KmSignedIn held, String spaceItems) async {
    // Not held while it goes on: dropping the sign-in now mustn't end the session that is being kept
    pending.leaving = null;
    pending.signed = null;
    try {
      return await _finishKemlock(pending, held.session, held.account!, spaceItems: spaceItems);
    } catch (_) {
      // The question can be answered again, and dropping the sign-in ends the session
      if (identical(_pending, pending)) pending.leaving = held;
      rethrow;
    }
  }

  // ─── Klavidor Server ─────────────────────────────────────────────────

  Future<_PendingKemlock> _startKemlock(String address, String email) async {
    _dropPending();
    final server = kmServerUrl(address);
    final tag = await _spareDeviceKeyTag();
    final key = await _vault.platform.deviceKeys.create(tag);
    final proofs = _dpops[tag] = KmDpop(key, clock: _clock);
    final client = _vault.platform.clientFor(null);
    final account = email.trim();
    final pins = kemlockPins();
    final signIn = KmSignIn(
      api: KmApi(client, proofs: proofs, clock: _clock),
      server: server,
      device: _deviceInfo(),
      opaque: OpaqueKmOpaque(),
      deviceKey: {'protection': DeviceKeyProtection.browser, 'tag': tag},
      minAuthProtocolVersion: await pins.minAuthProtocolVersion(server, account),
      rememberAuthProtocolVersion: (version) => pins.pinAuthProtocolVersion(server, account, version),
      pinnedOpaque2ServerKey: await pins.opaque2ServerKey(server),
      rememberOpaque2ServerKey: (identity) => pins.pinOpaque2ServerKey(server, identity),
      clock: _clock,
    );
    final pending = _PendingKemlock(signIn: signIn, client: client, server: server, email: account, tag: tag);
    _pending = pending;
    try {
      await signIn.ways(pending.email);
    } catch (_) {
      _dropPending();
      rethrow;
    }
    return pending;
  }

  /// The sign-in [pending] started again with the master password, for the address the server gave.
  Future<_PendingKemlock> _restart(_PendingKemlock pending) async {
    if (pending.signed case final signed?) {
      pending.signed = null;
      await pending.endSession(signed.session);
    }
    return _startKemlock(pending.server.toString(), pending.email);
  }

  /// What the open vault holds a server's sign-in to.
  KemlockPins kemlockPins() => KemlockPins(SealedValues(_store, _vault.requireSession()), flush: _vault.store.flush);

  /// The tag a new sign-in makes its device key under: the one the stored session isn't bound to. A sign-in that is abandoned, or
  /// refused, then leaves the working session and its key as they were.
  Future<String> _spareDeviceKeyTag() async {
    final held = await SealedValues(_store, _vault.requireSession()).load(keyKemlockSession);
    final key = held is Map<String, Object?> ? held['deviceKey'] : null;
    final inUse = key is Map<String, Object?> ? key['tag'] : null;
    return deviceKeyTags(_vault.registry.active).firstWhere((tag) => tag != inUse);
  }

  /// What core's sign-in says when the server's identity is not the pinned one. A signature that doesn't verify is not said so:
  /// every sign-in reads the server's configuration first, so a changed key is named as one.
  static const _identityChanged = {'opaque2 server identity key changed'};

  /// Forgets what this browser holds the server at [address] to be, when the person says it was set up again.
  Future<void> forgetServerIdentity(Object? address) async {
    _vault.requireSession();
    if (addressProblem(address) != null) throw const CoreFailure(CoreFailure.invalid, 'not a server address');
    await kemlockPins().forgetOpaque2ServerKey(kmServerUrl(address! as String));
  }

  /// Deletes the vault's device keys, but for [keep].
  Future<void> _deleteDeviceKeys({String? keep}) async {
    for (final tag in deviceKeyTags(_vault.registry.active)) {
      if (tag == keep) continue;
      _dpops.remove(tag);
      await _vault.platform.deviceKeys.delete(tag);
    }
  }

  Future<Map<String, Object?>> signInKemlock(Map<String, Object?> input) async {
    _vault.requireSession();
    final refused = addressProblem(input['server']);
    if (refused != null) return _refused(refused);
    return _guard(() async {
      final pending = await _startKemlock(input['server']! as String, input['email']! as String);
      return _afterKemlock(pending, await pending.signIn.password(pending.email, input['password']! as String));
    });
  }

  /// "Continue with SSO": the browser's own sign-in flow on the provider the server names, and then the account's keys.
  Future<Map<String, Object?>> signInKemlockSso(Map<String, Object?> input) async {
    _vault.requireSession();
    final refused = addressProblem(input['server']);
    if (refused != null) return _refused(refused);
    return _guard(() async {
      final redirect = _vault.platform.ssoRedirect;
      if (redirect == null) throw const CoreFailure(CoreFailure.unavailable, 'the browser gave no sign-in address');
      final pending = await _startKemlock(input['server']! as String, (input['email'] as String?) ?? '')
        ..namedByServer = true;
      try {
        return await _afterKemlock(pending, await kmSsoSignIn(pending.signIn, _vault.platform.browserAuth, returnTo: redirect));
      } on KmError catch (error) {
        // The server's list of extensions that may end an SSO trip (KEMLOCK_BROWSER_EXTENSION_IDS) doesn't name this one
        if (error.status == 400 && (error.message ?? '').contains('redirect')) {
          _dropPending();
          return {'step': 'error', 'problem': 'ssoRedirect'};
        }
        rethrow;
      }
    });
  }

  /// A passkey or security key with its PRF, asked in a page of the extension (design decision 13).
  Future<Map<String, Object?>> signInKemlockPasskey(Map<String, Object?> input) async {
    _vault.requireSession();
    final refused = addressProblem(input['server']);
    if (refused != null) return _refused(refused);
    return _guard(() async {
      final asserter = _vault.platform.passkeys;
      if (asserter == null) throw const CoreFailure(CoreFailure.unavailable, 'the browser gave no passkey page');
      final pending = await _startKemlock(input['server']! as String, (input['email'] as String?) ?? '')
        ..namedByServer = true;
      return _afterKemlock(pending, await kmPasskeySignIn(pending.signIn, asserter, pending.email, prfEvalInput));
    });
  }

  Future<Map<String, Object?>> _afterKemlock(_PendingKemlock pending, KmSignInStep step) async {
    switch (step) {
      case KmSecondStep():
        pending.second = step;
        return _secondStepOfKemlock(step);
      case KmSignedIn():
        pending.signed = step;
        if (pending.namedByServer) pending.email = await _accountEmail(pending, step.session);
        var account = step.account;
        // An account with no keys yet is one only the web vault or the phone makes: a browser holds no hardware key to
        // keep the copy that opens it (the sign-in says so)
        if (account == null && step.newAccount) {
          account = await pending.signIn.enrolKeys(
            step.session,
            KmTrust(wrapper: const NoTrust()),
            kmTrustTag(_vault.registry.active, step.session.userId),
            newAccount: true,
          );
        }
        if (account != null) return _finishKemlock(pending, step.session, account);
        return _openKemlock(pending);
    }
  }

  /// The address of the account that signed in, which a request for approval and this browser's settings name. What was typed
  /// stands only when the server gives none.
  Future<String> _accountEmail(_PendingKemlock pending, KmSession session) async {
    try {
      final profile = await pending.signIn.api.call('GET', pending.server, '/account/profile', token: session.tokens.access);
      if (profile?['email'] case final String email when email.isNotEmpty) return email;
    } on KmError {
      if (pending.email.isEmpty) rethrow;
    }
    return pending.email;
  }

  Map<String, Object?> _secondStepOfKemlock(KmSecondStep step) => kmSecondStepView(step);

  static const _secondMethods = kmSecondMethods;

  /// An account that signed in and doesn't open yet: an approval from another device, the five words of which both show, or
  /// the master password.
  Future<Map<String, Object?>> _openKemlock(_PendingKemlock pending) async {
    final words = _data.approvalWords;
    if (words == null) return {'step': 'masterPassword'};
    final approval = pending.approval ??= await _askApproval(pending, words);
    return {'step': 'approval', 'phrase': approval.phrase.split(' '), 'requestId': approval.ticket.id};
  }

  Future<_Approval> _askApproval(_PendingKemlock pending, List<String> words) async {
    final pair = await Kx1.generate();
    final phrase = approvalPhrase(pair.publicKey, words);
    final ticket = await pending.signIn.auth.approvalRequest(pending.server, pending.email, pair.publicKey, pending.signIn.device);
    if (!phrasesAgree(phrase, ticket.phrase)) {
      wipe(pair.privateKey);
      throw const KmApprovalError(KmApprovalIssue.phraseMismatch);
    }
    return _Approval(privateKey: pair.privateKey, ticket: ticket, phrase: phrase, startedAt: _clock());
  }

  /// The security key as a second step: the server's options for the account's keys, the key asked in the page of the extension that
  /// the passkey sign-in uses (the server's own connector page, which sets the relying party), and its credential sent as the answer.
  Future<Map<String, Object?>> _answerSecurityKey(_PendingKemlock pending) async {
    final asserter = _vault.platform.passkeys;
    if (asserter == null) throw const CoreFailure(CoreFailure.unavailable, 'the browser gave no passkey page');
    final options = await pending.signIn.securityKeyOptions();
    final assertion = await asserter.assertion(options, prfEvalInput, pending.server);
    final prf = assertion.prfOutput;
    if (prf != null) wipe(prf);
    return _afterKemlock(pending, await pending.signIn.securityKeyStep(kmPasskeyCredential(assertion)));
  }

  Future<Map<String, Object?>> _answerKemlock(_PendingKemlock pending, Map<String, Object?> answer) async {
    switch (answer['step']) {
      case 'second':
        final method = _secondMethods.entries.where((entry) => entry.value == answer['method']).firstOrNull?.key;
        if (method == null) throw const CoreFailure(CoreFailure.invalid, 'a second step the server does not offer here');
        final code = (answer['code'] as String? ?? '').trim();
        if (method == 'webauthn') return _answerSecurityKey(pending);
        if (method == 'email' && code.isEmpty) {
          // Asking for the code: the server mails it, and the step is the same
          await pending.signIn.sendEmailCode();
          return _secondStepOfKemlock(pending.second!);
        }
        return _afterKemlock(pending, await pending.signIn.secondStep(method, code));
      case 'recoveryKit':
        return _openWithKit(this, pending, [for (final piece in answer['pieces'] as List<Object?>? ?? const []) piece as String]);
      case 'masterPassword':
        // The master password opens the account: a sign-in again, which opens it by the password
        pending.approval?.close();
        pending.approval = null;
        // An address the server gave: what this browser remembers of that account's sign-ins is read for it first
        final again = pending.namedByServer ? await _restart(pending) : pending;
        return _afterKemlock(again, await again.signIn.password(again.email, answer['password'] as String? ?? ''));
      case 'compare':
        final held = pending.compare;
        if (held == null) throw _noStep;
        // The groups core picked, as the approving device shows them: without them, the root key may be one a server
        // made. One answer only
        final KmSignedIn signed;
        try {
          signed = await held.confirm([
            for (final group in answer['groups'] as List<Object?>? ?? const []) (group as String).replaceAll(RegExp(r'\s'), ''),
          ]);
        } on KmApprovalError {
          // The session ended with the answer
          pending.compare = null;
          pending.signed = null;
          return _refuseCompare();
        }
        pending.compare = null;
        return _finishKemlock(pending, signed.session, signed.account!);
      case 'rejectCompare':
        if (pending.compare == null) throw _noStep;
        return _refuseCompare();
      case 'approval':
        if (pending.compare case final held?) return _compareStep(held);
        final approval = pending.approval;
        if (approval == null) return _openKemlock(pending);
        return _pollApproval(pending, approval);
    }
    throw _noStep;
  }

  /// The account an approval opened, shown by its fingerprint for the person to compare with the approving device's. The
  /// groups to type are left out of it, so the page never holds the answer.
  Map<String, Object?> _compareStep(KmApprovalCompare compare) => {
    'step': 'compare',
    'fingerprint': maskedFingerprint(compare.fingerprint, compare.asked),
    'asked': compare.asked,
  };

  /// The fingerprints differ: the sign-in is dropped, its session ended, and nothing was saved.
  Map<String, Object?> _refuseCompare() {
    _dropPending();
    return {'step': 'error', 'problem': 'approvalMismatch'};
  }

  /// One look at the request: the five words again while nobody has answered, the account once approved.
  Future<Map<String, Object?>> _pollApproval(_PendingKemlock pending, _Approval approval) async {
    if (_clock().difference(approval.startedAt) > approvalLifetime) {
      approval.close();
      pending.approval = null;
      return {'step': 'error', 'problem': 'approvalExpired'};
    }
    final KmApprovalPoll poll;
    try {
      poll = await pending.signIn.auth.approvalPoll(pending.server, approval.ticket.id);
    } on KmError catch (e) {
      // A hiccup in the connection doesn't end a wait that has minutes left
      if (e.problem != KmProblem.network) rethrow;
      return {'step': 'approval', 'phrase': approval.phrase.split(' '), 'requestId': approval.ticket.id};
    }
    switch (poll.status) {
      case 'approved':
        final sealed = poll.sealedKey;
        if (sealed == null) throw const KmSignInError(KmSignInIssue.unreadable, detail: 'approved with no key');
        final compare = await kmOpenApproval(
          pending.signIn,
          requestId: approval.ticket.id,
          privateKey: approval.privateKey,
          sealedKey: sealed,
          accountId: poll.accountId ?? pending.signed?.session.userId,
        );
        pending.approval = null;
        approval.close();
        pending.compare = compare;
        return _compareStep(compare);
      case 'denied':
        approval.close();
        pending.approval = null;
        return {'step': 'error', 'problem': 'approvalDenied'};
      case 'expired' || 'used':
        approval.close();
        pending.approval = null;
        return {'step': 'error', 'problem': 'approvalExpired'};
    }
    return {'step': 'approval', 'phrase': approval.phrase.split(' '), 'requestId': approval.ticket.id};
  }

  Future<Map<String, Object?>> _finishKemlock(_PendingKemlock pending, KmSession session, KmAccount account, {String? spaceItems}) async {
    // Another account takes this one's place: ask before anything of the old sign-in is replaced, which the run needs
    if (_settings.kemlock case final old? when old.accountId != session.userId && spaceItems == null) {
      final unsent = await _unsentOnLeaving();
      if (unsent.isNotEmpty) {
        if (!identical(_pending, pending)) {
          account.wipeSecrets();
          unawaited(pending.endSession(session));
          throw _noStep;
        }
        pending.leaving = KmSignedIn(session: session, account: account);
        return {'step': 'unsent', 'spaces': unsent};
      }
    }
    // The session this one replaces is ended on the server, while its key and tokens are still here
    // The files of the items kept from the account that is left are fetched while its session still is one
    if (_settings.kemlock case final old? when old.accountId != session.userId && spaceItems == 'keep') {
      await spaces.holdKeptFiles();
    }
    if (_settings.kemlock case final old? when old.deviceId != session.deviceId) {
      try {
        await _kmHost().signOut(old);
      } catch (_) {
        // It stays in the account's list of devices, where the person can end it
      }
    }
    final values = SealedValues(_store, _vault.requireSession());
    // Dropped while the above went on (cancelled, locked, another sign-in started): nothing of it is kept
    if (!identical(_pending, pending)) {
      account.wipeSecrets();
      unawaited(pending.endSession(session));
      throw _noStep;
    }
    // From here the session is kept: dropping the sign-in mustn't end it
    final begun = pending.signed;
    pending.signed = null;
    try {
      await kmKeepSignIn(values, KmSignedIn(session: session, account: account));
    } catch (_) {
      pending.signed = begun;
      rethrow;
    }
    // The session before this one is replaced: its key goes
    await _deleteDeviceKeys(keep: pending.tag);
    final target = KemlockTarget(
      accountId: session.userId,
      email: pending.email,
      servers: [KemlockServer(url: pending.server.toString())],
      deviceId: session.deviceId,
    );
    pending.close();
    _pending = null;
    // Another account takes this one's place: the server spaces' items of the one before go with it
    if (_settings.kemlock case final old? when old.accountId != session.userId) {
      await spaces.forgetServerSpaces(keepUnsent: spaceItems == 'keep');
    }
    // A vault that syncs with WebDAV moves into Klavidor Server before the old store is let go
    final move = await _holdForMove(this, target);
    if (move != null) return move;
    await _forgetScope(kemlockScope);
    await _replacePlaces(_settings.copyWith(personal: null, kemlock: target));
    return _done();
  }

  /// Saves [next] as the one place the browser syncs with: the other places it had are left, and the sessions with them.
  Future<void> _replacePlaces(SyncSettings next) async {
    notice = null;
    _kemlock?.dispose();
    _kemlock = null;
    await _saveSettings(next);
  }

  // ─── WebDAV ─────────────────────────────────────────────────────────

  Future<Map<String, Object?>> signInWebdav(Map<String, Object?> input) async {
    _vault.requireSession();
    final refused = addressProblem(input['folder'], other: 'folder');
    if (refused != null) return _refused(refused);
    return _guard(() async {
      _dropPending();
      final dav = DavAccount(
        url: input['folder']! as String,
        username: input['username']! as String,
        password: input['password']! as String,
      );
      final client = _vault.platform.clientFor(null);
      try {
        final existing = await WebDav(client).readFile(dav, syncFile);
        // Joining an existing sync: its salt gives the same key, and the file proves the passphrase. A space's file has no
        // passphrase salt, and isn't this folder's vault sync
        final kdf = existing != null ? readKdf(existing.text) : newKdf();
        if (kdf == null) throw const SyncFileError(SyncFileProblem.format);
        _pending = _PendingDav(dav: dav, existing: existing, kdf: kdf);
      } finally {
        client.close();
      }
      return {'step': 'passphrase'};
    });
  }

  Future<Map<String, Object?>> _answerDav(_PendingDav pending, String passphrase) async {
    if (passphrase.length < 8) return {'step': 'error', 'problem': 'shortPassphrase'};
    final key = await deriveSyncKey(passphrase, pending.kdf);
    final existing = pending.existing;
    // The file proves the passphrase: a wrong one throws here, and nothing is stored
    final doc = existing == null ? const SyncDoc() : await decryptSyncFile(existing.text, key);
    pending.target = SyncTarget(dav: pending.dav, file: syncFile, key: b64(key), kdf: pending.kdf);
    // What the first sync does, before it runs (spec): the entries it brings, and the ones it takes off
    final here = _vault.lists.ids.toSet();
    final gone = {for (final tombstone in doc.deleted) tombstone.id};
    return {
      'step': 'firstSync',
      'adds': doc.ids.where((id) => !here.contains(id)).length,
      'removes': here.where(gone.contains).length,
      // The switch signs this browser out of Klavidor Server, which the page says before it is agreed to
      if (_settings.kemlock != null) 'leaves': true,
    };
  }

  Future<Map<String, Object?>> _firstSyncDav(_PendingDav pending, {required bool go, String? spaceItems}) async {
    final target = pending.target;
    if (target == null) throw _noStep;
    if (!go) {
      _dropPending();
      return {'step': 'error', 'problem': 'cancelled'};
    }
    if (_settings.kemlock != null && spaceItems == null) {
      final unsent = await _unsentOnLeaving();
      if (unsent.isNotEmpty) {
        if (!identical(_pending, pending)) throw _noStep;
        pending.asked = true;
        return {'step': 'unsent', 'spaces': unsent};
      }
    }
    pending.close();
    _pending = null;
    // A browser that leaves Klavidor Server signs out of it: a session kept there would be one nothing here can end
    if (_settings.kemlock case final old?) await _leaveKemlock(old, keepUnsent: spaceItems == 'keep');
    await _forgetScope(personalScope);
    await _replacePlaces(_settings.copyWith(personal: target, kemlock: null));
    return _done();
  }

  /// Reads the server's own answer about itself, before any password is asked for (browser-sync spec: "The server is checked
  /// first"): a Klavidor Server's `/kem/v1/config`. The problem is the sync problem the setup says.
  Future<Map<String, Object?>> checkServer(String server) async {
    final refused = addressProblem(server);
    if (refused != null) return {'ok': false, 'problem': refused};
    final client = _vault.platform.clientFor(null);
    try {
      await KmApi(client, clock: _clock).config(kmServerUrl(server));
      return {'ok': true};
    } on CoreFailure {
      rethrow;
    } catch (error) {
      return {'ok': false, 'problem': problemOf(error).name};
    } finally {
      client.close();
    }
  }

  // ─── Runs ───────────────────────────────────────────────────────────

  /// The proofs a session's device key signs, found again by its reference.
  Future<KmProofs?> _proofsFor(KmSession session) async {
    final tag = session.deviceKey?['tag'];
    if (tag is! String) return null;
    final cached = _dpops[tag];
    if (cached != null) return cached;
    final key = await _vault.platform.deviceKeys.open(tag);
    return key == null ? null : _dpops[tag] = KmDpop(key, clock: _clock);
  }

  /// Whether this browser's storage takes a write now, one of about the size a session is.
  Future<bool> storesWrites() async {
    const probe = '${storagePrefix}storage_probe';
    try {
      _vault.store.setItem(probe, 'x' * 8192);
      await _vault.store.flush();
      return true;
    } on StorageWriteError {
      return false;
    } finally {
      _vault.store.removeItem(probe);
    }
  }

  KmHost _kmHost() => _kemlock ??= KmHost(
    values: SealedValues(_store, _vault.requireSession()),
    clientFor: (pin) => RenewsOnlyWhenStored(_vault.platform.clientFor(pin), storesWrites),
    proofsFor: _proofsFor,
    // The files waiting to go up; a run fetches none (`fetchMissing: false`: they are opened on demand)
    fileStore: pendingFiles,
    fetchMissing: false,
    // The anchors of the account's spaces travel with the vault's own scope, as the phone's do
    anchors: kmAnchorsOf(anchors, _vault.requireSession()),
    clock: _clock,
    reads: KmReads(clock: _clock),
    // Server matching (the duplicate cleaner): how a login's site is read for its `cred` tags, what the server suggested, and the
    // switch following the server's
    dedupSites: () async => SiteResolver(registrable: _vault.matcher.registrable, isShared: isSharedHost),
    onHints: (hints) => kemlockHints = hints,
    onMatching: _followMatching,
    onList: _followServers,
    // A renewed session is stored before it is used: the server has taken the old token by then
    flush: _vault.store.flush,
  );

  /// Waits, briefly, for a session renewal under way to be stored: a lock that wiped the key from under it would end the
  /// session.
  Future<void> settle() async {
    try {
      await _kemlock?.settle().timeout(const Duration(seconds: 3));
    } catch (_) {
      // The lock goes ahead
    }
  }

  // ─── Spaces (docs/plans/add-spaces.md) ──────────────────────────────

  @override
  KemlockTarget? get kemlockTarget => _settings.kemlock;

  @override
  SyncSettings get syncSettings => _settings;

  @override
  Future<void> saveSyncSettings(SyncSettings next) => _saveSettings(next);

  @override
  Map<String, ScopeState> get scopeStates => _states;

  @override
  Future<void> saveScopeStates() => _saveStates();

  @override
  Future<T> withAccount<T>(Future<T> Function(KmConnection connection, KmAccount account) action) {
    final target = _settings.kemlock;
    if (target == null) throw const CoreFailure(CoreFailure.invalid, 'the vault does not sync with Klavidor Server');
    return _kmHost().withAccount(target, action);
  }

  @override
  Future<Uint8List?> copyKey() => _kmHost().copyKey();

  @override
  String? homeAway() {
    final target = _settings.kemlock;
    if (target == null) return null;
    try {
      _kmHost().requireHome(target);
      return null;
    } on KmHomeAway {
      // The name of the home, which is what the person waits for, not of the replica in use
      return _kmHost().homeUrl(target).host;
    }
  }

  @override
  Uri homeUrl() => _kmHost().homeUrl(_settings.kemlock ?? (throw const CoreFailure(CoreFailure.invalid, 'no Klavidor Server account')));

  @override
  Future<KeyBundle?> ownBundle() => _kmHost().ownBundle();

  @override
  SpaceAnchorStorage get anchors =>
      _anchorStore ??= SyncedSpaceAnchorStore(_store, syncs: () => _settings.personal != null || _settings.kemlock != null);

  @override
  http.Client clientFor() => _vault.platform.clientFor(null);

  /// Runs the spaces' scopes alone (a vault that syncs nowhere else, or the person's "Refresh").
  Future<void> syncSpacesNow() async {
    _vault.requireSession();
    _readAll = true;
    if (_running) {
      _again = true;
      await _current;
      return;
    }
    final run = _current = _runLoop();
    await run;
  }

  /// Added by sends. What Sends need of the sync (sends.dart): Klavidor Server's host and target, or null when the vault doesn't
  /// sync with one (or sync isn't loaded).
  ({KmHost host, KemlockTarget target})? get kemlockPlace {
    final target = _settings.kemlock;
    return !_loaded || target == null ? null : (host: _kmHost(), target: target);
  }

  /// Added by sends. The place the vault's own entries sync with, by the name `status` gives it, or null when sync is off.
  String? get syncPlace {
    if (!_loaded) return null;
    if (_settings.kemlock != null) return 'kemlock';
    return _settings.personal != null ? 'webdav' : null;
  }

  /// The server's groups of the vault's logins as the last run on the home read them, or null before one, with matching off, and
  /// once the vault locks. The cleaner opens the items and compares them before it shows any (tools).
  KmHints? kemlockHints;

  /// The host that runs Klavidor Server's calls for the open vault, for what happens outside a sync run (tools).
  KmHost kemlockHost() => _kmHost();

  /// Keeps [next] as the Klavidor Server settings (tools: the matching switch).
  Future<void> saveKemlockTarget(KemlockTarget next) => _saveSettings(_settings.copyWith(kemlock: next));

  /// The servers that hold the vault changed: a copy was added or ended, or the home moved. The settings keep the list, since the
  /// browser stops this script whenever it is idle, and a vault whose home is down is opened from the copy it knew.
  Future<void> _followServers(KemlockTarget next) async {
    final target = _settings.kemlock;
    if (target == null || target.accountId != next.accountId || target.deviceId != next.deviceId) return;
    try {
      await _saveSettings(
        _settings.copyWith(
          kemlock: target.copyWith(servers: next.servers, homeEpoch: next.homeEpoch),
        ),
      );
    } catch (_) {
      // The vault locked meanwhile, or the browser's storage is full: the next run reads the list again
    }
  }

  /// Matching turned off on another device is off here too: the phone's switch follows the server's.
  void _followMatching(bool enabled) {
    final target = _settings.kemlock;
    if (!enabled && target != null && target.matching) {
      unawaited(_saveSettings(_settings.copyWith(kemlock: target.copyWith(matching: false))));
    }
  }

  /// Whether the next pass reads every server space, or only those that changed ([SpaceRuns]).
  var _readAll = true;

  /// Runs the vault's sync once: the place the settings name, then whatever changed meanwhile. [changed] when the run only
  /// follows a change, made here or told by the server: the server spaces it didn't touch are left out.
  Future<Map<String, Object?>> syncNow({bool changed = false}) async {
    _vault.requireSession();
    if (!_settings.syncsOwnEntries && _settings.spaces.isEmpty) throw const CoreFailure(CoreFailure.invalid, 'sync is off');
    if (!changed) _readAll = true;
    if (_running) {
      _again = true;
      await _current;
      return _statusOrDone();
    }
    final run = _current = _runLoop();
    await run;
    return _statusOrDone();
  }

  Future<void> _runLoop() async {
    _running = true;
    try {
      // Each entry gets a new id at most once a sync (`SpacesService.newIdsFor`)
      spaces.startSync();
      // A sync asked for while the work after the merge runs is told it is done when this ends, so it goes round once more
      do {
        _merged = false;
        do {
          _again = false;
          _wait = null;
          final all = _readAll;
          _readAll = false;
          // What the spaces were read as a moment ago may be what this run is for
          _kemlock?.reads?.forget();
          // What this pass dates the deletions from the Trash at; the ids are settled once every scope of it went through
          final deletedAt = _vault.pendingDeletions.dates;
          final carried = await _runOnce(deletedAt);
          // The spaces go after the vault's own scope; one the person changed under is run again with the rest
          if (!_again) {
            final seen = carried && _settings.kemlock != null ? await _kmHost().spaceItemsSeen() : null;
            if (await spaces.runAll(deletedAt: deletedAt, restartFiles: _restartFiles, seen: seen, changed: !all)) _again = true;
          }
          if (all && _again) _readAll = true;
          if (spaces.lastRunWait case final wait? when wait > (_wait ?? 0)) _wait = wait;
          if (carried && !_again && spaces.lastRunClean) _vault.pendingDeletions.settle(deletedAt.keys);
        } while (_again);
        if (_merged) {
          try {
            await afterMerge?.call();
          } catch (_) {
            // A file entry that couldn't be settled is tried again after the next merge
          }
        }
        // A merge of the vault's own entries is the moment to purge them; a vault that syncs spaces alone has no merge of its own, and
        // its run is the next best
        if (_merged || (!_settings.syncsOwnEntries && _settings.spaces.isNotEmpty)) await afterMergePurge?.call();
      } while (_again);
      afterRun?.call();
    } finally {
      _running = false;
      _current = null;
    }
  }

  /// Which scope the settings sync the vault's own entries in, and the run for it, with [deletedAt] the dates to give the deletions from
  /// the Trash. Answers whether the run carried them: it went through, applied, and was not a "keep" run (which deletes nothing).
  Future<bool> _runOnce(Map<String, int> deletedAt) async {
    final settings = _settings;
    final session = _vault.requireSession();
    // While a move is unfinished the vault's own entries don't sync: the move runs the old store's last run itself
    if (settings.kemlock != null && await _moveUnfinished(this, session)) return false;
    if (_acceptRestored && settings.kemlock != null) {
      // The scope's state stays as it is: what was deleted here and not sent yet, and what the backup brought back, are
      // deleted again from it. The vault's record is forgotten when the vault stopped, or no space did
      final vaultStopped = _status[kemlockScope]?.problem == SyncProblem.kemlockOlder;
      final spacesStopped = await spaces.forgetRestored();
      if (vaultStopped || !spacesStopped) await _kmHost().acceptRestored();
      _acceptRestored = false;
    }
    final String key;
    final Future<({SyncDoc doc, List<String> known, Map<String, Object?> state, int skipped, List<String> takenIds})> Function(
      Lists,
      ScopeState,
      int,
    )
    run;
    http.Client? client;
    var restart = false;
    // The person's answer to the removal guard, as this run was given it
    final choice = _removalChoice;
    if (settings.kemlock case final target?) {
      key = kemlockScope;
      run = (local, state, now) => _kmHost().sync(target, local, state, now: now, choice: choice);
    } else if (settings.personal case final target?) {
      key = personalScope;
      restart = _restartFiles.contains(personalScope);
      final dav = WebDav(client = _vault.platform.clientFor(null));
      run = (local, state, now) async {
        // The core's run of a folder has no removal guard of its own: look before it writes, and stop when it would remove much
        if (choice == RemovalChoice.keep) return _keepFolder(dav, target, local, state, now, allowMissingFile: restart);
        final lost = await _guardFolder(dav, target, local, state, now, choice);
        final result = await runWebDavScope(
          webDav: dav,
          target: target,
          local: local,
          state: state,
          now: now,
          files: filesOn(dav),
          allowMissingFile: restart,
        );
        return (doc: result.doc, known: result.known, state: {...result.state, lostKey: lost}, skipped: 0, takenIds: const <String>[]);
      };
    } else {
      // No scope of its own: nothing of the vault's own entries to carry
      return true;
    }
    final keeping = choice == RemovalChoice.keep;
    // The run was out of date and goes once more, with the same answer
    var outOfDate = false;
    try {
      final revision = _vault.revision;
      var lists = _vault.lists;
      final state = _states[key] ?? const ScopeState(known: []);
      final held = deletedAt.isEmpty
          ? state
          : ScopeState(known: state.known, lastSyncAt: state.lastSyncAt, extra: state.extra, deletedAt: deletedAt);
      final ({SyncDoc doc, List<String> known, Map<String, Object?> state, int skipped, List<String> takenIds}) result;
      try {
        result = await run(scopeLists(lists, null), held, _clock().millisecondsSinceEpoch);
      } catch (error) {
        // A stop at the removal guard is a question about the same run, which keeps what was said of the file
        if (restart && error is! _FolderRemovals) _restartFiles.remove(key);
        final problem = problemOf(error);
        _wait = waitOf(error);
        final count = _countOf(error);
        _status[key] = ScopeStatus(
          lastSyncAt: state.lastSyncAt,
          problem: problem,
          count: count,
          // A folder's stop knows what would go; the servers' engines say how many
          scope: error is KmSyncError ? error.scope : (problem == SyncProblem.removals ? max(count, lists.ids.length) : 0),
          items: error is _FolderRemovals ? error.items : const [],
        );
        return false;
      }
      if (!identical(session, _vault.session)) return false;
      if (_vault.revision != revision) {
        // The person changed something meanwhile: what the run read is out of date, and a new run merges that in
        _again = outOfDate = true;
        return false;
      }
      final keptOut = heldElsewhere(lists, null, result.doc);
      lists = applyScope(lists, null, result.doc);
      final known = knownOfScope(null, lists, result.known, held: state, keptOut: keptOut);
      // What the server holds the id of for another owner was not sent: it takes a new one, and goes with the next pass
      final (lists: renamedLists, ids: renames, extra: _) = await spaces.withIdsTaken(null, lists, const {}, result.takenIds);
      lists = renamedLists;
      final at = _clock().millisecondsSinceEpoch;
      await _vault.expectRenames(renames);
      // The vault's write lock checks the revision again once this has its turn: a save ahead of it makes the run out of date too
      if (!sameLists(lists, _vault.lists) && !await _vault.applySynced(lists, ifRevision: revision)) {
        _again = outOfDate = true;
        return false;
      }
      // The entries are on disk before the state that says they were taken: with the state alone, the next run would read the
      // ones that never got there as deletions. A full disk ends the run here, with its own problem
      await _vault.store.flush();
      _states[key] = ScopeState(known: known, lastSyncAt: at, extra: result.state);
      await _saveStates();
      _status[key] = ScopeStatus(lastSyncAt: at);
      if (restart) _restartFiles.remove(key);
      _merged = true;
      if (renames.isNotEmpty) {
        await spaces.renamed?.call(renames);
        _again = true;
      }
      return !keeping;
    } finally {
      // An answer is for the removals the person was shown: the run it was given to takes it along, whether it went through or
      // not. One given while this run was under way is left for the next.
      if (!outOfDate && choice != null && _removalChoice == choice) _removalChoice = null;
      client?.close();
    }
  }

  /// The removal guard for a folder's run, which the core's run leaves to its caller (spec): the entries the merge would take off
  /// this browser or off the file, counted as the servers' runs count them. Throws when the run must stop and ask; otherwise
  /// answers the runs of the last day to keep in the scope's state.
  Future<List<List<int>>> _guardFolder(WebDav dav, SyncTarget target, Lists local, ScopeState state, int now, RemovalChoice? choice) async {
    final file = await dav.readFile(target.dav, target.file);
    final remote = file == null ? null : await decryptSyncFile(file.text, unb64(target.key));
    final merged = mergeScope(await combineKeyCopies(local, remote), state.known, remote, now: now).doc.ids.toSet();
    final here = local.ids.toSet();
    final there = (remote?.ids ?? const <String>[]).toSet();
    final trashedThere = {
      if (remote != null)
        for (final entry in kmEntriesOf(remote))
          if (entry.json['trashedAt'] != null) kmEntryId(entry),
    };
    final removed = countRemovals(here: here, there: there, merged: merged, trashedThere: trashedThere);
    final guard = checkRemovals(
      removals: removed.removals,
      removedHere: removed.removedHere,
      scope: removed.scope,
      recent: lostLately(state.extra, now),
      now: now,
      choice: choice,
    );
    if (guard.stop) {
      final names = {...entryNames(remote ?? const SyncDoc()), ...entryNames(local)};
      final items = [
        for (final id in {...here, ...there}.difference(merged))
          if (here.contains(id) || !trashedThere.contains(id)) ?names[id],
      ]..sort((a, b) => a.kind == b.kind ? a.name.toLowerCase().compareTo(b.name.toLowerCase()) : a.kind.compareTo(b.kind));
      throw _FolderRemovals(removed.removals, removed.scope, items.take(_removalListLimit).toList());
    }
    return guard.lostJson;
  }

  /// A folder's run that keeps everything ("Keep" after the removal guard): what the file's deletions and this browser's
  /// own missing entries would take off either side stays, and comes back from the other, as the servers' engines do with
  /// `RemovalChoice.keep`. The merge is `syncScope`'s, with the file's tombstones left out and no entry counted as known.
  Future<({SyncDoc doc, List<String> known, Map<String, Object?> state, int skipped, List<String> takenIds})> _keepFolder(
    WebDav dav,
    SyncTarget target,
    Lists local,
    ScopeState state,
    int now, {
    bool allowMissingFile = false,
  }) async {
    final key = unb64(target.key);
    final seen = seenSeq(state.extra);
    for (var attempt = 1; ; attempt++) {
      final file = await dav.readFile(target.dav, target.file);
      // As the core's run: a file that is gone, or back without its count, waits for the person ([restartFile])
      if (file == null && seen != null && !allowMissingFile) {
        if (attempt < 3) continue;
        throw const SyncFileError(SyncFileProblem.missing);
      }
      final read = file == null ? null : await decryptSyncFile(file.text, key);
      final count = read?.seq;
      final uncounted = seen != null && read != null && count == null;
      if ((uncounted && !allowMissingFile) || (seen != null && count != null && count < seen)) {
        if (attempt < 3) continue;
        throw uncounted ? const SyncFileError(SyncFileProblem.missing, uncounted: true) : const SyncFileError(SyncFileProblem.older);
      }
      final remote = read == null ? null : _withoutDeletions(read, read.seq);
      final merged = mergeScope(await combineKeyCopies(local, remote), const [], remote, now: now);
      final next = max(count ?? 0, seen ?? 0) + 1;
      // An uncounted file the person let in is written even unchanged, or the next run would stop on it again
      final written = !uncounted && remote != null && sameDoc(merged.doc, remote) && read != null && read.deleted.isEmpty;
      if (!written) {
        try {
          await dav.writeFile(
            target.dav,
            target.file,
            await encryptSyncFile(_withoutDeletions(merged.doc, next), key, kdf: target.kdf),
            etag: file?.etag,
            mustNotExist: file == null,
          );
        } on DavError catch (error) {
          if (error.problem == DavProblem.conflict && attempt < 3) continue;
          rethrow;
        }
      }
      return (
        doc: merged.doc,
        known: merged.known,
        state: {
          ...withSeenSeq(state.extra, written ? (count ?? seen) : next),
          lostKey: lostLately(state.extra, now).map((run) => [run.at, run.count]).toList(),
        },
        skipped: 0,
        takenIds: const <String>[],
      );
    }
  }

  /// [doc] with no deletions, counting [seq].
  SyncDoc _withoutDeletions(SyncDoc doc, int? seq) => SyncDoc(
    accounts: doc.accounts,
    backupServices: doc.backupServices,
    keys: doc.keys,
    notes: doc.notes,
    passkeys: doc.passkeys,
    keyAccounts: doc.keyAccounts,
    contacts: doc.contacts,
    logins: doc.logins,
    cards: doc.cards,
    identities: doc.identities,
    files: doc.files,
    settings: doc.settings,
    seq: seq,
    extra: doc.extra,
  );

  int _countOf(Object error) => switch (error) {
    KmSyncError(:final count) => count,
    _ => 0,
  };

  /// The person's answer to a Klavidor Server that hands back older data than this browser saw, as one restored from a backup does:
  /// what it serves now is the base, and what is newer here is sent to it.
  Future<Map<String, Object?>> acceptRestored() {
    if (_settings.kemlock == null) throw const CoreFailure(CoreFailure.invalid, 'the vault does not sync with Klavidor Server');
    _acceptRestored = true;
    return syncNow();
  }

  /// The removal guard's question answered "remove": the run goes on with the removals.
  Future<Map<String, Object?>> confirmRemovals() {
    _removalChoice = RemovalChoice.remove;
    return syncNow();
  }

  /// The removal guard's question answered "keep": the run goes on once with no deletion either way.
  Future<Map<String, Object?>> keepRemovals() {
    _removalChoice = RemovalChoice.keep;
    return syncNow();
  }

  /// The missing sync file's question answered "start it again" (the app's `decideMissingFile`): the next run of the vault's own
  /// file, or of the WebDAV space [space], writes it anew from what this browser holds, or counts on from an uncounted one there.
  Future<void> restartFile([String? space]) {
    _vault.requireSession();
    _restartFiles.add(space ?? personalScope);
    return syncSpacesNow();
  }

  // ─── Held items of the own vault ────────────────────────────────────

  /// The items of the own vault the last run held out of the merge: nothing signed vouches for them, and the person says
  /// whether they stay.
  Future<List<Map<String, Object?>>> heldItems() async {
    _vault.requireSession();
    if (_settings.kemlock == null) return const [];
    return [
      for (final item in await _kmHost().heldItems()) {'id': item.id, 'kind': item.kind, 'name': item.name ?? '', 'canKeep': item.canKeep},
    ];
  }

  /// Keeps the held item [id], or deletes it on every device, then syncs so that this browser holds what was said.
  Future<void> releaseHeld(String id, {required bool keep}) async {
    _vault.requireSession();
    final target = _settings.kemlock;
    if (target == null) throw const CoreFailure(CoreFailure.invalid, 'the vault does not sync with Klavidor Server');
    // Looked for before the server deletes it: the run that follows takes the entry away, and then nothing says what names it
    final entry = spaces.heldEntry(null, id);
    final now = _vault.nowMs;
    final lastSyncAt = _states[kemlockScope]?.lastSyncAt;
    if (keep) {
      await _kmHost().keepHeld(target, id, now: now, lastSyncAt: lastSyncAt);
    } else {
      await _kmHost().deleteHeld(target, id, now: now, lastSyncAt: lastSyncAt);
      await spaces.dropLinksToHeld(null, id, entry);
    }
    await syncNow();
  }

  // ─── Signing out ────────────────────────────────────────────────────

  /// Signs out of sync. When shared spaces hold items their server was never sent, nothing is done and they are answered
  /// by space: the person says what becomes of them ([spaceItems]: `keep`, into their own vault, or `leave`).
  Future<List<Map<String, Object?>>?> signOut([String? spaceItems]) async {
    _vault.requireSession();
    if (_settings.kemlock != null && spaceItems != 'keep' && spaceItems != 'leave') {
      final unsent = await _unsentOnLeaving();
      if (unsent.isNotEmpty) return unsent;
    }
    final settings = _settings;
    _dropPending();
    _accountState.reset();
    if (settings.kemlock case final target?) await _leaveKemlock(target, keepUnsent: spaceItems == 'keep');
    if (settings.personal != null) await _forgetScope(personalScope);
    await _replacePlaces(settings.copyWith(personal: null, kemlock: null));
    return null;
  }

  /// Ends this browser's session on [target]'s server and forgets what it kept of the account: the session and the account's
  /// keys, the device key, and the items of server spaces, which could be neither opened nor removed without the account.
  Future<void> _leaveKemlock(KemlockTarget target, {bool keepUnsent = false}) async {
    final session = _vault.requireSession();
    // While the session still is one: the files of the items that stay are on the server under the space's item
    if (keepUnsent) await spaces.holdKeptFiles();
    try {
      // Ends this device's session on the server; one that can't be reached throws, and the session is forgotten here anyway
      await _kmHost().signOut(target);
    } catch (_) {
      // Forgotten here all the same
    }
    final values = SealedValues(_store, session);
    for (final key in [keyKemlockSession, keyKemlockAccount, keyKemlockCache, kmSentKey(keyKemlockCache), keyKemlockMove]) {
      values.remove(key);
    }
    await _deleteDeviceKeys();
    await spaces.forgetServerSpaces(keepUnsent: keepUnsent);
    await _forgetScope(kemlockScope);
  }

  /// Takes the words of the word list, for the five words of an approval.
  static List<String> words(String text) => parseWordList(text);
}

/// What the sync reads from the data the background gave the core.
class CoreDataAccess {
  CoreDataAccess(this._vault);

  final VaultService _vault;

  List<String>? _words;

  /// The EFF word list, or null without it.
  List<String>? get wordList {
    final text = _vault.data.wordList;
    if (text == null || text.isEmpty) return null;
    final words = _words ??= parseWordList(text);
    return words.isEmpty ? null : words;
  }

  /// The list as the five words of an approval take it: EFF's whole list, and no other.
  List<String>? get approvalWords {
    final words = wordList;
    return words != null && words.length == effWordCount ? words : null;
  }
}

/// The names the pages give the Klavidor Server second steps.
const kmSecondMethods = {'totp': 'authenticator', 'email': 'email', 'webauthn': 'securityKey', 'recovery': 'recoveryCode'};

/// The second step as data. The core lists the account's recovery code last, whatever methods it has.
Map<String, Object?> kmSecondStepView(KmSecondStep step) => {
  'step': 'second',
  'methods': <String>{
    for (final method in step.methods)
      if (kmSecondMethods.containsKey(method)) kmSecondMethods[method]!,
  }.toList(),
  'unsupported': <String>{
    for (final method in step.methods)
      if (!kmSecondMethods.containsKey(method)) method,
    ...step.unsupported,
  }.toList(),
};
