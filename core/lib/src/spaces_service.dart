// The person's shared spaces in the browser (docs/plans/add-spaces.md): the spaces on Klavidor Server, as the app's Spaces sheet
// lists and opens them, and the WebDAV spaces the vault joined. A space is one more scope of the sync run (`runAll`, called by
// `SyncService`) over Klavidor-core's engine (`KmSpaceSync`): the chain verified against this device's anchor, keys opened through
// the chain's commitments, the signed manifest checked, items merged and kept in the vault's lists with their `spaceId`.
//
// Nothing here trusts the server's word about people or keys. Who is in a space, their roles, grants and keys come from the
// verified chain (`SpaceState`), and every change a person makes is a record the chain's own authority check
// (`checkAction`) accepts, signed with the account's key and sent to the space's home alone.
//
// The account's keys are open for one request at a time (`SpacesHost.withAccount`, which wipes them when it returns), so
// nothing here keeps them. What the app keeps beside Klavidor-core (the listing, invitation, members, first-contact and fingerprint
// code of `mobile/lib/features/spaces`) is copied in `spaces/`, until the app moves it to Klavidor-core.
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:kemlock_core/core/ids.dart';
import 'package:kemlock_core/crypto/account/bundle.dart';
import 'package:kemlock_core/crypto/account/encoding.dart' show CorruptedException, MalformedException, Owner, b64urlEncode, uuidBytes;
import 'package:kemlock_core/crypto/account/sig2.dart' show SigSuite;
import 'package:kemlock_core/crypto/bytes.dart' show b64;
import 'package:kemlock_core/features/reports/change_password_requests.dart';
import 'package:kemlock_core/features/reports/space_report_access.dart';
import 'package:kemlock_core/features/spaces/server_spaces.dart';
import 'package:kemlock_core/features/spaces/space_actions.dart';
import 'package:kemlock_core/features/spaces/space_bridge.dart';
import 'package:kemlock_core/features/spaces/space_bridge_plan.dart';
import 'package:kemlock_core/features/spaces/space_chain.dart';
import 'package:kemlock_core/features/spaces/space_chain_client.dart';
import 'package:kemlock_core/features/spaces/space_contact.dart';
import 'package:kemlock_core/features/spaces/space_head_store.dart';
import 'package:kemlock_core/features/spaces/space_keys.dart' show SpaceKeyring;
import 'package:kemlock_core/features/spaces/space_manifest.dart' show SpaceManifestCrypto, SpaceManifestProblem;
import 'package:kemlock_core/features/spaces/space_move.dart';
import 'package:kemlock_core/features/spaces/space_mover.dart';
import 'package:kemlock_core/features/spaces/space_passkey_access.dart';
import 'package:kemlock_core/features/spaces/space_records.dart';
import 'package:kemlock_core/features/spaces/space_replace.dart' show KeyReplacementError, KeyReplacementProblem;
import 'package:kemlock_core/features/spaces/space_report_store.dart';
import 'package:kemlock_core/features/spaces/space_restore.dart' show SpaceRestoreError, SpaceRestorePreview;
import 'package:kemlock_core/features/spaces/space_runs.dart';
import 'package:kemlock_core/features/spaces/space_scope.dart';
import 'package:kemlock_core/features/spaces/space_state.dart';
import 'package:kemlock_core/features/spaces/space_verify.dart' show ChainAnchor;
import 'package:kemlock_core/features/sync/attachment_sync.dart' show AttachmentSync;
import 'package:kemlock_core/features/sync/kemlock/km_account.dart';
import 'package:kemlock_core/features/sync/kemlock/km_api.dart';
import 'package:kemlock_core/features/sync/kemlock/km_cache.dart';
import 'package:kemlock_core/features/sync/kemlock/km_failover.dart' show KmHomeAway;
import 'package:kemlock_core/features/sync/kemlock/km_files.dart' show KmFileStore, KmFiles, kmServerFileId, kmUnnamedFile, kmUnsentFilesOf;
import 'package:kemlock_core/features/sync/kemlock/km_kinds.dart' show kmDocOf;
import 'package:kemlock_core/features/sync/kemlock/km_models.dart';
import 'package:kemlock_core/features/sync/kemlock/km_move.dart' show kmRefusedIds;
import 'package:kemlock_core/features/sync/kemlock/km_space_reports_api.dart';
import 'package:kemlock_core/features/sync/kemlock/km_sync.dart' show KmAnchors;
import 'package:kemlock_core/features/sync/removal_guard.dart' show RemovalChoice;
import 'package:kemlock_core/features/sync/space_bridge_run.dart';
import 'package:kemlock_core/features/sync/sync.dart';
import 'package:kemlock_core/features/sync/sync_crypto.dart'
    show InviteError, SpaceInvite, SyncFileError, SyncFileProblem, decryptSyncFile, isSpaceId, openInvite;
import 'package:kemlock_core/features/sync/sync_merge.dart';
import 'package:kemlock_core/features/sync/sync_personal.dart';
import 'package:kemlock_core/features/sync/webdav.dart';
import 'package:kemlock_core/models/backup_service.dart';
import 'package:kemlock_core/models/custom_field.dart' show CustomFieldKind, readFields;
import 'package:kemlock_core/models/identity.dart';
import 'package:kemlock_core/models/item_history.dart' show movedIntoSpace;
import 'package:kemlock_core/models/login.dart';
import 'package:kemlock_core/models/otp_account.dart';
import 'package:kemlock_core/models/passkey.dart';
import 'package:kemlock_core/models/payment_card.dart';
import 'package:kemlock_core/models/secure_note.dart';
import 'package:kemlock_core/models/vault_entry.dart';
import 'package:kemlock_core/models/vault_file.dart';
import 'package:kemlock_core/models/vault_key.dart';
import 'package:kemlock_core/vault/item_links.dart'
    show entriesOf, linkIdOf, needsNewIdToMove, relinkedAfterMove, renamesMade, renamesStillNamed, withNewIds;
import 'package:kemlock_core/vault/vault_store.dart' show VaultSession;

import 'entry_names.dart';
import 'failure.dart';
import 'item_extras.dart' show listsWithEntry;
import 'spaces/space_invites.dart';
import 'spaces/space_listing.dart';
import 'spaces/space_members.dart';
import 'vault_service.dart';

part 'space_reports.dart';

/// The storage key of a server space's cache, under the vault's own suffix (the app's key, so one vault opens in either).
String spaceCacheKey(String space) => 'backmycodes_kemlock_space_$space';

/// The anchors of the account's server spaces in [store], as a Klavidor Server run carries them: none when the vault holds none and no
/// tombstone of a space it forgot, so a run with nothing to carry writes nothing (the app's `kmAnchorsOf`).
KmAnchors kmAnchorsOf(SpaceAnchorStorage store, VaultSession session) => KmAnchors(
  load: () async {
    final anchors = await store.load(session);
    return anchors.isEmpty ? null : anchors.toJson();
  },
  save: (anchors) => store.save(SpaceAnchors.fromJson(anchors), session),
);

/// How many seconds the server wants this browser to wait, when [error] is its refusal of one request too many.
int? waitOf(Object? error) => switch (error) {
  KmError(problem: KmProblem.rateLimited, :final retryAfter) => (retryAfter ?? 60).clamp(5, 60),
  _ => null,
};

/// The name of the collection every new space starts with.
const everyoneName = 'Everyone';

/// What the sync service gives the spaces: the open account's session, the settings and the scope states it keeps.
abstract interface class SpacesHost {
  /// The Klavidor Server account the vault syncs with, or null.
  KemlockTarget? get kemlockTarget;

  /// The vault's sync settings (the WebDAV spaces are in them).
  SyncSettings get syncSettings;

  /// Keeps [next] as the sync settings.
  Future<void> saveSyncSettings(SyncSettings next);

  /// What each scope held after its last run, by scope id (the map is the service's own: change it, then [saveScopeStates]).
  Map<String, ScopeState> get scopeStates;

  Future<void> saveScopeStates();

  /// Runs [action] with a connection to the server in use and the open account, whose keys are wiped when it returns.
  Future<T> withAccount<T>(Future<T> Function(KmConnection connection, KmAccount account) action);

  /// The key `kmRefusedIds` makes ids with (`kmCopyKey`), from the account this browser holds, for the caller to wipe; null
  /// when it holds no open account. No request is made.
  Future<Uint8List?> copyKey();

  /// The name of the home server while it can't be reached, or null.
  String? homeAway();

  /// The home server's address.
  Uri homeUrl();

  /// The account's public keys as the vault holds them, or null.
  Future<KeyBundle?> ownBundle();

  /// The anchors of the spaces' chains, on the device and carried by the vault's sync.
  SpaceAnchorStorage get anchors;

  /// The files waiting to go up, which a space's run uploads as the vault's own run does, or null when there are none to carry.
  KmFileStore? get fileStore;

  /// A client for the WebDAV spaces.
  http.Client clientFor();

  /// The files of a WebDAV space's folder, which its run uploads and deletes beside its document.
  AttachmentSync filesOn(WebDav dav);
}

/// What one server space tells about passwords: its verified chain, the account whose vault this is, and the collection of each
/// entry by the entry's own id (`HiddenPasswords` of the app).
class SpaceHold {
  const SpaceHold({required this.chain, required this.account, this.collections = const {}, this.compared = false});

  final SpaceState chain;
  final String account;
  final Map<String, String> collections;

  /// A fingerprint was compared for the space (first contact): until then it holds nothing here, so nothing is written to it.
  final bool compared;
}

/// Stands in for the checks of a space chain's and manifest's signatures, which a test gives a [SpacesService]; the real ones
/// otherwise.
typedef SpaceChecks = ({
  ChainCrypto chain,
  SpaceManifestCrypto manifest,
  Future<SignedChainEntry> Function(SpaceChainEntry entry, Uint8List key) signRecord,
});

/// What a space holds here that its server doesn't (`SpacesService._unsent`).
typedef _Unsent = ({List<VaultEntry<Object?>> keep, Set<String> sent, Set<String> held});

/// A space's own item as the space page lists it.
typedef _Item = ({String id, String kind, String name});

class SpacesService {
  SpacesService(this._vault, this._host, {this._testCrypto});

  final VaultService _vault;
  final SpacesHost _host;
  final SpaceChecks? _testCrypto;

  /// Brings the sealed [files] of an entry of [space] (null: the vault's own) into this browser's store, from where they are kept
  /// (item_files.dart `bringHere`). A WebDAV space's run uploads files from the store and never fetches them, so a note that moves into
  /// one must have its files here first. Set by the core service.
  Future<void> Function(String? space, List<NoteAttachment> files)? bringFiles;

  /// Takes the copies of [files] out of this browser's store (item_files.dart `dropHere`): the files a space's entries have on Klavidor
  /// Server once the space moved there are fetched from it on demand, so the copies kept here are no longer needed. Set by the core
  /// service.
  Future<void> Function(List<NoteAttachment> files)? dropFiles;

  /// Brings the bytes of each of [files], which [entry] names, into this browser's store, and answers the ids of those it
  /// now holds (item_files.dart `holdWhatCanBe`). Set by the core service.
  Future<Set<String>> Function(VaultEntry<Object?> entry, List<NoteAttachment> files)? holdFiles;

  /// The collection of each held item as [held] last listed it.
  final Map<String, String?> _heldCollections = {};

  /// The files [holdKeptFiles] brought here, until the items that name them are taken into the person's own vault.
  final Set<String> _heldFiles = {};

  /// The chains this session verified, by the id the entries carry as their `spaceId`. Memory only: a locked core has none, so
  /// the logins of a space stay hidden until its chain is read again (fail closed).
  final Map<String, SpaceHold> _holds = {};

  /// The names the chains' commitments opened, and the last problem of each space's run.
  final Map<String, String> _names = {};
  final Map<String, String> _problems = {};

  /// The WebDAV spaces whose missing file their last run can start again.
  final Set<String> _restartable = {};

  /// The names the chains' commitments opened for each space's collections and groups, by space id, then by collection or group id.
  /// Memory only, like [_names]: a collection without one is shown by the start of its id.
  final Map<String, Map<String, String>> _collectionNames = {};
  final Map<String, Map<String, String>> _groupNames = {};

  /// The WebDAV spaces whose move to Klavidor Server runs on this browser: a sync leaves them alone while their entries are copied.
  final Set<String> _moving = {};

  /// The change-password requests the last sync of each space read, by space id (docs/security-reports.md, section 13.5). Memory only:
  /// they are the server's rows, read again after every sync, and a locked core has none.
  final Map<String, List<KmChangePasswordRequest>> _requests = {};

  /// Sends the `DELETE` of each of [requests] of a space and says which of them are settled (taken back, or refused with a `403`: this
  /// account may not clear them). When set, it stands in for the server: the tests give it, and the answer is theirs.
  Future<Set<KmChangePasswordRequest>> Function(String space, List<KmChangePasswordRequest> requests)? requestClearer;

  /// The spaces of the last listing, or null when none was read since the vault was opened.
  List<Object?>? _rows;
  String? _listProblem;

  /// The server spaces this browser still holds items of that the last listing no longer named: the account was removed from
  /// them, or they were deleted.
  final Set<String> _gone = {};

  /// Forgets what the session knew.
  void unload() {
    _holds.clear();
    _names.clear();
    _spaceRuns = SpaceRuns(clock: _clock);
    lastRunOwed = null;
    _problems.clear();
    _restartable.clear();
    _collectionNames.clear();
    _groupNames.clear();
    _requests.clear();
    _rows = null;
    _gone.clear();
    _restoreReviews.clear();
    _heldFiles.clear();
    _heldCollections.clear();
    _listProblem = null;
  }

  int get _millis => _vault.nowMs;
  DateTime _clock() => DateTime.fromMillisecondsSinceEpoch(_millis);
  int get _seconds => _millis ~/ 1000;

  // ─── The engine for one space ───────────────────────────────────────

  Future<T> _run<T>(Future<T> Function(KmConnection connection, KmAccount account) action) {
    _vault.requireSession();
    if (_host.kemlockTarget == null) throw const CoreFailure(CoreFailure.invalid, 'no Klavidor Server account');
    return _wrap(() => _host.withAccount(action));
  }

  /// The engine for [space]. [asSpace] is the id the device keeps the space's entries under when it isn't the server's (a WebDAV space
  /// that moved keeps its WebDAV id): the chains the run verifies are reported under it. [joining] and [bridged] are the moved
  /// space's flags (`KmSpaceSync.joining`, `KmSpaceSync.carriesClosure`).
  KmSpaceSync _sync(
    String space,
    KmConnection connection,
    KmAccount account, {
    bool joining = false,
    bool bridged = false,
    String? asSpace,
  }) {
    final session = _vault.requireSession();
    final key = spaceCacheKey(space);
    final anchors = _host.anchors;
    final signOuts = _signOuts;
    final cache = KmCacheStore(
      key,
      load: (key) => _vault.vault.loadEncryptedValue(key, session),
      save: (key, value) async {
        // A run still under way at a sign-out must not put back a cache, or a space key kept in it, that the sign-out removed
        if (signOuts != _signOuts) throw const CoreFailure(CoreFailure.stale, 'signed out since the run began');
        await _vault.vault.saveEncryptedValue(key, value, session);
        await _vault.store.flush();
      },
    );
    return KmSpaceSync(
      connection: connection,
      server: connection.server,
      account: account,
      space: space,
      loadCache: cache.read,
      saveCache: cache.write,
      saveSent: cache.writeSent,
      // A file waiting to go up is sent once its item is in the space; the browser keeps no other, so none is fetched
      files: _host.fileStore == null
          ? null
          : KmFiles(store: _host.fileStore!, connection: connection, server: connection.server, fetchMissing: false),
      loadAnchor: (id) async => (await anchors.load(session)).of(id),
      loadCompared: (id) async => (await anchors.load(session)).hasCompared(id),
      // A restore the person accepted travels with the anchors, so the old anchor is dropped on every device of the account
      loadRestores: (id) async => (await anchors.load(session)).restoresOf(id),
      saveRestore: (id, restore) async {
        await anchors.restore(id, restore, session);
        await _vault.store.flush();
      },
      saveAnchor: (id, anchor, {afterFence = false, compared = false}) async {
        await anchors.remember(id, anchor, session, afterFence: afterFence, compared: compared);
        await _vault.store.flush();
      },
      chainCrypto: _testCrypto?.chain ?? const RealChainCrypto(),
      manifestCrypto: _testCrypto?.manifest,
      signRecord: _testCrypto?.signRecord,
      clock: () => DateTime.fromMillisecondsSinceEpoch(_millis),
      onChain: asSpace == null ? report : (_, who, chain, {collections}) => report(asSpace, who, chain, collections: collections),
      onComparedChain: asSpace == null
          ? reportCompared
          : (_, who, chain, {collections}) => reportCompared(asSpace, who, chain, collections: collections),
      joining: joining,
      carriesClosure: bridged,
      homeDown: _host.homeAway,
      homeUrl: _host.homeUrl,
    );
  }

  /// Takes the chain a read or a run of [space] verified. [collections] is the collection of each entry when the run knows them;
  /// a read of the chain alone keeps the ones known, so a changed grant is followed at once.
  void report(String space, String account, SpaceState chain, {Map<String, String>? collections}) {
    // The collection of each entry is the run's, else the last one known, else what the scope state kept
    final known = _holds[space]?.collections ?? spaceCollectionsOf(_host.scopeStates[space]?.extra ?? const {});
    // A run reports its collections only once the space is compared (the engine opens nothing before); a bare read says nothing of it
    _holds[space] = SpaceHold(chain: chain, account: account, collections: collections ?? known, compared: collections != null);
  }

  /// Takes a chain whose fingerprint this device compared (`KmSpaceSync.onComparedChain`).
  void reportCompared(String space, String account, SpaceState chain, {Map<String, String>? collections}) {
    final known = _holds[space]?.collections ?? spaceCollectionsOf(_host.scopeStates[space]?.extra ?? const {});
    _holds[space] = SpaceHold(chain: chain, account: account, collections: collections ?? known, compared: true);
  }

  /// The name a space's row words a failed run by.
  String _problemName(Object error) =>
      error is SpaceSyncError && error.manifest == SpaceManifestProblem.formerSigner ? 'spaceFormerSigner' : problemOf(error).name;

  /// The code of a refusal by one of a space's rules, or null for any other failure.
  String? _namedRefusal(KmError error) {
    if (error.problem == KmProblem.ssoRequired) return 'space_ssoRequired';
    return switch (error.slug?.split(':').last) {
      'policy-two-step-required' => 'space_policyTwoStep',
      'policy-single-space' => 'space_policySingle',
      'policy-other-space-single' => 'space_policyOtherSingle',
      'space-keys-pending' => 'space_keysPending',
      _ => null,
    };
  }

  /// A failure of the engine as the failure the popup words (`space.*`): what a person can act on keeps its name.
  Future<T> _wrap<T>(Future<T> Function() body) async {
    try {
      return await body();
    } on CoreFailure {
      rethrow;
    } on SpaceActionError catch (e) {
      throw CoreFailure('space_action_${e.problem.name}', e.detail ?? '');
    } on InviteLookupError catch (e) {
      throw CoreFailure('space_lookup_${e.problem.name}', '${e.retryAfter ?? ''}');
    } on ResendError catch (e) {
      throw CoreFailure('space_resend_${e.problem.name}', '${e.retryAfter ?? ''}');
    } on HeldItemError catch (e) {
      throw CoreFailure('space_held_${e.problem.name}', e.detail ?? '');
    } on KeyReplacementError catch (e) {
      throw CoreFailure('space_keys_${e.problem.name}', e.detail ?? '');
    } on SpaceMoveError catch (e) {
      throw CoreFailure('space_move_${e.problem.name}', e.detail ?? '');
    } on SpaceSyncError catch (e) {
      final former = e.manifest == SpaceManifestProblem.formerSigner;
      throw CoreFailure('space_sync_${former ? 'formerSigner' : e.issue.name}', e.detail ?? '');
    } on SpaceRestoreError catch (e) {
      throw CoreFailure('space_restore_${e.problem.name}', '');
    } on ChainRefusal catch (e) {
      throw CoreFailure('space_sync_cantBeChecked', e.detail);
    } on KmHomeAway {
      throw CoreFailure('space_action_homeAway', _host.homeAway() ?? '');
    } on KmError catch (e) {
      // A refusal the server names has its own sentence; every other failure is worded as it always was
      final code = _namedRefusal(e);
      if (code == null) rethrow;
      throw CoreFailure(code, e.message ?? '');
    } on StateError catch (e) {
      throw CoreFailure('space_invalid', e.message);
    }
  }

  // ─── Reading the account's spaces ───────────────────────────────────

  Future<List<ListedSpace>> _listed(KmConnection connection) async {
    final raw = await connection.call((token) => connection.api.callValue('GET', connection.server, '/spaces', token: token));
    final seen = <String>{};
    return [
      for (final listed in parseSpaceList(raw))
        // A space the vault's own scopes use, or an id that isn't a UUID, is not one to list
        if (isServerSpaceId(listed.id) && seen.add(listed.id)) listed,
    ];
  }

  String _shortId(String id) => id.length <= 8 ? id : id.substring(0, 8);

  /// The server UUIDs of the WebDAV spaces whose entries are a server space's now (moved, joining, joined or closed).
  Set<String> _movedServerIds() => {
    for (final space in _host.syncSettings.spaces)
      if (space.movedToServer) ?serverSpaceUuidOrNull(space.id),
  };

  /// The id this device keeps the WebDAV space under whose server UUID is [uuid], or null when no WebDAV space has it.
  String? _davIdOf(String uuid) => [
    for (final space in _host.syncSettings.spaces)
      if (serverSpaceUuidOrNull(space.id) == uuid) space.id,
  ].firstOrNull;

  /// The name the chain's commitment opened for [id] (this session's, or the one its last run kept in its scope state), or null.
  String? _knownName(String id) {
    final name = _names[id] ?? _host.scopeStates[id]?.extra['name'];
    return name is String && name.isNotEmpty ? name : null;
  }

  /// The name an item's view gives its space: a WebDAV space's own, else the one known, else the start of the id.
  String _spaceName(String id) =>
      _host.syncSettings.spaces.where((space) => space.id == id).firstOrNull?.name ?? _knownName(id) ?? _shortId(id);

  /// The role and status a row shows for [account] in [state] (the app's `serverSpaceStatus`).
  String _status(SpaceState? state, String account, {required bool accepted, required bool compared}) {
    if (state == null) return 'cantBeChecked';
    final me = state.member(account);
    if (me == null || !me.inSpace) return 'removed';
    if (me.status == MemberStatus.invited) return accepted ? 'accepted' : 'invited';
    if (!compared) return 'compare';
    final replaces = me.role == SpaceRole.owner || me.role == SpaceRole.admin;
    if (replaces && state.keysNeedReplacing) return 'keysNeedReplacing';
    return me.role.wire;
  }

  int _itemCount(String space) {
    final lists = _vault.live;
    int count<T extends VaultEntry<T>>(List<T> list) => list.where((entry) => entry.spaceId == space).length;
    return count(lists.accounts) +
        count(lists.backupServices) +
        count(lists.keys) +
        count(lists.notes) +
        count(lists.logins) +
        count(lists.cards) +
        count(lists.identities) +
        count(lists.files);
  }

  /// The WebDAV spaces of the settings, as rows. One that moved to Klavidor Server carries where its copies stand (`copy`), which says
  /// what the page offers: to move it, to close its WebDAV copy, to merge into the server space found for it, or to open that.
  List<Object?> _davRows() {
    final states = _host.scopeStates;
    return [
      for (final space in _host.syncSettings.spaces)
        {
          'id': space.id,
          'kind': 'webdav',
          'name': space.name,
          'status': space.movedToServer ? 'moved' : 'webdav',
          'compared': true,
          'items': _itemCount(space.id),
          'lastSync': ?states[space.id]?.lastSyncAt,
          'problem': ?_problems[space.id],
          if (_problems[space.id] == SyncProblem.missing.name && _restartable.contains(space.id)) 'canRestartFile': true,
          if (space.onServer != null) 'copy': _serverCopyOf(space.onServer!),
        },
    ];
  }

  Map<String, Object?> _serverCopyOf(SpaceOnServer note) => {
    'state': note.state.name,
    'serverId': note.uuid,
    'reason': ?note.reason?.name,
    'owner': ?note.owner,
    'fileDeleted': note.fileDeleted,
  };

  /// The ids WebDAV spaces go by here and on a server: none of them is a server space's own.
  Set<String> _webdavIds() => {
    for (final space in _host.syncSettings.spaces) ...[space.id, ?serverSpaceUuidOrNull(space.id)],
  };

  /// [goneSpaces] for what this browser holds now.
  ({List<String> gone, List<String> dropped}) _goneFrom(
    Map<String, ScopeState> states,
    List<ListedSpace> listed, {
    int droppedLately = 0,
    Set<String> unsent = const {},
  }) {
    // A replica answering for the home may not have every space yet: nothing is called gone on its word
    if (_host.homeAway() != null) return (gone: const [], dropped: const []);
    return goneSpaces(
      states,
      listed: {for (final space in listed) space.id},
      webdav: _webdavIds(),
      held: _vault.live,
      droppedLately: droppedLately,
      unsent: unsent,
    );
  }

  /// The entries taken off on the server's word in the last day, each time with how many.
  Future<List<(int at, int count)>> _drops(VaultSession session) async {
    final since = _millis - const Duration(days: 1).inMilliseconds;
    return switch (await _vault.vault.loadEncryptedValue(keySpaceDrops, session)) {
      final List<Object?> list => [
        for (final entry in list)
          if (entry case [final int at, final int count] when at > since) (at, count),
      ],
      _ => const [],
    };
  }

  List<Object?> _goneRows() => [
    for (final id in _gone)
      {
        'id': id,
        'kind': 'server',
        'name': _knownName(id) ?? _shortId(id),
        'status': 'removed',
        'compared': false,
        'items': _itemCount(id),
        'gone': true,
      },
  ];

  /// The spaces whose items are on this browser only because of the account: every server space it holds or knows, but
  /// not a WebDAV space, moved or not.
  List<String> _accountSpaces() {
    final webdav = _webdavIds();
    return <String>{
      for (final entry in entriesOf(_vault.lists))
        if (entry.spaceId case final String id) id,
      ..._host.scopeStates.keys,
    }.where((id) => isServerSpaceId(id) && !webdav.contains(id)).toList();
  }

  /// The entries of the server spaces that their server does not hold as this browser does, by space: new since the
  /// space's last run accepted anything, changed since, or naming a file that has not gone up. `keep` may go into the
  /// person's own vault; `held` are those the server has an older copy of whose password or passkey this account may not
  /// take. `sent` are the ids in `keep` the server may hold already.
  Future<Map<String, _Unsent>> _unsent() async {
    final session = _vault.requireSession();
    final found = <String, _Unsent>{};
    final live = entriesOf(_vault.live).toList();
    for (final id in _accountSpaces()) {
      final here = [
        for (final entry in live)
          if (entry.spaceId == id) entry,
      ];
      if (here.isEmpty) continue;
      final cache = KmCache.fromJson(await _vault.vault.loadEncryptedValue(spaceCacheKey(id), session));
      final accepted = kmDocOf([
        for (final item in cache.items.values)
          if (item.applied && !item.deleted) (kind: item.kind, json: item.entry!),
      ]);
      final onServer = {for (final entry in entriesOf(applyScope(const Lists(), id, accepted))) entry.id: entry.changedAt};
      final state = _host.scopeStates[id];
      final refused = kmUnsentFilesOf(state?.extra ?? const {});
      final keep = <VaultEntry<Object?>>[];
      final sent = <String>{};
      final held = <String>{};
      for (final entry in here) {
        final at = onServer[entry.id];
        final waits = _filesOf(entry).any((file) => kmServerFileId(file) == null || refused.contains(file.id));
        if (at != null && entry.changedAt <= at && !waits) continue;
        // With no record of what the server holds (a restore took it), an item a run knew may well be there
        final maybeThere = at != null || (cache.items.isEmpty && (state?.known.contains(entry.id) ?? false));
        // What was never sent is the person's own, and the only copy: it may always be kept
        final hidden = maybeThere && ((entry is Login && hides(id, entry.id)) || (entry is Passkey && !mayExportPasskey(id, entry.id)));
        if (hidden) {
          held.add(entry.id);
        } else {
          keep.add(entry);
          if (maybeThere) sent.add(entry.id);
        }
      }
      if (keep.isNotEmpty || held.isNotEmpty) found[id] = (keep: keep, sent: sent, held: held);
    }
    return found;
  }

  /// What leaving the account would lose, as a page says it: for each space its name, how many items were not sent, and
  /// how many of those can't be kept either.
  Future<List<Map<String, Object?>>> unsentServerItems() async => [
    for (final MapEntry(key: id, :value) in (await _unsent()).entries)
      {
        'id': id,
        'name': _knownName(id) ?? _shortId(id),
        'count': value.keep.length + value.held.length,
        if (value.held.isNotEmpty) 'cannotKeep': value.held.length,
      },
  ];

  /// Brings the files of the items [forgetServerSpaces] would keep into this browser's store, as far as they can be had.
  /// Asked while the account is still signed in: its server keeps them under the space's item, which the kept copy leaves.
  Future<void> holdKeptFiles() async {
    for (final found in (await _unsent()).values) {
      for (final entry in found.keep) {
        final named = [
          for (final file in _filesOf(entry))
            if (kmServerFileId(file) != null) file,
        ];
        if (named.isNotEmpty) _heldFiles.addAll(await holdFiles?.call(entry, named) ?? const <String>{});
      }
    }
  }

  /// How many times the account's spaces were forgotten: a run begun before the last one writes no cache.
  var _signOuts = 0;

  /// Takes the space keys kept to seal report settings again (core's `reportKeys`, in a space's cache) out of every cache on this
  /// browser: a moved WebDAV space keeps its cache, and so does a space whose keys were replaced before its first run here.
  Future<void> _forgetKeptKeys() async {
    final session = _vault.requireSession();
    for (final key in _vault.store.storedKeys()) {
      if (!key.startsWith(spaceCacheKey(''))) continue;
      try {
        final cache = await _vault.vault.loadEncryptedValue(key, session);
        if (cache is! Map<String, Object?> || !cache.containsKey('reportKeys')) continue;
        await _vault.vault.saveEncryptedValue(key, {...cache}..remove('reportKeys'), session);
      } catch (_) {
        // A cache that can't be read gives its keys to nobody, and one that can't be written must not stop a sign-out
      }
    }
    await _vault.store.flush();
  }

  /// Takes the server's spaces off this browser, as signing out does: their items stay in the space, and here they could be
  /// neither opened nor removed without the account. The anchors stay, so a later sign-in checks each chain against what was
  /// compared. A WebDAV space is left as it is, moved or not. With [keepUnsent] what the server was never sent goes into the
  /// person's own vault instead of away: the caller has asked ([unsentServerItems]).
  Future<void> forgetServerSpaces({bool keepUnsent = false}) async {
    _signOuts++;
    await _forgetKeptKeys();
    final ids = _accountSpaces();
    if (ids.isEmpty) return;
    // What the server may hold gets a new id: its own stays the space's item on the server, which the next account is refused
    final kept = <VaultEntry<Object?>>[];
    final newIds = <String, String>{};
    if (keepUnsent) {
      for (final found in (await _unsent()).values) {
        kept.addAll(found.keep);
        for (final id in found.sent) {
          if (needsNewIdToMove(id)) newIds[id] = newUuid();
        }
      }
    }
    // What a run knew of each space goes first: items taken off while it is kept would read as deleted for everyone
    for (final id in ids) {
      _dropSpace(id);
    }
    await _host.saveScopeStates();
    await _vault.store.flush();
    await _vault.expectRenames(newIds);
    var made = const <String, String>{};
    await _vault.applyReshaped((held) {
      var next = held;
      for (final entry in kept) {
        final from = entry.spaceId;
        final now = entriesOf(next).where((e) => e.id == entry.id && e.spaceId == from).firstOrNull;
        if (now == null) continue;
        next = _relinkedAfterMove(next, listsWithEntry(next, now.inSpace(null) as VaultEntry<Object?>), now.id, from, null);
      }
      final (lists: renamedLists, ids: renames) = renamedIn(next, newIds);
      next = renamedLists;
      made = renames;
      for (final id in ids) {
        next = applyScope(next, id, const Lists());
      }
      return next;
    });
    await _forgetUnmade(newIds, made);
    if (made.isNotEmpty) await renamed?.call(made);
    _heldFiles.clear();
    _rows = null;
    await _vault.store.flush();
  }

  List<NoteAttachment> _filesOf(VaultEntry<Object?> entry) => switch (entry) {
    final SecureNote note => note.files,
    final VaultFile item => [item.file],
    _ => const [],
  };

  /// [entry] as it takes a new id: a file whose bytes are held here ([holdKeptFiles]) no longer names the server's copy,
  /// which is the old item's, so that it goes up again under the new one.
  VaultEntry<Object?> _unnamedIfHeld(VaultEntry<Object?> entry) {
    NoteAttachment moved(NoteAttachment file) => _heldFiles.contains(file.id) ? kmUnnamedFile(file) : file;
    return switch (entry) {
      final SecureNote note when note.files.isNotEmpty => note.copyWith(attachments: [for (final file in note.files) moved(file)]),
      final VaultFile item => item.copyWith(file: moved(item.file)),
      _ => entry,
    };
  }

  // ─── New ids ────────────────────────────────────────────────────────

  /// Moves what this browser keeps by entry id, besides the entries, to new ids (set by the core service).
  Future<void> Function(Map<String, String> ids)? renamed;

  /// Puts the vault's entries under the ids [ids] maps to, what this browser keeps by id with them, and has the vault stored:
  /// what a move to Klavidor Server asks when another owner holds an id there. Answers the renames made ([renamedIn]).
  Future<Map<String, String>> renameVault(Map<String, String> ids) async {
    await _vault.expectRenames(ids);
    var made = const <String, String>{};
    await _vault.applyReshaped((held) {
      final (:lists, ids: renames) = renamedIn(held, ids);
      made = renames;
      return lists;
    });
    await _vault.store.flush();
    await _forgetUnmade(ids, made);
    if (made.isNotEmpty) await renamed?.call(made);
    return made;
  }

  /// Takes out of what was written down the renames of [asked] that were not [made].
  Future<void> _forgetUnmade(Map<String, String> asked, Map<String, String> made) => _vault.renamesDone([
    for (final id in asked.keys)
      if (!made.containsKey(id)) id,
  ]);

  /// Finishes the renames a stopped worker left: the entry is stored under its new id, and its pick, place, waiting files, draft,
  /// collection and what links to it may still name the old one. One whose old id is still held was never stored, and is
  /// forgotten, after what was stored before it and names the new id names the old one again.
  Future<void> finishRenames() async {
    final written = await _vault.pendingRenames();
    if (written.isEmpty) {
      await _mendLinks();
      return;
    }
    final held = {for (final entry in entriesOf(_vault.lists)) entry.id};
    final ids = <String, String>{};
    final unstored = <String, String>{};
    for (final from in written.keys) {
      if (held.contains(from)) {
        final to = written[from]!;
        if (!held.contains(to)) unstored[to] = from;
        continue;
      }
      final seen = {from};
      for (var to = written[from]; to != null && seen.add(to); to = written[to]) {
        if (held.contains(to)) {
          ids[from] = to;
          break;
        }
      }
    }
    // The lists are stored one kind after another: what a stop left naming the other id. Written down before the names are
    // forgotten, until nothing names it: no space is checked yet, so an entry of a Klavidor Server space waits for a run
    await _vault.expectLinks({...ids, ...unstored});
    await _mendLinks();
    await _vault.renamesDone([
      for (final from in written.keys)
        if (!ids.containsKey(from)) from,
    ]);
    if (ids.isEmpty) return;
    for (final MapEntry(:key, value: state) in _host.scopeStates.entries.toList()) {
      if (!spaceCollectionsOf(state.extra).keys.any(ids.containsKey)) continue;
      _host.scopeStates[key] = ScopeState(known: state.known, lastSyncAt: state.lastSyncAt, extra: spaceExtraWithNewIds(state.extra, ids));
    }
    await _host.saveScopeStates();
    await renamed?.call(ids);
  }

  /// Writes down the renames of [renames], old to new, that an entry this account may yet edit still names: one of a space
  /// that wasn't checked when they were made ([_mendLinks]).
  Future<void> keepNamed(Map<String, String> renames) async {
    final named = renamesStillNamed(_vault.lists, renames, mayWrite: _mayYetWrite);
    await _vault.expectLinks({
      for (final MapEntry(:key, :value) in renames.entries)
        if (named.contains(key)) key: value,
    });
  }

  /// Whether [entry] may be rewritten here now, or may be once its space has been checked and its fingerprint compared. False
  /// for one this account only reads.
  bool _mayYetWrite(VaultEntry<Object?> entry) {
    if (_mayWrite(entry)) return true;
    final hold = _holds[entry.spaceId];
    return hold == null || !hold.compared;
  }

  /// Rewrites what still names an id a rename left behind ([VaultService.pendingLinks]), where this account may edit the entry,
  /// and forgets those no entry names that it may yet edit. Answers whether anything was rewritten.
  Future<bool> _mendLinks() async {
    final written = await _vault.pendingLinks();
    if (written.isEmpty) return false;
    // An id an entry holds is that entry's (again): what names it is right
    Map<String, String> wanted(Lists lists) {
      final held = {for (final entry in entriesOf(lists)) entry.id};
      return {
        for (final MapEntry(:key, :value) in written.entries)
          if (!held.contains(key)) key: value,
      };
    }

    Lists mended(Lists lists) => withNewIds(lists, wanted(lists), now: _millis, mayWrite: _mayWrite);
    final changed = !sameLists(mended(_vault.lists), _vault.lists);
    if (changed) {
      await _vault.applyReshaped(mended);
      await _vault.store.flush();
    }
    final lists = _vault.lists;
    final named = renamesStillNamed(lists, wanted(lists), mayWrite: _mayYetWrite);
    await _vault.linksMended([
      for (final id in written.keys)
        if (!named.contains(id)) id,
    ]);
    return changed;
  }

  /// The ids [newIdsFor] made since [startSync].
  final Set<String> _madeIds = {};

  void startSync() => _madeIds.clear();

  /// [lists] and the state [extra] of the space [scope] (null: the vault's own) once the entries [taken], whose ids the server
  /// holds for another owner, have new ones ([newIdsFor]). An entry stays in its collection: under an id the space says
  /// nothing of it would go to the first one, which more members may read.
  Future<({Lists lists, Map<String, Object?> extra, Map<String, String> ids})> withIdsTaken(
    String? scope,
    Lists lists,
    Map<String, Object?> extra,
    Iterable<String> taken,
  ) async {
    final ids = await newIdsFor(scope, lists, taken);
    if (ids.isEmpty) return (lists: lists, extra: extra, ids: ids);
    final (lists: next, ids: made) = renamedIn(lists, ids);
    _madeIds.addAll(made.values);
    if (made.isEmpty) return (lists: lists, extra: extra, ids: made);
    if (scope == null) return (lists: next, extra: extra, ids: made);
    // The hold says which collection each entry is in, which decides what of it is hidden. The old ids stay in it: the write
    // of these lists can still be dropped for a change made meanwhile
    if (_holds[scope] case final hold?) {
      _holds[scope] = SpaceHold(
        chain: hold.chain,
        account: hold.account,
        // An entry held under its new id already keeps the collection it is in
        collections: {for (final MapEntry(:key, :value) in made.entries) value: ?hold.collections[key], ...hold.collections},
        compared: hold.compared,
      );
    }
    return (lists: next, extra: spaceExtraWithNewIds(extra, made), ids: made);
  }

  /// A new id for each of [taken], the entries of [lists] (the whole vault) a run of [scope] left off because another owner
  /// holds their id on the server: `kmRefusedIds`, the one every device that sees the refusal makes, so none makes a second copy.
  /// The new item can't name the old one's server files, so their bytes are held here first, to go up again: an entry with a
  /// file that can't be had keeps its id, and its names, for a later run. One that got its id this sync is left as it is: a
  /// server that refuses every id would otherwise have it renamed without end.
  Future<Map<String, String>> newIdsFor(String? scope, Lists lists, Iterable<String> taken) async {
    final movable = <String>[];
    for (final id in taken) {
      if (_madeIds.contains(id)) continue;
      final entry = entriesOf(lists).where((entry) => entry.id == id).firstOrNull;
      if (entry == null) continue;
      final named = [
        for (final file in _filesOf(entry))
          if (kmServerFileId(file) != null) file,
      ];
      if (named.isNotEmpty) {
        final held = await holdFiles?.call(entry, named) ?? const <String>{};
        if (held.length < named.length) continue;
        _heldFiles.addAll(held);
      }
      movable.add(id);
    }
    if (movable.isEmpty) return const {};
    final account = scope == null ? _host.kemlockTarget?.accountId : null;
    final owner = scope != null ? Owner.space(serverSpaceUuidOrNull(scope) ?? scope) : (account == null ? null : Owner.user(account));
    // A vault with no account has no server to refuse an id
    if (owner == null) return {for (final id in movable) id: newUuid()};
    // The id of a copy kept apart is made under the account's key: without it the rename waits for a later run
    final copyKey = await _host.copyKey();
    if (copyKey == null) return const {};
    try {
      return kmRefusedIds(lists, movable, owner, copyKey: copyKey);
    } finally {
      copyKey.fillRange(0, copyKey.length, 0);
    }
  }

  /// [lists] with each entry of [ids] under its new id, its files held here to go up again, and what names it following, but for
  /// an entry this account may not edit. `ids` answers the renames made (`renamesMade`): one that would lose something is not, and
  /// what is kept by entry id follows these alone.
  ({Lists lists, Map<String, String> ids}) renamedIn(Lists lists, Map<String, String> ids) {
    final made = renamesMade(lists, ids);
    // An entry's server files are named under its old id: of those that take a new one, the files held here go up again. Joining
    // compares files without the server file each names, so this changes none of what is made
    final next = [
      for (final entry in entriesOf(lists))
        if (made.containsKey(entry.id)) _unnamedIfHeld(entry),
    ].fold(lists, listsWithEntry);
    return (lists: withNewIds(next, made, now: _millis, mayWrite: _mayWrite), ids: made);
  }

  /// Whether [entry] may be rewritten here: not one of a space that isn't checked, or that this account may only read.
  bool _mayWrite(VaultEntry<Object?> entry) {
    try {
      requireEdit(entry.spaceId, entry.id);
      return true;
    } on CoreFailure {
      return false;
    }
  }

  /// What the last run of each space stopped on, by space id.
  Map<String, String> get problems => _problems;

  /// Whether a space's last run stopped on older data: its server was restored from a backup.
  bool get anyRestored => _problems.values.contains(SyncProblem.kemlockOlder.name);

  /// Takes what the server serves now as the base of each space that stopped so, as the app does: only the deletions of its
  /// cache stay, and the next run reads the space again, sends what this browser holds that is newer and deletes again what it
  /// saw deleted. False when none had stopped.
  Future<bool> forgetRestored() async {
    final session = _vault.requireSession();
    // The list is stored too: a worker started since has not run any space yet
    final stored = await _vault.vault.loadEncryptedValue(keySpacesOlder, session);
    final stopped = <String>{
      if (stored is List<Object?>) ...stored.whereType<String>(),
      for (final MapEntry(:key, :value) in _problems.entries)
        if (value == SyncProblem.kemlockOlder.name) key,
    };
    for (final id in stopped) {
      final moved = _host.syncSettings.spaces.where((space) => space.id == id).firstOrNull?.onServer;
      final key = spaceCacheKey(moved?.uuid ?? id);
      final cache = await _vault.vault.loadEncryptedValue(key, session);
      if (cache != null) {
        await KmCacheStore(
          key,
          load: (key) => _vault.vault.loadEncryptedValue(key, session),
          save: (key, value) => _vault.vault.saveEncryptedValue(key, value, session),
          flush: _vault.store.flush,
        ).write(spaceCacheForRestored(KmCache.fromJson(cache), now: _millis));
      }
      _problems.remove(id);
    }
    _vault.vault.removeEncryptedValue(keySpacesOlder);
    await _vault.store.flush();
    return stopped.isNotEmpty;
  }

  /// What this browser keeps of the space [id] beside its items and its anchor.
  void _dropSpace(String id) {
    _host.scopeStates.remove(id);
    _vault.vault
      ..removeEncryptedValue(spaceCacheKey(id))
      ..removeEncryptedValue(kmSentKey(spaceCacheKey(id)));
    _holds.remove(id);
    _problems.remove(id);
    _gone.remove(id);
  }

  /// A row of the last listing with what has moved since it was made: how many items the space holds here, and its last sync.
  Object? _counted(Object? row) {
    final held = row! as Map<String, Object?>;
    final id = held['id']! as String;
    return {...held, 'items': _itemCount(id), 'lastSync': ?_host.scopeStates[id]?.lastSyncAt};
  }

  /// The spaces of the account on its server, each with its chain verified, and the WebDAV ones. A server that can't be reached
  /// leaves the rows of the last listing, with the problem. Without [refresh] the last listing is answered as it is; when there is
  /// none yet the server is asked all the same, since an empty answer would say that there is no space.
  Future<Map<String, Object?>> list({bool refresh = true}) async {
    final dav = _davRows();
    if (_host.kemlockTarget == null) return {'available': false, 'server': const <Object?>[], 'webdav': dav};
    try {
      if (!refresh && _rows != null) {
        return {
          'available': true,
          'server': [...?_rows?.map(_counted), ..._goneRows()],
          'webdav': dav,
          'problem': ?_listProblem,
          'homeAway': ?_host.homeAway(),
        };
      }
      final rows = await _run((connection, account) async {
        final rows = <Object?>[];
        final states = _host.scopeStates;
        // A space that moved is listed once, as the WebDAV space it was, which opens its server space
        final movedIds = _movedServerIds();
        final listing = await _listed(connection);
        final gone = _goneFrom(states, listing).gone;
        for (final id in gone) {
          _holds.remove(id);
        }
        _gone
          ..clear()
          ..addAll(gone.where((id) => _itemCount(id) > 0));
        for (final listed in listing) {
          if (movedIds.contains(listed.id)) continue;
          final sync = _sync(listed.id, connection, account);
          SpaceState? state;
          String? name;
          var compared = false;
          try {
            state = await sync.chainState();
            compared = await sync.isCompared();
            final sealed = listed.sealedName;
            // Opening the name opens the space key, which waits for first contact
            if (sealed != null && compared) {
              try {
                name = await sync.openSpaceName(state, sealed);
              } catch (_) {
                // A name that can't be opened shows the start of the id; the list still loads
                name = null;
              }
            }
          } on SpaceSyncError catch (error) {
            state = null;
            // Its page is where the server's restored copy is read and accepted, not the first contact screen
            if (error.issue == SpaceSyncIssue.rolledBack) {
              compared = true;
              _problems[listed.id] = _problemName(error);
            }
          }
          if (name != null) _names[listed.id] = name;
          final me = state?.member(account.accountId);
          final chain = state;
          final inviter = _inviterOf(me, listed.inviter);
          _inviters.remove(listed.id);
          if (inviter != null) _inviters[listed.id] = inviter;
          rows.add({
            'id': listed.id,
            'kind': 'server',
            'name': name ?? _knownName(listed.id) ?? _shortId(listed.id),
            if (name == null && _knownName(listed.id) == null) 'unnamed': true,
            'status': _status(state, account.accountId, accepted: listed.accepted, compared: compared),
            'compared': compared,
            'inviter': ?inviter?.email,
            if (me != null && me.inSpace) 'role': me.role.wire,
            if (state != null) 'members': state.members.values.where((member) => member.inSpace).length,
            // Whether a new item can be put in it: some collection this account may edit
            if (chain != null)
              'canAdd':
                  compared &&
                  (me?.isConfirmed ?? false) &&
                  chain.collections.keys.any((c) => chain.accessOf(account.accountId, c)?.edit ?? false),
            'items': _itemCount(listed.id),
            'lastSync': ?states[listed.id]?.lastSyncAt,
            'problem': ?_problems[listed.id],
          });
        }
        return rows;
      });
      _rows = rows;
      _listProblem = null;
    } on CoreFailure {
      rethrow;
    } catch (error) {
      _listProblem = problemOf(error).name;
    }
    return {
      'available': true,
      'server': [...?_rows, ..._goneRows()],
      'webdav': dav,
      'problem': ?_listProblem,
      'homeAway': ?_host.homeAway(),
    };
  }

  // ─── One space ──────────────────────────────────────────────────────

  /// [Access] of [member] to the collection of [entry] in [hold]'s chain; the entry's collection is the scope state's, else the
  /// first collection, where a new entry goes (`KmSpaceSync` plans the same).
  String? _collectionOf(SpaceHold hold, String entryId) => hold.collections[entryId] ?? hold.chain.collections.keys.firstOrNull;

  /// What this account may do with [entryId] of the server space [space]: null while the space's chain isn't verified.
  Access? _access(String space, String entryId) {
    final hold = _holds[space];
    // A space whose fingerprint wasn't compared, or one the account isn't confirmed in, gives it nothing
    if (hold == null || !hold.compared) return null;
    final me = hold.chain.member(hold.account);
    if (me == null || !me.isConfirmed) return null;
    final collection = _collectionOf(hold, entryId);
    return collection == null ? null : hold.chain.accessOf(hold.account, collection);
  }

  /// Whether [space] is a WebDAV space of the settings that has not moved: no roles, no grants, and every password open to whoever
  /// holds the key.
  bool _plainDav(String space) => _host.syncSettings.spaces.any((s) => s.id == space && !s.movedToServer);

  /// Whether the items of [space] (null or empty for the vault's own) have a server to hold their files: every one but a WebDAV space.
  bool carriesFiles(String? space) => space == null || space.isEmpty || !_plainDav(space);

  /// Whether the files of [space]'s items are kept by this browser and travel in the space's WebDAV folder: a WebDAV space that has
  /// not moved to Klavidor Server.
  bool keepsFilesInFolder(String? space) => space != null && space.isNotEmpty && _plainDav(space);

  /// Refuses a change to an entry of [space] (null or empty for the vault's own) the chain doesn't let this account make:
  /// a view-only grant, a space not verified yet, a member no longer confirmed. The WebDAV spaces have no roles.
  void requireEdit(String? space, String entryId) {
    if (space == null || space.isEmpty || _plainDav(space)) return;
    // A WebDAV space that moved is governed by its chain, which is held under its WebDAV id
    final hold = _holds[space];
    if (hold == null) throw const CoreFailure('space_notChecked', 'the space has not been checked yet');
    if (!(_access(space, entryId)?.edit ?? false)) throw const CoreFailure('space_readOnly', 'a space where this account may not edit');
  }

  /// Whether the password of [login] is hidden from this account (the app's `HiddenPasswords.hides`): a login of a space whose
  /// chain isn't verified yet counts as hidden, unless it is a WebDAV space that has not moved.
  bool hides(String? space, String entryId) {
    if (space == null || space.isEmpty) return false;
    final hold = _holds[space];
    if (hold == null) return !_plainDav(space);
    if (!hold.compared) return true;
    final collection = hold.collections[entryId];
    if (collection != null) {
      final access = hold.chain.accessOf(hold.account, collection);
      return access == null || access.hidePasswords;
    }
    final mine = hold.chain.collectionsOf(hold.account);
    if (mine.isEmpty) return true;
    return mine.every((id) => hold.chain.accessOf(hold.account, id)?.hidePasswords ?? true);
  }

  /// The collection of the passkey [entryId] in [hold]: the scope state's, null while it isn't known (the core's rules then ask for any).
  String? _passkeyCollection(SpaceHold hold, String entryId) => hold.collections[entryId];

  /// The verified chain's hold of the server space [space] this account is confirmed in and compared, or null: a space not checked yet,
  /// one whose fingerprint wasn't compared, or one this account isn't confirmed in gives a passkey nothing (fail closed).
  SpaceHold? _passkeyHold(String space) {
    final hold = _holds[space];
    if (hold == null || !hold.compared) return null;
    final me = hold.chain.member(hold.account);
    return me == null || !me.isConfirmed ? null : hold;
  }

  /// Whether this account may sign in with the passkey [entryId] of [space] (null or empty: the vault's own, always). A WebDAV space has
  /// no roles or policies, so every member may; a server space needs its verified chain, access to the collection and the policy
  /// "Members can use shared passkeys" on (`mayUseSpacePasskey`).
  bool mayUsePasskey(String? space, String entryId) {
    if (space == null || space.isEmpty || _plainDav(space)) return true;
    final hold = _passkeyHold(space);
    if (hold == null) return false;
    return mayUseSpacePasskey(hold.chain, hold.account, _passkeyCollection(hold, entryId));
  }

  /// Whether the passkey's private key may leave [space] for the vault (a move out): no grant that hides passwords, and the space allows
  /// exports (`mayExportSpacePasskeyKey`). A WebDAV space has neither.
  bool mayExportPasskey(String? space, String entryId) {
    if (space == null || space.isEmpty || _plainDav(space)) return true;
    final hold = _passkeyHold(space);
    if (hold == null) return false;
    return mayExportSpacePasskeyKey(hold.chain, hold.account, _passkeyCollection(hold, entryId));
  }

  /// Whether the server space [space] lets its members use shared passkeys (a passkey moved into one that doesn't would be shut away);
  /// always for a WebDAV space, and for a space nobody checked (the move refuses that one as `space_notChecked` further on).
  bool _spaceAllowsPasskeys(String space) {
    if (_plainDav(space)) return true;
    final hold = _holds[space];
    return hold == null || spaceAllowsPasskeyUse(hold.chain);
  }

  /// The ids of the logins whose password is hidden from this account: what nothing may show, copy, export or send.
  List<String> hiddenLoginIds() => [
    for (final login in _vault.lists.logins)
      if (hides(login.spaceId, login.id)) login.id,
  ];

  /// The `space` of an item's view: where it is, whether this account may change it, and whether its password is hidden.
  Map<String, Object?>? note(String? space, String entryId, {bool login = false}) {
    if (space == null || space.isEmpty) return null;
    final dav = _plainDav(space);
    final canEdit = dav || (_access(space, entryId)?.edit ?? false);
    final hold = _holds[space];
    final request = login && !dav ? passwordRequestOn(space, entryId) : null;
    return {
      'id': space,
      'name': _spaceName(space),
      'canEdit': canEdit,
      if (login) 'passwordHidden': hides(space, entryId),
      if (!dav && hold != null) 'collection': ?_collectionOf(hold, entryId),
      if (!dav && hold != null) 'collectionName': ?_collectionNameOf(space, _collectionOf(hold, entryId)),
      // A manager of the login's collection may ask its editors to change the password; while a request stands, the editors see a
      // banner (the server's row, read after the last sync) and the manager sees the date
      if (login && !dav && hold != null && hold.compared && canManageCollection(hold.chain, hold.account, hold.collections[entryId]))
        'canRequestChange': true,
      if (request != null) 'passwordRequest': {'at': request.requestedAt},
    };
  }

  /// The name the chain's commitment opened for [collection] of [space], or null (the page then shows the start of its id).
  String? _collectionNameOf(String space, String? collection) => collection == null ? null : _collectionNames[space]?[collection];

  List<_Item> _itemsOf(String space) {
    final lists = _vault.live;
    return [
      for (final login in lists.logins)
        if (login.spaceId == space) (id: login.id, kind: 'login', name: login.name),
      for (final account in lists.accounts)
        if (account.spaceId == space) (id: account.id, kind: 'code', name: account.issuer.isEmpty ? account.label : account.issuer),
      for (final service in lists.backupServices)
        if (service.spaceId == space) (id: service.id, kind: 'backupCodes', name: service.serviceName),
      for (final note in lists.notes)
        if (note.spaceId == space) (id: note.id, kind: 'note', name: note.title),
      for (final card in lists.cards)
        if (card.spaceId == space) (id: card.id, kind: 'card', name: card.name),
      for (final identity in lists.identities)
        if (identity.spaceId == space) (id: identity.id, kind: 'identity', name: identity.name),
      for (final key in lists.keys)
        if (key.spaceId == space) (id: key.id, kind: 'key', name: key.name),
      for (final passkey in lists.passkeys)
        if (passkey.spaceId == space) (id: passkey.id, kind: 'passkey', name: passkey.displayName),
      for (final file in lists.files)
        if (file.spaceId == space) (id: file.id, kind: 'file', name: file.name),
    ];
  }

  bool _allows(SpaceState state, ChainAction Function() make) {
    try {
      return checkAction(state, make().entry).problem == null;
    } catch (_) {
      return false;
    }
  }

  /// The row of [member] as the page shows it: the chain's status with what the server adds for an accepted invitation.
  String _memberStatus(SpaceMember member, {required bool accepted, required bool reconfirm}) {
    if (member.status == MemberStatus.removed) return 'removed';
    if (member.status == MemberStatus.invited) return accepted ? 'accepted' : 'invited';
    if (reconfirm) return 'reconfirm';
    return member.rekeySeq != null ? 'rekeyed' : 'confirmed';
  }

  /// A space as its page shows it. The chain is read and verified first; a space that doesn't verify throws `space.sync.cantBeChecked`.
  Future<Map<String, Object?>> space(String id) => _run((connection, account) async {
    _requireServerSpace(id);
    final sync = _sync(id, connection, account);
    final state = await sync.chainState();
    final compared = await sync.isCompared();
    final me = state.member(account.accountId);
    if (me == null || !me.inSpace) throw const CoreFailure('space_action_cantApply', 'not in the space');
    final listed = [
      for (final space in await _listed(connection))
        if (space.id == id) space,
    ];
    final accepted = listed.isNotEmpty && listed.first.accepted;
    var name = _knownName(id);
    // The names of the space, its collections and its groups open through the chain's commitments, which wait for first contact; a
    // read that fails leaves the names this session knew, and the id's start stands in for a name nobody opened
    if (compared) {
      try {
        final names = await sync.openNames(state);
        name = names.space ?? name;
        _collectionNames[id] = names.collections;
        _groupNames[id] = names.groups;
      } catch (_) {
        // The id's start stands in for them
      }
    }
    if (name != null) _names[id] = name;
    // What the server tells of the members beside the chain: names, and the bundles an admin compares and confirms
    var members = const SpaceMembers();
    if (compared && me.isConfirmed) {
      try {
        members = await SpaceMembersClient(connection: connection, server: connection.server, space: id).read(state);
      } catch (_) {
        members = const SpaceMembers();
      }
    }
    String named(String member) => members.names[member] ?? _shortId(member);
    final homeAway = _host.homeAway();
    final confirmed = me.isConfirmed && compared;
    final canAct = confirmed && homeAway == null;
    final rows = <Object?>[];
    final order = state.members.values.where((member) => member.inSpace).toList()..sort((a, b) => a.id.compareTo(b.id));
    for (final member in order) {
      final you = member.id == account.accountId;
      final offer = members.offers[member.id];
      final reconfirm = members.reconfirm.contains(member.id);
      final roles = [
        for (final role in const [SpaceRole.owner, SpaceRole.admin, SpaceRole.member])
          if (canAct &&
              member.isConfirmed &&
              role != member.role &&
              !you &&
              _allows(
                state,
                () => ChainAction(
                  entry: buildRole(state: state, by: account.accountId, member: member.id, role: role, at: 0),
                ),
              ))
            role.wire,
      ];
      final manageable =
          canAct && !you && _allows(state, () => buildRemoveAction(state: state, by: account.accountId, member: member.id, at: 0));
      rows.add({
        'id': member.id,
        'name': named(member.id),
        'role': member.role.wire,
        'status': _memberStatus(member, accepted: offer != null, reconfirm: reconfirm),
        'you': you,
        'canRemove': manageable,
        'roles': roles,
        'canConfirm': manageable && offer != null && (member.status == MemberStatus.invited || (member.isConfirmed && reconfirm)),
        'canResend': manageable && member.status == MemberStatus.invited && offer == null,
        if (offer != null) 'digits': offer.bundle.fingerprintDigits,
      });
    }
    String? collectionAccess(String collection) {
      final access = state.accessOf(account.accountId, collection);
      if (access == null) return null;
      if (access.manage) return 'manage';
      return '${access.edit ? 'edit' : 'view'}${access.hidePasswords ? 'Hidden' : ''}';
    }

    bool mayGrant(String collection) =>
        me.isConfirmed &&
        (me.role == SpaceRole.owner || me.role == SpaceRole.admin || (state.accessOf(account.accountId, collection)?.manage ?? false));
    final collections = <Object?>[];
    for (final collection in (state.collections.keys.toList()..sort())) {
      final info = state.collections[collection]!;
      final grants = (state.grants[collection] ?? const <String, CollectionPermission>{}).entries.toList()
        ..sort((a, b) => a.key.compareTo(b.key));
      final granted = [for (final grant in grants) Grantee.parse(grant.key)];
      collections.add({
        'id': collection,
        'name': ?_collectionNameOf(id, collection),
        'keyVersion': info.keyVersion,
        'marked': info.marked,
        'myAccess': ?collectionAccess(collection),
        'canGrant': canAct && mayGrant(collection),
        'grants': [
          for (final grant in grants)
            {
              'grantee': grant.key,
              'name': Grantee.parse(grant.key).isGroup ? '' : named(Grantee.parse(grant.key).id),
              'group': Grantee.parse(grant.key).isGroup,
              'permission': grant.value.wire,
            },
        ],
        'withoutGrant': [
          for (final member in order)
            if (!granted.contains(Grantee.user(member.id))) {'id': member.id, 'name': named(member.id)},
        ],
      });
    }
    final policies = state.policies;
    final master = policies['masterPassword'];
    final items = <Object?>[];
    for (final item in _itemsOf(id)) {
      final access = _access(id, item.id);
      final hold = _holds[id];
      items.add({
        'id': item.id,
        'kind': item.kind,
        'name': item.name,
        'canEdit': access?.edit ?? false,
        if (item.kind == 'login') 'passwordHidden': hides(id, item.id),
        // A passkey a member can't sign in with (the policy, or no access) is listed and says so; its key is never in a view
        if (item.kind == 'passkey') 'passkeyUse': mayUsePasskey(id, item.id),
        if (item.kind == 'passkey') 'keyHidden': !mayExportPasskey(id, item.id),
        'collection': ?(hold == null ? null : _collectionOf(hold, item.id)),
        'collectionName': ?(hold == null ? null : _collectionNameOf(id, _collectionOf(hold, item.id))),
      });
    }
    final onlyOwner = me.isConfirmed && me.role == SpaceRole.owner && state.confirmedOwners == 1;
    // What a key replacement that stopped left under an old key, and this browser can write again
    final leftUnderOld = confirmed ? await sync.itemsUnderOldKey(state) : 0;
    // Members a restore brought back, for whom nothing is written until each is removed again or kept
    final returned = compared ? await sync.returnedMembers(state) : const <String>{};
    // Those this browser can't say had been removed are worded as a doubt
    final unchecked = returned.isEmpty ? const <String>{} : await sync.uncheckedMembers(state);
    return {
      'returned': [
        for (final member in returned) {'id': member, 'name': named(member), if (unchecked.contains(member)) 'unchecked': true},
      ],
      'id': id,
      'name': name ?? _shortId(id),
      'status': _status(state, account.accountId, accepted: accepted, compared: compared),
      'compared': compared,
      'role': me.role.wire,
      'memberStatus': _memberStatus(me, accepted: accepted, reconfirm: false),
      'homeAway': ?homeAway,
      'members': rows,
      'collections': collections,
      'items': items,
      'policies': {
        'flags': [
          for (final flag in policies.keys)
            if (policies[flag] == true && flag != noPasskeyUsePolicy) flag,
        ]..sort(),
        if (master is Map<String, Object?> && master['minLength'] is int) 'minLength': master['minLength'],
        // "Members can use shared passkeys": on unless the Owner turned `noPasskeyUse` on
        'passkeyUse': policies[noPasskeyUsePolicy] != true,
      },
      'accountRecovery': policies['accountRecovery'] == true,
      'keys': {
        'spaceKeyVersion': state.spaceKeyVersion,
        'needReplacing': state.keysNeedReplacing,
        'itemsUnderOldKey': leftUnderOld,
        'canReplace': canAct && (_mayReplace(state, me) || leftUnderOld > 0),
      },
      'canInvite':
          canAct &&
          _allows(state, () => buildInviteAction(state: state, by: account.accountId, member: _probe, role: SpaceRole.member, at: 0)),
      'canLeave': confirmed && !onlyOwner,
      'onlyOwner': onlyOwner,
    };
  });

  /// Whether [me] may replace a key the chain marks, as the page offers it: the space key for an Owner or an Admin, a collection's
  /// for a member who may edit it. While the space key is marked nothing is written, so only who may replace that one is offered.
  /// The core leaves out what this account may not replace, and the chain's own authority check decides again.
  bool _mayReplace(SpaceState state, SpaceMember me) {
    if (!state.keysNeedReplacing || !me.isConfirmed) return false;
    final admin = me.role == SpaceRole.owner || me.role == SpaceRole.admin;
    if (state.spaceKeyMarked) return admin;
    return state.markedCollections.any((collection) => state.accessOf(me.id, collection)?.edit ?? false);
  }

  /// An account id no member has, to ask the chain whether an invitation would be allowed at all.
  static const _probe = '00000000-0000-4000-8000-000000000001';

  void _requireServerSpace(String id) {
    if (!isServerSpaceId(id)) throw const CoreFailure(CoreFailure.invalid, 'not a space on Klavidor Server');
  }

  // ─── First contact ──────────────────────────────────────────────────

  /// Who invited this account to each space it waits to be confirmed in, as the last listing gave them.
  final _inviters = <String, SpaceInviter>{};

  /// [listed], while [me] waits to be confirmed and the verified chain says that same account invited it: an email the server
  /// gives for anyone else would name the wrong person beside the fingerprint to compare.
  static SpaceInviter? _inviterOf(SpaceMember? me, SpaceInviter? listed) =>
      me != null && me.status == MemberStatus.invited && me.invitedBy == listed?.account ? listed : null;

  /// What a person compares before a space holds anything here: the chain as verified, the inviter's (or confirmer's) fingerprint
  /// as it records it. Nothing is stored. [person] picks one of the Owners when the chain names no one to compare with.
  Future<Map<String, Object?>> contact(String id, {String? person}) => _run((connection, account) async {
    _requireServerSpace(id);
    final read = await _readContact(connection, account, id, person: person);
    final first = read.first;
    final state = read.state;
    final me = state.member(account.accountId);
    final inviter = _inviterOf(me, _inviters[id]);
    // Whoever is in the space reads its member list, and needs a name to know whose digits to ask for. One who is only
    // invited is told of nobody but the inviter the chain names
    var names = const <String, String>{};
    if (me != null && me.isConfirmed) {
      try {
        names = (await SpaceMembersClient(connection: connection, server: connection.server, space: id).read(state)).names;
      } catch (_) {
        names = const {};
      }
    }
    String named(String member) => member == inviter?.account ? inviter!.email : names[member] ?? _shortId(member);
    final policies = state.policies;
    return {
      'id': id,
      'name': _knownName(id) ?? _shortId(id),
      if (_knownName(id) == null) 'unnamed': true,
      'kind': first.kind.name,
      'invited': me?.status == MemberStatus.invited,
      'inviter': ?inviter?.email,
      'restored': read.restored,
      // Alone in a restored space, what is compared is this account's own fingerprint as the space records it
      'own': first.person == account.accountId,
      'person': ?first.person,
      'personName': ?(first.person == null ? null : named(first.person!)),
      'digits': ?first.bundle?.fingerprintDigits,
      'bundleSigned': first.bundleSigned,
      // The names are the server's word, and two people may go by the same one: the id tells them apart
      'candidates': [
        for (final candidate in first.candidates)
          {
            'id': candidate,
            'name': switch (names[candidate]) {
              final name? => '$name (${_shortId(candidate)})',
              null => named(candidate),
            },
          },
      ],
      'ownKeyMismatch': read.ownKeyMismatch,
      'members': state.members.values.where((member) => member.inSpace).length,
      'accountRecovery': policies['accountRecovery'] == true,
    };
  });

  // ─── A server restored from a backup ────────────────────────────────

  /// What was read of each restored space, so that only that can be accepted.
  final _restoreReviews = <String, SpaceRestorePreview>{};

  /// What accepting the server's shorter chain of [id] would change, for the person to read. Nothing is stored.
  Future<Map<String, Object?>> restorePreview(String id) => _run((connection, account) async {
    _requireServerSpace(id);
    final preview = await _sync(id, connection, account).restorePreview();
    _restoreReviews[id] = preview;
    var names = const <String, String>{};
    try {
      names = (await SpaceMembersClient(connection: connection, server: connection.server, space: id).read(preview.state)).names;
    } catch (_) {
      names = const {};
    }
    // The names are the server's: the start of the id stands beside each
    List<String> named(Set<String> members) => [
      for (final member in members) names[member] == null ? _shortId(member) : '${names[member]} (${_shortId(member)})',
    ];
    final me = preview.state.member(account.accountId);
    return {
      'head': b64urlEncode(preview.head),
      'complete': preview.complete,
      'returning': named(preview.returning),
      'unchecked': named(preview.unchecked),
      'widened': named(preview.widened),
      'missing': named(preview.missing),
      'keysRolledBack': preview.keysRolledBack,
      'canAccept': me != null && me.inSpace && me.isConfirmed,
    };
  });

  /// Accepts the chain the person read, named by its [head]: the space is then compared again before anything of it moves.
  Future<void> acceptRestore(String id, String head) => _run((connection, account) async {
    _requireServerSpace(id);
    final reviewed = _restoreReviews[id];
    if (reviewed == null || b64urlEncode(reviewed.head) != head) throw const CoreFailure('space_restore_changed', 'read it again');
    final me = reviewed.state.member(account.accountId);
    if (me == null || !me.inSpace || !me.isConfirmed) throw const CoreFailure('space_restore_notMember', '');
    await _sync(id, connection, account).acceptRestoredChain(reviewed);
    _restoreReviews.remove(id);
    _problems.remove(id);
    _holds.remove(id);
  });

  /// Writes go on although a restore brought [member] back: the person chose to keep them.
  Future<void> keepReturned(String id, String member) => _run((connection, account) async {
    _requireServerSpace(id);
    final sync = _sync(id, connection, account);
    if (!await sync.isCompared()) throw const CoreFailure('space_notCompared', 'compare the fingerprint first');
    await sync.keepReturned({member});
    _problems.remove(id);
  });

  Future<({SpaceState state, FirstContact first, ChainAnchor? anchor, bool ownKeyMismatch, bool restored})> _readContact(
    KmConnection connection,
    KmAccount account,
    String id, {
    String? person,
  }) async {
    final sync = _sync(id, connection, account);
    final contact = await sync.chainForContact();
    final state = contact.state;
    final me = state.member(account.accountId);
    if (me == null || !me.inSpace) throw const CoreFailure('space_action_cantApply', 'not in the space');
    // After a restore a fingerprint is compared whatever first contact would skip
    final restored = await sync.awaitsRestoreComparison();
    FirstContact first;
    if (person != null) {
      first = compareWith(
        state: state,
        chain: contact.records,
        person: person,
        admittedAt: firstContact(state: state, chain: contact.records, account: account.accountId).admittedAt ?? 0,
      );
    } else {
      first = firstContact(state: state, chain: contact.records, account: account.accountId);
    }
    // The creator on another device, and an account whose own key signed after it was confirmed, have nothing to compare, but only
    // if the chain records the key this device holds: a chain a server made up could name the account with its own
    var ownKeyMismatch = false;
    if (first.kind == ContactKind.creator || first.kind == ContactKind.vouched) {
      final own = await _host.ownBundle();
      ownKeyMismatch = own == null || !confirmRecordsOwnBundle(state, account.accountId, own);
    }
    if (restored) first = restoredContact(first, state, contact.records, account.accountId);
    return (state: state, first: first, anchor: contact.anchor, ownKeyMismatch: ownKeyMismatch, restored: restored);
  }

  /// The digits matched (or there was nothing to compare): stores the space's anchor as compared. [digits] is what the screen
  /// showed, and must still be the fingerprint of the key the chain records now, so a key the server changed meanwhile is never
  /// trusted for what was compared.
  Future<void> trust(String id, {String? person, String? digits}) => _run((connection, account) async {
    _requireServerSpace(id);
    final read = await _readContact(connection, account, id, person: person);
    final first = read.first;
    final anchor = read.anchor;
    if (anchor == null) throw const CoreFailure('space_invalid', 'the chain gives no anchor');
    if (read.ownKeyMismatch) throw const CoreFailure('space_ownKey', 'the chain records another key for this account');
    switch (first.kind) {
      case ContactKind.creator || ContactKind.vouched:
        break;
      case ContactKind.compare:
        final bundle = first.bundle;
        if (!first.canCompare || bundle == null || digits == null || bundle.fingerprintDigits != digits) {
          throw const CoreFailure('space_mismatch', 'the fingerprint is not the one that was compared');
        }
      case ContactKind.pickOwner:
        throw const CoreFailure('space_invalid', 'an Owner to compare with has to be picked first');
    }
    await _sync(id, connection, account).rememberAnchor(anchor, comparedAfterRestore: read.restored && first.kind == ContactKind.compare);
  });

  /// Accepts or declines the invitation to [id]. Accepting waits for first contact: nothing is accepted from a chain no one compared.
  Future<void> answer(String id, {required bool accept}) => _run((connection, account) async {
    _requireServerSpace(id);
    final sync = _sync(id, connection, account);
    if (accept && !await sync.isCompared()) {
      throw const CoreFailure('space_notCompared', 'compare the fingerprint first');
    }
    await SpaceInviteClient(connection: connection, server: connection.server, space: id).answer(accept: accept);
  });

  // ─── What a member does ─────────────────────────────────────────────

  Future<void> _act(String id, Future<void> Function(SpaceActions actions, KmAccount account, KmConnection connection) action) =>
      _run((connection, account) async {
        _requireServerSpace(id);
        final sync = _sync(id, connection, account);
        if (!await sync.isCompared()) throw const CoreFailure('space_notCompared', 'compare the fingerprint first');
        await action(sync.actions(), account, connection);
      });

  /// Makes a space named [name], with "Everyone". The maker knows its own chain: first contact is done once the chain begins with the
  /// record this device signed.
  Future<String> make(String name) => _run((connection, account) async {
    final trimmed = name.trim();
    if (trimmed.isEmpty || trimmed.length > 120) throw const CoreFailure(CoreFailure.invalid, 'a space needs a name');
    final space = newUuid();
    final sync = _sync(space, connection, account);
    // The `create` is a chain record: it goes to the home alone
    sync.requireHome();
    final bundle = KeyBundle(
      accountId: uuidBytes(account.accountId),
      keyVersion: account.keyVersion,
      kx1PublicKey: account.kx1PublicKey,
      sig1PublicKey: account.sig1PublicKey,
      // The account's own suite: a sig2 key is not a sig1 one
      sigSuite: SigSuite.fromPublicKeyLength(account.sig1PublicKey.length),
    );
    final built = await buildCreateSpace(
      account: account.accountId,
      bundle: bundle,
      bundleSignature: await signBundle(bundle, account.sig1PrivateKey),
      space: space,
      collection: newUuid(),
      name: trimmed,
      collectionName: everyoneName,
      at: _seconds,
    );
    final SignedChainEntry signed;
    try {
      signed = await signChainEntry(built.action.entry, account.sig1PrivateKey, suite: bundle.sigSuite);
      await SpaceChainClient(connection: connection, server: connection.server, space: space).append(built.action.request(signed));
    } finally {
      built.spaceKey.fillRange(0, built.spaceKey.length, 0);
      built.collectionKey.fillRange(0, built.collectionKey.length, 0);
    }
    await sync.rememberCreated(signed);
    _names[space] = trimmed;
    return space;
  });

  /// Leaves the space, and takes its items, state and anchor off this browser.
  Future<void> leave(String id) async {
    // A space the server no longer names has no chain to ask: the person's word takes what is left of it off
    if (_gone.contains(id)) return _forget(id);
    await _act(id, (actions, account, connection) async {
      final state = await actions.readChain();
      final me = state.member(account.accountId);
      if (me != null && me.isConfirmed && me.role == SpaceRole.owner && state.confirmedOwners == 1) {
        throw const CoreFailure('space_onlyOwner', 'make another member an Owner first');
      }
      await actions.leave();
    });
    await _forget(id);
  }

  /// The space's entries of every kind, its state, its cache and its anchor go; the vault's own and other spaces' stay.
  Future<void> _forget(String id) async {
    final session = _vault.requireSession();
    // What a run knew goes first, and is stored before the items go: taken off while it is kept, they would read as deleted
    // here, and for everyone, should the space come back
    _host.scopeStates.remove(id);
    await _host.saveScopeStates();
    _vault.vault
      ..removeEncryptedValue(spaceCacheKey(id))
      ..removeEncryptedValue(kmSentKey(spaceCacheKey(id)));
    await _vault.store.flush();
    await _vault.applyReshaped((held) => applyScope(held, id, const Lists()));
    final held = await _host.anchors.load(session);
    await _host.anchors.save(held.forgetting(id), session);
    await _vault.store.flush();
    _holds.remove(id);
    _problems.remove(id);
    _gone.remove(id);
    if (_rows case final rows?) {
      _rows = [
        for (final row in rows)
          if (row is Map<String, Object?> && row['id'] != id) row,
      ];
    }
  }

  /// Invites the account that has [email] as [role]. The lookup's answer is checked (its bundle's signature); an invitation
  /// grants and seals nothing, and "Everyone" goes with it as the first collection of a space nobody configures.
  Future<void> invite(String id, String email, String role) => _act(id, (actions, account, connection) async {
    final wanted = SpaceRole.fromWire(role);
    if (wanted == null || wanted == SpaceRole.custom) throw const CoreFailure(CoreFailure.invalid, 'a role of owner, admin or member');
    final found = await SpaceInviteClient(connection: connection, server: connection.server, space: id).lookup(email.trim());
    if (found == null) throw const CoreFailure('space_lookup_none');
    final state = await actions.readChain();
    final grants = {for (final collection in state.collections.keys.take(1)) collection: CollectionPermission.edit};
    await actions.invite(found.account, wanted, grants: grants);
  });

  Future<void> resend(String id, String member) => _act(id, (actions, account, connection) async {
    await SpaceInviteClient(connection: connection, server: connection.server, space: id).resend(member);
  });

  /// Confirms [member] over exactly the bundle whose digits ([digits]) the person compared, then seals the keys they are entitled to.
  Future<void> confirm(String id, String member, String digits) => _act(id, (actions, account, connection) async {
    final state = await actions.readChain();
    final offers = await SpaceMembersClient(connection: connection, server: connection.server, space: id).read(state);
    final offer = offers.offers[member];
    if (offer == null) throw const CoreFailure('space_invalid', 'this member has nothing to confirm');
    if (offer.bundle.fingerprintDigits != digits) {
      throw const CoreFailure('space_mismatch', 'the fingerprint is not the one that was compared');
    }
    await actions.confirm(
      member: member,
      bundle: offer.bundle,
      bundleSignature: offer.bundleSignature,
      confirmerSig1PrivateKey: account.sig1PrivateKey,
    );
  });

  Future<void> setRole(String id, String member, String role) => _act(id, (actions, account, connection) async {
    final wanted = SpaceRole.fromWire(role);
    if (wanted == null || wanted == SpaceRole.custom) throw const CoreFailure(CoreFailure.invalid, 'a role of owner, admin or member');
    await actions.setRole(member, wanted);
  });

  /// Removes a member, or revokes an invitation. The keys it marks wait for a replacement (the page says so).
  Future<void> remove(String id, String member) => _act(id, (actions, account, connection) async {
    if (member == account.accountId) throw const CoreFailure(CoreFailure.invalid, 'leave the space instead');
    await actions.remove(member);
  });

  /// Gives [member] [permission] on [collection], or takes the grant away when it is null.
  Future<void> grant(String id, String collection, String member, String? permission) => _act(id, (actions, account, connection) async {
    final grantee = Grantee.user(member);
    if (permission == null) {
      await actions.ungrant(collection, grantee);
      return;
    }
    final wanted = CollectionPermission.values.where((p) => p.wire == permission).firstOrNull;
    if (wanted == null) throw const CoreFailure(CoreFailure.invalid, 'no such permission');
    await actions.grant(collection, grantee, wanted);
  });

  // ─── Held items ─────────────────────────────────────────────────────

  Future<List<Object?>> held(String id) => _run((connection, account) async {
    _requireServerSpace(id);
    final found = await _sync(id, connection, account).heldItems(now: _millis);
    for (final item in found) {
      _heldCollections[item.id] = item.collection;
    }
    return [
      for (final item in found) {'id': item.id, 'kind': item.kind, 'name': item.name ?? '', 'canKeep': item.canKeep},
    ];
  });

  /// What the held item [item] of [id] holds when this browser has no accepted copy of it (`canKeep` false), for the person
  /// to look at before they keep it: who wrote it, its content as rows ([heldRows]), and `seen`, which [keepHeld] asks for.
  /// Null when there is nothing to show.
  Future<Map<String, Object?>?> heldContent(String id, String item) => _run((connection, account) async {
    _requireServerSpace(id);
    final sync = _sync(id, connection, account);
    final content = await sync.heldContent(item, now: _millis);
    if (content == null) return null;
    final chain = await sync.actions().readChain();
    var writer = content.writer;
    if (writer != null) {
      var names = const <String, String>{};
      try {
        names = (await SpaceMembersClient(connection: connection, server: connection.server, space: id).read(chain)).names;
      } catch (_) {
        names = const {};
      }
      writer = names[writer] == null ? _shortId(writer) : '${names[writer]} (${_shortId(writer)})';
    }
    // With its collection unknown, nothing secret is shown
    final collection = _heldCollections[item];
    final hidden = collection == null || hidesPasswordsFrom(chain, account.accountId, collection);
    return {'writer': ?writer, 'seen': content.seen, 'rows': heldRows(content.entry, hidden: hidden)};
  });

  /// Writes the held item [item] again. [seen], from [heldContent], says which content the person looked at, for an item
  /// with no accepted copy.
  Future<void> keepHeld(String id, String item, {String? seen}) => _run((connection, account) async {
    _requireServerSpace(id);
    await _sync(id, connection, account).keepHeld(item, now: _millis, seen: seen);
  });

  Future<void> deleteHeld(String id, String item) async {
    // Looked for before the server deletes it: a space sync that follows takes the entry away, and then nothing says what names it
    final entry = heldEntry(id, item);
    await _run((connection, account) async {
      _requireServerSpace(id);
      await _sync(id, connection, account).deleteHeld(item, now: _millis);
    });
    await dropLinksToHeld(id, item, entry);
  }

  /// The entry of [space] this device holds for the held item [item], by its id or its item id; null when it holds none.
  VaultEntry<Object?>? heldEntry(String? space, String item) {
    final owner = _vault.accountOwner?.call();
    final wanted = item.toLowerCase();
    bool named(VaultEntry<Object?> entry) =>
        entry.spaceId == space && (entry.id.toLowerCase() == wanted || linkIdOf(entry, account: owner).toLowerCase() == wanted);
    return entriesOf(_vault.lists).where(named).firstOrNull;
  }

  /// Takes the links to the held item [item] of [space] (null: the own vault), which the server has just deleted, off the
  /// entries that named it. [entry] is the
  /// copy this device held, which says every id that names it; without one the item's own id is all there is, and a stand-in with that id
  /// finds the `links` that name it (not a login's `accountId`, which needs the kind). The entries are saved apart from the delete, which
  /// is the server's: a link that can't be taken off (an end this account may not edit, or a write that fails, even one that leaves
  /// storage in part written) stays one-way, since the item is gone and nothing mends a link to it, and the delete must not fail for it:
  /// it is done on the server, and a retry would be refused as no longer held.
  Future<void> dropLinksToHeld(String? space, String item, VaultEntry<Object?>? entry) async {
    final gone = entry ?? SecureNote(id: item.toLowerCase(), title: '', addedAt: _millis).inSpace(space);
    try {
      await _vault.saveChanged((lists) => _vault.withLinksDroppedTo(lists, gone));
    } catch (_) {
      // Left as it is: see above
    }
  }

  // ─── Replacing keys ─────────────────────────────────────────────────

  /// Replaces the keys the chain marks after a member left or was removed, and re-wraps the items of the replaced collections: the
  /// app's `KmSpaceSync.replaceKeys`, with the names read from the server through the chain's commitments. The `keys` record is signed
  /// with the account's key and sent to the space's home alone, and the chain's own authority check decides whether this account may
  /// make it. A run that stopped is run again: what is still under an old key version is the progress. Answers what it did, with
  /// how many marked keys are left to a member who may replace them, and whether the critical sites' list has to be entered again.
  ///
  /// Items that don't open stop it with nothing changed, and are answered as `unreadable`; called again with their ids in
  /// [hold], they are set aside as held, from where they can only be deleted. Without that, one bad item written by a member
  /// since removed would keep the old keys in use for good.
  Future<Map<String, Object?>> replaceKeys(String id, {Set<String> hold = const {}}) => _run((connection, account) async {
    _requireServerSpace(id);
    final sync = _sync(id, connection, account);
    if (!await sync.isCompared()) throw const CoreFailure('space_notCompared', 'compare the fingerprint first');
    try {
      final done = await sync.replaceKeys(now: _millis, readNames: sync.readNames, holdUnreadable: hold);
      return {
        'rotated': done.rotated.length,
        'rewritten': done.rewritten,
        'held': done.held,
        'left': done.left.length,
        'reportStale': done.reportStale,
      };
    } on KeyReplacementError catch (error) {
      if (error.problem != KeyReplacementProblem.unreadable) rethrow;
      final names = entryNames(_vault.lists);
      return {
        'rotated': 0,
        'rewritten': 0,
        'held': 0,
        'left': 0,
        'reportStale': false,
        'unreadable': [
          for (final item in error.items) {'id': item, 'name': names[heldEntry(id, item)?.id]?.name ?? ''},
        ],
      };
    }
  });

  /// This account's own fingerprint, 12 groups of 5 digits, for the other side's comparison; null without an opened account.
  Future<String?> ownFingerprint() async => (await _host.ownBundle())?.fingerprintDigits;

  // ─── Moving items ───────────────────────────────────────────────────

  /// Puts the entry [id] of [kind] in the space [space] (null: the vault's own), in [collection] when it is a server space's. When
  /// the entry is in [space] already, only [collection] changes (`_recollect`). Needs edit where the entry is, and where it goes.
  Future<String> moveItem(String kind, String id, String? space, {String? collection}) async {
    _vault.requireSession();
    final target = space == null || space.isEmpty ? null : space;
    // Where the entry is now, and how it moves: the move is made on the lists the write holds once it has the lock, never on a copy
    // read before the waits below. An item in the Trash is not moved: it is restored first (TH-H3)
    final lists = _vault.live;
    final ({String? space})? Function(Lists) find;
    final Lists Function(Lists) move;
    switch (kind) {
      case 'login':
        find = (l) => _spaceOf(l.logins, id);
        move = (l) => _with(l, logins: [for (final e in l.logins) e.id == id ? movedIntoSpace(e, target) : e]);
      case 'code':
        find = (l) => _spaceOf(l.accounts, id);
        move = (l) => _with(l, accounts: [for (final e in l.accounts) e.id == id ? movedIntoSpace(e, target) : e]);
      case 'backupCodes':
        find = (l) => _spaceOf(l.backupServices, id);
        move = (l) => _with(l, backupServices: [for (final e in l.backupServices) e.id == id ? movedIntoSpace(e, target) : e]);
      case 'note':
        find = (l) => _spaceOf(l.notes, id);
        move = (l) => _with(l, notes: [for (final e in l.notes) e.id == id ? movedIntoSpace(e, target) : e]);
      case 'card':
        find = (l) => _spaceOf(l.cards, id);
        move = (l) => _with(l, cards: [for (final e in l.cards) e.id == id ? movedIntoSpace(e, target) : e]);
      case 'identity':
        find = (l) => _spaceOf(l.identities, id);
        move = (l) => _with(l, identities: [for (final e in l.identities) e.id == id ? movedIntoSpace(e, target) : e]);
      case 'key':
        find = (l) => _spaceOf(l.keys, id);
        move = (l) => _with(l, keys: [for (final e in l.keys) e.id == id ? movedIntoSpace(e, target) : e]);
      case 'passkey':
        find = (l) => _spaceOf(l.passkeys, id);
        move = (l) => _with(l, passkeys: [for (final e in l.passkeys) e.id == id ? movedIntoSpace(e, target) : e]);
      default:
        throw const CoreFailure(CoreFailure.invalid, 'this kind of item has no space');
    }
    final String? from = (find(lists) ?? _missing<({String? space})>()).space;
    if ((from ?? '') == (target ?? '')) {
      // Another collection of the space the entry is in: it stays where it is, with its password and key as hidden as they were
      if (target != null && collection != null) await _recollect(kind, id, target, collection);
      return id;
    }
    // Between the vault and a server space, or two of them, the item changes owner on the server, which keeps a UUID id for the
    // owner that first wrote it: it goes under a new one, and the old one is deleted where it was. So does one between a vault
    // that syncs to a server and a WebDAV space, which moves to the server under an owner of its own
    final changesOwner =
        (from != null && !_plainDav(from)) ||
        (target != null && !_plainDav(target)) ||
        (_host.kemlockTarget != null && (from == null || target == null));
    final newId = changesOwner && needsNewIdToMove(id) ? newUuid() : id;
    // The server keeps a file under one item's id, and the browser holds no file's bytes to send again under the new owner's: a note
    // with files on the server stays where it is (the app moves such a note, which sends them again)
    if (kind == 'note' && lists.notes.any((note) => note.id == id && note.files.any((file) => kmServerFileId(file) != null))) {
      throw const CoreFailure(CoreFailure.unavailable, 'a note with files on the server can not move to another owner here');
    }
    // A login whose password a grant hides stays where it is: moving it to the vault, or to a space that doesn't hide it, would show it
    if (kind == 'login' && hides(from, id)) throw const CoreFailure('space_hidden', 'a login whose password is hidden');
    // A passkey leaving a space hands its private key to the vault: only to a member who may be given it (no hidden passwords, exports
    // allowed), and one going into a server space that has shut its passkeys would be useless there
    if (kind == 'passkey') {
      if (!mayExportPasskey(from, id)) throw const CoreFailure('space_passkeyKeyHidden', 'a passkey whose key this account may not take');
      if (target != null && !_spaceAllowsPasskeys(target)) {
        throw const CoreFailure('space_passkeysClosed', 'a space where members may not use shared passkeys');
      }
    }
    // Taking an entry out of a space is a write there, and so is putting one in
    requireEdit(from, id);
    if (target != null) {
      if (_plainDav(target)) {
        if (collection != null) throw const CoreFailure(CoreFailure.invalid, 'a WebDAV space has no collections');
      } else {
        if (_host.syncSettings.spaces.any((s) => s.id == target)) {
          throw const CoreFailure('space_readOnly', 'a space that moved to Klavidor Server');
        }
        final hold = _holds[target];
        if (hold == null) throw const CoreFailure('space_notChecked', 'the space has not been checked yet');
        // With none named, the first one this account may edit: the space's first may be one it only views
        final ids = hold.chain.collections.keys;
        final chosen = collection ?? ids.where((c) => hold.chain.accessOf(hold.account, c)?.edit ?? false).firstOrNull ?? ids.firstOrNull;
        final info = chosen == null ? null : hold.chain.collections[chosen];
        if (chosen == null || info == null) throw const CoreFailure(CoreFailure.invalid, 'no such collection');
        // The account must be confirmed in a space it compared: an invited or uncompared one holds nothing here, and wipes what is put in
        final me = hold.chain.member(hold.account);
        if (!hold.compared || me == null || !me.isConfirmed) {
          throw const CoreFailure('space_notChecked', 'the space is not one this account is confirmed in');
        }
        if (!(hold.chain.accessOf(hold.account, chosen)?.edit ?? false)) {
          throw const CoreFailure('space_readOnly', 'a collection where this account may not edit');
        }
        final held = _host.scopeStates[target] ?? const ScopeState(known: []);
        _host.scopeStates[target] = ScopeState(
          known: held.known,
          lastSyncAt: held.lastSyncAt,
          extra: withSpaceCollections(held.extra, {...spaceCollectionsOf(held.extra), newId: chosen}),
        );
        await _host.saveScopeStates();
        // And for this session, until the run says it: what may be done with the item, and what of it is hidden, is the
        // chosen collection's, not the first one's
        _holds[target] = SpaceHold(
          chain: hold.chain,
          account: hold.account,
          collections: {...hold.collections, newId: chosen},
          compared: hold.compared,
        );
      }
    }
    // A note's files that only the folder it comes from holds are fetched before it goes into a WebDAV space, whose run would name them in
    // the folder and never find their bytes to upload
    if (kind == 'note' && target != null && _plainDav(target)) {
      final files = lists.notes.where((note) => note.id == id).expand((note) => note.files).toList();
      if (files.isNotEmpty) await bringFiles?.call(from, files);
    }
    if (newId != id) await _vault.expectRenames({id: newId});
    await _vault.saveChanged((held) {
      // The entry may have gone, or moved, while the waits above went on: then there is nothing to move, and nothing is written
      final now = find(liveListsOf(held));
      if (now == null) throw const CoreFailure(CoreFailure.notFound, 'no such item');
      if ((now.space ?? '') != (from ?? '')) throw const CoreFailure(CoreFailure.stale, 'the item is not where it was');
      final moved = _relinkedAfterMove(held, move(held), id, from, target);
      // Nothing holds the new id, so the rename is made (`renamesMade`), and what follows it below may
      return newId == id ? moved : renamedIn(moved, {id: newId}).lists;
    });
    if (newId != id) await renamed?.call({id: newId});
    return newId;
  }

  /// Puts the entry [id] of [kind], which is in the server space [space], in its collection [collection] (SP-L1; the web vault's
  /// `recollect`). The entry keeps its id: the scope state names the new collection and the entry is stamped changed, so the next run
  /// writes it there (sealed under that collection's key, with `If-Match`), which the server allows with edit on both collections. An
  /// entry whose password or key this account may not see stays hidden: it can only go to a collection that hides it as well.
  Future<void> _recollect(String kind, String id, String space, String collection) async {
    if (_plainDav(space)) throw const CoreFailure(CoreFailure.invalid, 'a WebDAV space has no collections');
    if (_host.syncSettings.spaces.any((s) => s.id == space)) {
      throw const CoreFailure('space_readOnly', 'a space that moved to Klavidor Server');
    }
    final hold = _holds[space];
    if (hold == null) throw const CoreFailure('space_notChecked', 'the space has not been checked yet');
    final chain = hold.chain;
    if (chain.collections[collection] == null) throw const CoreFailure(CoreFailure.invalid, 'no such collection');
    final me = chain.member(hold.account);
    if (!hold.compared || me == null || !me.isConfirmed) {
      throw const CoreFailure('space_notChecked', 'the space is not one this account is confirmed in');
    }
    final current = _collectionOf(hold, id);
    if (current == collection) return;
    // Edit where the entry is, and where it goes
    requireEdit(space, id);
    if (!(chain.accessOf(hold.account, collection)?.edit ?? false)) {
      throw const CoreFailure('space_readOnly', 'a collection where this account may not edit');
    }
    // A collection whose key waits for its replacement takes no write: the run would leave the entry where it is
    if (chain.spaceKeyMarked || chain.markedCollections.contains(collection)) {
      throw const CoreFailure('space_keysPending', 'the keys of that collection are being replaced');
    }
    if (kind == 'login' && hides(space, id) && !hidesPasswordsFrom(chain, hold.account, collection)) {
      throw const CoreFailure('space_hidden', 'a login whose password is hidden');
    }
    if (kind == 'passkey' && !mayExportPasskey(space, id) && mayExportSpacePasskeyKey(chain, hold.account, collection)) {
      throw const CoreFailure('space_passkeyKeyHidden', 'a passkey whose key this account may not take');
    }
    await _vault.saveChanged((held) {
      final entry = entriesOf(liveListsOf(held)).where((e) => e.id == id).firstOrNull;
      if (entry == null) throw const CoreFailure(CoreFailure.notFound, 'no such item');
      if ((entry.spaceId ?? '') != space) throw const CoreFailure(CoreFailure.stale, 'the item is not where it was');
      // The stamp is the change the run sees; nothing in the entry's content differs
      return listsWithEntry(held, entry.stamped(_millis) as VaultEntry<Object?>);
    });
    final stored = _host.scopeStates[space] ?? const ScopeState(known: []);
    _host.scopeStates[space] = ScopeState(
      known: stored.known,
      lastSyncAt: stored.lastSyncAt,
      extra: withSpaceCollections(stored.extra, {...spaceCollectionsOf(stored.extra), id: collection}),
    );
    await _host.saveScopeStates();
    _holds[space] = SpaceHold(
      chain: chain,
      account: hold.account,
      collections: {...hold.collections, id: collection},
      compared: hold.compared,
    );
  }

  /// [moved], the lists with the entry [id] moved from [from] to [to], with the other entries that linked to it by its old item id now
  /// linking by the new one: an entry whose id isn't a UUID is given another item id by its new owner (`relinkedAfterMove`), and an
  /// entry with a UUID id keeps its own, so nothing changes for it. An entry that links to it from a space this account may not edit
  /// is left as it is, since the move must not fail for it: that link then names an item id nothing holds, shown as not available.
  Lists _relinkedAfterMove(Lists before, Lists moved, String id, String? from, String? to) {
    final owner = _vault.accountOwner?.call();
    VaultEntry<Object?>? entryIn(Lists lists, String? space) =>
        entriesOf(lists).where((entry) => entry.id == id && (entry.spaceId ?? '') == (space ?? '')).firstOrNull;
    final was = entryIn(before, from);
    final now = entryIn(moved, to);
    if (was == null || now == null) return moved;
    final changed = relinkedAfterMove(
      moved,
      oldLinkId: linkIdOf(was, account: owner),
      newLinkId: linkIdOf(now, account: owner),
      now: _millis,
    );
    var next = moved;
    for (final other in changed) {
      try {
        requireEdit(other.spaceId, other.id);
      } on CoreFailure {
        continue;
      }
      next = listsWithEntry(next, other);
    }
    return next;
  }

  ({String? space})? _spaceOf<T extends VaultEntry<T>>(List<T> list, String id) {
    for (final entry in list) {
      if (entry.id == id) return (space: entry.spaceId);
    }
    return null;
  }

  T _missing<T>() => throw const CoreFailure(CoreFailure.notFound, 'no such item');

  Lists _with(
    Lists l, {
    List<OtpAccount>? accounts,
    List<BackupService>? backupServices,
    List<VaultKey>? keys,
    List<SecureNote>? notes,
    List<Passkey>? passkeys,
    List<Login>? logins,
    List<PaymentCard>? cards,
    List<Identity>? identities,
  }) => Lists(
    accounts: accounts ?? l.accounts,
    backupServices: backupServices ?? l.backupServices,
    keys: keys ?? l.keys,
    notes: notes ?? l.notes,
    passkeys: passkeys ?? l.passkeys,
    keyAccounts: l.keyAccounts,
    contacts: l.contacts,
    logins: logins ?? l.logins,
    cards: cards ?? l.cards,
    identities: identities ?? l.identities,
    files: l.files,
  );

  // ─── WebDAV spaces ──────────────────────────────────────────────────

  /// Joins the WebDAV space an invite (`bmc-space:…`) and its one-time code open, in the folder [dav] names. The file must be there
  /// and open with the invite's key.
  Future<Map<String, Object?>> joinDav(Map<String, Object?> input) async {
    _vault.requireSession();
    final text = input['invite'];
    final code = input['code'];
    final folder = input['folder'];
    if (text is! String || code is! String || folder is! String) {
      throw const CoreFailure(CoreFailure.invalid, 'an invite, its code and a folder');
    }
    final url = Uri.tryParse(folder.trim());
    if (url == null || url.scheme != 'https' || url.host.isEmpty) {
      throw CoreFailure('space_dav_${url != null && url.scheme == 'http' ? 'insecure' : 'folder'}');
    }
    final dav = DavAccount(
      url: folder.trim(),
      username: (input['username'] as String?) ?? '',
      password: (input['password'] as String?) ?? '',
    );
    final SpaceInvite invite;
    try {
      invite = await openInvite(text, code);
    } on InviteError catch (e) {
      throw CoreFailure('space_dav_invite_${e.problem.name}');
    }
    if (!isSpaceId(invite.id)) throw const CoreFailure('space_dav_invite_format');
    final settings = _host.syncSettings;
    if (settings.spaces.any((space) => space.id == invite.id)) throw const CoreFailure('space_dav_joined');
    final client = _host.clientFor();
    try {
      final file = await WebDav(client).readFile(dav, invite.file);
      if (file == null) throw const CoreFailure('space_dav_noFile');
      // The file proves the key: a wrong one throws here, and nothing is stored
      await decryptSyncFile(file.text, invite.key);
    } on CoreFailure {
      rethrow;
    } catch (error) {
      throw CoreFailure('space_dav_${problemOf(error).name}');
    } finally {
      client.close();
    }
    final space = Space(
      id: invite.id,
      name: invite.name,
      target: SyncTarget(dav: dav, file: invite.file, key: b64(invite.key)),
      joinedAt: _millis,
    );
    await _host.saveSyncSettings(settings.copyWith(spaces: [...settings.spaces, space]));
    return {'id': space.id, 'name': space.name};
  }

  /// Leaves a WebDAV space: its entries of every kind go from this browser, and its place and state with them.
  Future<void> leaveDav(String id) async {
    _vault.requireSession();
    final settings = _host.syncSettings;
    final space = settings.spaces.where((s) => s.id == id).firstOrNull;
    if (space == null) throw const CoreFailure(CoreFailure.notFound, 'no such space');
    // The same order as a server space's: what a run knew, then the items
    _host.scopeStates.remove(id);
    await _host.saveScopeStates();
    await _vault.store.flush();
    await _vault.applyReshaped((held) => applyScope(held, id, const Lists()));
    await _host.saveSyncSettings(
      settings.copyWith(
        spaces: [
          for (final s in settings.spaces)
            if (s.id != id) s,
        ],
      ),
    );
    _problems.remove(id);
  }

  // ─── Moving a WebDAV space to Klavidor Server ────────────────────────

  Space _davSpace(String id) {
    final space = _host.syncSettings.spaces.where((space) => space.id == id).firstOrNull;
    return space ?? (throw const CoreFailure(CoreFailure.notFound, 'no such space'));
  }

  /// Stores [next] in place of the settings' space with its id, from the latest settings.
  Future<void> _saveDavSpace(Space next) async {
    final settings = _host.syncSettings;
    await _host.saveSyncSettings(
      settings.copyWith(
        spaces: [
          for (final space in settings.spaces)
            if (space.id == next.id) next else space,
        ],
      ),
    );
  }

  KmSpaceMover _mover() => KmSpaceMover(
    run: _host.withAccount,
    // The mover is given the server UUID; the chains it verifies are the WebDAV space's here, so they are reported under its id
    syncOf: (space, connection, account) => _sync(space, connection, account, asSpace: _davIdOf(space)),
    listedState: (connection, space) async {
      for (final listed in await _listed(connection)) {
        if (listed.id == space) return listed.state;
      }
      return null;
    },
    clock: () => DateTime.fromMillisecondsSinceEpoch(_millis),
  );

  void _requireAccount() {
    _vault.requireSession();
    if (_host.kemlockTarget == null) throw const CoreFailure(CoreFailure.invalid, 'no Klavidor Server account');
  }

  /// Moves the WebDAV space [id] to Klavidor Server (design 7 of the app's server-spaces plan): the space is made there with "Everyone"
  /// and this account as its Owner, every entry goes in, and the server's copy is read back and compared before the space counts as
  /// moved. The space is marked `moving` first, so a browser that stops midway still syncs the file alone and the move is run again; it
  /// is marked `bridged` only once the copy read back the same, and from then on a sync keeps both the server space and the file.
  Future<void> moveDav(String id) async {
    _requireAccount();
    final space = _davSpace(id);
    final state = space.onServer?.state;
    if (space.movedToServer || state == SpaceCopy.offered) {
      throw const CoreFailure('space_move_exists', 'the space is on Klavidor Server already');
    }
    _moving.add(id);
    // The space's entries as the move last read them, and the ids it read in any round: what is added, changed or deleted here
    // since is not in what it sent
    var read = const Lists();
    final sent = <String>{};
    var edited = false;
    try {
      await _wrap(
        () => moveWebDavSpace(
          space: space,
          mover: _mover(),
          currentLists: () {
            final lists = _vault.lists;
            read = scopeLists(lists, id);
            sent.addAll(read.ids);
            return lists;
          },
          // An id the server refused: the entry has its new one here before the move sends it
          applyNewIds: (ids) async {
            final made = await renameVault(ids);
            sent.removeAll(made.keys);
          },
          save: _saveDavSpace,
          now: () => _millis,
          // What the server holds after the move's run, which the read-back checked: this browser takes it, keeping what was
          // done here meanwhile
          applyMerged: (merged) => _vault.applyReshaped((held) {
            final here = scopeLists(held, id);
            edited = !sameLists(here, read) || !here.ids.toSet().containsAll(sent);
            return takeMovedSpace(held, id, read, merged, now: _millis, known: sent);
          }),
        ),
      );
      if (edited) {
        // What the move sent counts as known, so the next run deletes on the server what was deleted here
        final state = _host.scopeStates[id] ?? const ScopeState(known: []);
        _host.scopeStates[id] = ScopeState(known: {...state.known, ...sent}.toList(), lastSyncAt: state.lastSyncAt, extra: state.extra);
        await _host.saveScopeStates();
      }
    } finally {
      _moving.remove(id);
    }
    // The space's files are on the server now, and are fetched from it when opened: this browser's copies of them go. Never fails the move
    try {
      final lists = _vault.lists;
      final onServer = [
        for (final note in lists.notes)
          if (note.spaceId == id) ...note.files,
        for (final item in lists.files)
          if (item.spaceId == id) item.file,
      ].where((file) => kmServerFileId(file) != null).toList();
      if (onServer.isNotEmpty) await dropFiles?.call(onServer);
    } catch (_) {
      // The copies stay: a sweep never takes a file an item names
    }
  }

  /// The Owner closes the WebDAV copy of a moved space: no moved device reads or writes the file afterwards.
  Future<void> closeDavCopy(String id) async {
    _requireAccount();
    final space = _davSpace(id);
    final note = space.onServer;
    if (note == null || note.state != SpaceCopy.bridged) {
      throw const CoreFailure(CoreFailure.invalid, 'the space has no WebDAV copy to close');
    }
    await _wrap(() => _mover().closeCopy(id));
    await _saveDavSpace(_davSpace(id).withOnServer(note.to(SpaceCopy.closed, _millis, reason: SpaceCopyClosed.owner)));
  }

  /// The person agrees to merge this WebDAV space into the server space found for it: the space is marked `joining`, which makes its
  /// entries a server space's, and the next sync merges the file in once and stops writing it.
  Future<void> mergeDav(String id) async {
    _vault.requireSession();
    final space = _davSpace(id);
    final note = space.onServer;
    if (note == null || note.state != SpaceCopy.offered) {
      throw const CoreFailure(CoreFailure.invalid, 'no space was found to merge into');
    }
    await _saveDavSpace(space.withOnServer(note.to(SpaceCopy.joining, _millis)));
  }

  /// Deletes the file of a closed WebDAV copy from its folder, which is offered and never done by itself.
  Future<void> deleteDavFile(String id) async {
    _vault.requireSession();
    final space = _davSpace(id);
    final note = space.onServer;
    if (note == null || note.state != SpaceCopy.closed) {
      throw const CoreFailure(CoreFailure.invalid, 'the WebDAV copy is not closed');
    }
    final client = _host.clientFor();
    try {
      await WebDav(client).deleteFile(space.target.dav, space.target.file);
    } on CoreFailure {
      rethrow;
    } catch (error) {
      throw CoreFailure('space_dav_${problemOf(error).name}');
    } finally {
      client.close();
    }
    await _saveDavSpace(_davSpace(id).withOnServer(note.withFileDeleted()));
  }

  // ─── The sync run ───────────────────────────────────────────────────

  /// Whether the last [runAll] went through in every scope and applied what it merged: the moment the deletions it dated are carried.
  bool lastRunClean = false;

  /// How many seconds the server wants this browser to wait, when it refused part of the last [runAll] for asking too often.
  int? lastRunWait;

  /// How long until a run that reads every server space, when a change came that no space explained.
  Duration? lastRunOwed;

  /// Says which server spaces a run reads.
  late var _spaceRuns = SpaceRuns(clock: _clock);

  /// Syncs every space once, after the vault's own scope: the account's confirmed spaces on Klavidor Server, then the WebDAV ones, each
  /// by where its Klavidor Server copy stands (`bridgeStepFor`, the app's scheduler): a WebDAV space that moved syncs both, each way,
  /// while its copy is open. A space that fails shows its problem on its row and leaves the others going. Answers true when the person
  /// changed something meanwhile, so the run is made again. [deletedAt] dates the deletions from the Trash in every scope
  /// (`mergeScope`'s `deletedAt`); [lastRunClean] then says whether every scope of the run went through and was applied.
  /// [restartFiles] names the WebDAV spaces whose missing file the person said to start again; a run of one takes its name out.
  Future<bool> runAll({
    RemovalChoice? choice,
    Map<String, int> deletedAt = const {},
    Set<String>? restartFiles,
    SpaceItemsSeen? seen,
    bool changed = false,
  }) async {
    lastRunClean = false;
    lastRunWait = null;
    lastRunOwed = null;
    final settings = _host.syncSettings;
    final target = settings.kemlock;
    final davSpaces = [
      for (final space in settings.spaces)
        if (isSpaceId(space.id)) space,
    ];
    if (target == null && davSpaces.isEmpty) {
      lastRunClean = true;
      return false;
    }
    final revision = _vault.revision;
    final session = _vault.session;
    var lists = _vault.lists;
    // What the run learns is kept on a copy, and written to the host only once the run is known to be current: an edit made meanwhile
    // would otherwise leave a `known` that lists items never applied, and the next run would delete them for everyone
    final states = {..._host.scopeStates};
    final started = {...states};
    final learned = <String>{};
    // The new ids of the entries whose own another owner holds on the server
    final taken = <String, String>{};
    final now = _millis;
    final problems = <String, String?>{};
    final restartable = <String>{};
    // The change-password requests each space's run read: kept only once the run is known to be current, like the scope states
    final fetchedRequests = <String, List<KmChangePasswordRequest>>{};
    // The note of each moved space that the run changed, applied to the settings last, and only to the note the run started from
    final noted = <String, SpaceOnServer>{};
    final startNotes = {for (final space in settings.spaces) space.id: space.onServer};

    void noteWait(Object error) {
      if (waitOf(error) case final wait? when wait > (lastRunWait ?? 0)) lastRunWait = wait;
    }

    /// Runs one scope; true when it went through with nothing of it failing on either side (a bridged run's failed side is a failure).
    Future<bool> scope(String key, Future<_ScopeRun?> Function(Lists, ScopeState) sync) async {
      try {
        final held = states[key] ?? const ScopeState(known: []);
        final result = await sync(
          scopeLists(lists, key),
          deletedAt.isEmpty ? held : ScopeState(known: held.known, lastSyncAt: held.lastSyncAt, extra: held.extra, deletedAt: deletedAt),
        );
        // Nothing of the space was run: its entries and its state stay as they were
        if (result == null) {
          problems[key] = null;
          return false;
        }
        // What the document holds under the id of an entry kept in another scope stays out of this one, and out of what it held
        final keptOut = heldElsewhere(lists, key, result.doc);
        lists = applyScope(lists, key, result.doc);
        final known = knownOfScope(key, lists, result.known, held: held, keptOut: keptOut);
        final renamedNow = await withIdsTaken(key, lists, result.state, result.takenIds);
        lists = renamedNow.lists;
        taken.addAll(renamedNow.ids);
        states[key] = ScopeState(known: known, lastSyncAt: now, extra: renamedNow.extra);
        learned.add(key);
        final failure = result.failure;
        if (failure != null) noteWait(failure);
        problems[key] = failure == null ? null : _problemName(failure);
        return failure == null;
      } catch (error) {
        noteWait(error);
        problems[key] = _problemName(error);
        return false;
      }
    }

    /// The server space [space] once, under [asSpace] on this device when that isn't the server's id.
    Future<_ScopeRun> server(String space, Lists local, ScopeState state, {bool joining = false, bool bridged = false, String? asSpace}) =>
        _host.withAccount((connection, account) async {
          // No removal choice: it is for the vault's own entries, and a "keep" that stopped the vault's run would make a space's run
          // ignore the deletions other members made
          final syncer = _sync(space, connection, account, joining: joining, bridged: bridged, asSpace: asSpace);
          final run = await syncer.sync(local, state, now: now);
          // The names the chain's commitments open, as the plain server runs keep them, under the id the device keeps the space under
          final id = asSpace ?? space;
          var name = _knownName(id);
          if (run.confirmed) {
            try {
              final names = await syncer.openNames(run.chain);
              name = names.space ?? name;
              _collectionNames[id] = names.collections;
              _groupNames[id] = names.groups;
            } catch (_) {
              // The names stay as they were
            }
          }
          if (name != null) _names[id] = name;
          return (
            doc: run.doc,
            known: run.known,
            state: {...run.state, 'name': ?name},
            skipped: run.skipped,
            takenIds: run.takenIds,
            failure: null,
          );
        });

    List<ListedSpace>? listed;
    if (target != null) {
      try {
        listed = await _host.withAccount((connection, account) => _listed(connection));
        _listProblem = null;
      } catch (error) {
        noteWait(error);
        _listProblem = problemOf(error).name;
      }
    }
    // The ids of the spaces the server lists with this account a confirmed member: a WebDAV space that moved, or that a server space
    // was found for, is told from it
    final confirmed = listed == null
        ? null
        : {
            for (final space in listed)
              if (space.state == 'confirmed') space.id,
          };
    // A WebDAV space under the same id keeps its own scope, and so does the server space it moved to, which the device knows by the
    // space's WebDAV id and the server by its legacy-id UUID
    final handled = <String>{};
    if (davSpaces.isNotEmpty) {
      final client = _host.clientFor();
      try {
        final dav = WebDav(client);
        for (final space in davSpaces) {
          final uuid = serverSpaceUuidOrNull(space.id);
          if (uuid != null) handled.add(uuid);
          // A move of this space runs on this browser: it is copying the entries, so a run leaves the space alone until it ends
          if (_moving.contains(space.id)) continue;
          final note = space.onServer;
          final serverUp = target != null && confirmed != null && uuid != null;
          final isListed = confirmed != null && uuid != null && confirmed.contains(uuid);
          // What each way of syncing the space says of its WebDAV copy, to keep in its note
          BridgeSignal? signal;
          SpaceCopyClosed? reason;
          var ran = false;
          void told(BridgeSignal? found, SpaceCopyClosed? why) {
            signal = found;
            reason = why;
            ran = true;
          }

          void keep(SpaceOnServer next) {
            if (next != note) noted[space.id] = next;
          }

          Future<_ScopeRun> file(Lists local, ScopeState state, {bool readOnly = false}) async {
            if (readOnly) {
              // A bridged space whose server can't be asked: the file is read and never written, since the copy may be closed
              final read = await readWebDavOnce(dav, space.target, local, state, now);
              return (doc: read.doc, known: read.known, state: read.state, skipped: 0, takenIds: const <String>[], failure: null);
            }
            final restart = restartFiles?.remove(space.id) ?? false;
            final PersonalRun run;
            try {
              run = await runWebDavScope(
                webDav: dav,
                target: space.target,
                local: local,
                state: state,
                now: now,
                files: _host.filesOn(dav), // the sealed files of the space's items travel in the folder too
                allowMissingFile: restart,
              );
            } on SyncFileError catch (error) {
              if (error.problem == SyncFileProblem.missing) restartable.add(space.id);
              rethrow;
            }
            return (doc: run.doc, known: run.known, state: run.state, skipped: 0, takenIds: const <String>[], failure: null);
          }

          // The server space and the file together; [writeFile] false merges the file in once and writes it no more
          Future<_ScopeRun> bridged(Lists local, ScopeState state, {required bool writeFile}) async {
            final run = await runBridged(
              webDav: dav,
              target: space.target,
              scope: space.id,
              local: local,
              state: state,
              now: now,
              writeFile: writeFile,
              files: _host.filesOn(dav),
              allowMissingFile: writeFile && (restartFiles?.remove(space.id) ?? false),
              server: (entries, kept) async {
                final run = await server(uuid!, rescopedTo(entries, uuid), kept, joining: !writeFile, bridged: true, asSpace: space.id);
                return (doc: run.doc, known: run.known, state: run.state, skipped: run.skipped, takenIds: run.takenIds);
              },
            );
            if (run.failure case SyncFileError(problem: SyncFileProblem.missing) when writeFile) restartable.add(space.id);
            told(run.signal, run.reason);
            return (doc: run.doc, known: run.known, state: run.state, skipped: run.skipped, takenIds: run.takenIds, failure: run.failure);
          }

          // A moved space that no longer syncs its file: the server space alone, under the WebDAV id here
          Future<_ScopeRun?> movedServer(Lists local, ScopeState state) async {
            final _ScopeRun run;
            try {
              run = await server(uuid!, rescopedTo(local, uuid), state, bridged: true, asSpace: space.id);
            } on ClosedRunError catch (e) {
              // A failure after the chain showed the copy closed: the copy is closed, and the failure is the run's problem
              told(BridgeSignal.closed, e.reason);
              throw e.cause;
            }
            final got = takeBridgeSignal(run.state);
            told(got.signal, got.reason);
            // No fingerprint was compared for the space: the empty answer is no state of it
            if (got.signal == BridgeSignal.uncompared) return null;
            if (got.signal == BridgeSignal.gone) {
              // This account isn't a confirmed member: the empty answer deletes nothing here, and the entries and the ids the scope
              // knew stay as they were
              return (
                doc: listsAsDoc(local),
                known: state.known,
                state: state.extra,
                skipped: 0,
                takenIds: const <String>[],
                failure: null,
              );
            }
            return (doc: run.doc, known: run.known, state: got.state, skipped: run.skipped, takenIds: run.takenIds, failure: null);
          }

          switch (bridgeStepFor(note, listed: isListed, serverUp: serverUp)) {
            case BridgeStep.offerAndSyncFile:
              // The server lists a space under the UUID this WebDAV id gives, which anyone who can list the folder can compute. Nothing
              // is merged on that: the person is asked first, naming the Owner, and only for a space whose chain this account compared a
              // fingerprint for already. Meanwhile the file syncs as any WebDAV space's does
              final owner = await _offerFor(uuid!, now);
              if (owner != null) noted[space.id] = SpaceOnServer(state: SpaceCopy.offered, uuid: uuid, at: now, owner: owner);
              await scope(space.id, file);
            case BridgeStep.joinFile:
              final merged = await scope(space.id, (local, state) => bridged(local, state, writeFile: false));
              if (ran) keep(noteAfterJoin(note!, now, merged: merged, signal: signal, reason: reason));
            case BridgeStep.bridge:
              await scope(space.id, (local, state) => bridged(local, state, writeFile: true));
              if (ran) keep(noteAfterRun(note!, now, signal, reason));
            case BridgeStep.closeAsLeft:
              // The account is no longer a confirmed member: the WebDAV copy is closed for it
              noted[space.id] = note!.to(SpaceCopy.closed, now, reason: SpaceCopyClosed.left);
            case BridgeStep.serverOnly:
              await scope(space.id, movedServer);
              if (ran && note!.state == SpaceCopy.joined) keep(noteAfterRun(note, now, signal, reason));
            case BridgeStep.skip:
              // The server can't say whether the account is still in the space, or it isn't: nothing is touched this time
              break;
            case BridgeStep.fileAlone:
              await scope(space.id, file);
            case BridgeStep.fileReadOnly:
              await scope(space.id, (local, state) => file(local, state, readOnly: true));
          }
        }
      } finally {
        client.close();
      }
    }
    // What to note of the server spaces this run read, once what it found is kept
    final spacesRan = <void Function()>[];
    // Whether a space that this run left out still waits for something
    var waiting = false;
    if (target != null && listed != null) {
      final standings = {for (final space in listed) space.id: '${space.state} ${space.keyVersion} ${space.head ?? ''}'};
      lastRunOwed = _spaceRuns.begin(seen: seen, listed: standings, headed: listed.every((space) => space.head != null), changed: changed);
      for (final space in listed) {
        // A space this vault synced before, which the server no longer lists as confirmed, is run too: its chain says whether the
        // account is still in it, and an account that is no longer takes its items off
        if (space.state != 'confirmed' && !states.containsKey(space.id)) continue;
        if (!handled.add(space.id)) continue;
        final standing = standings[space.id]!;
        if (states.containsKey(space.id) &&
            !_spaceRuns.reads(space.id, seen: seen, standing: standing, local: scopeLists(lists, space.id))) {
          // What held it back at its last run still does
          if (_problems[space.id] != null) waiting = true;
          continue;
        }
        var settled = false;
        // Not through [_wrap]: what the run throws is what the space's problem is named from
        final went = await scope(space.id, (local, state) async {
          final result = await _host.withAccount<_ScopeRun?>((connection, account) async {
            final syncer = _sync(space.id, connection, account);
            // A restore the person accepted waits for its fingerprint: nothing of the space runs, and nothing is editable, until then
            if (await syncer.awaitsRestoreComparison()) {
              _holds.remove(space.id);
              return null;
            }
            final run = await syncer.sync(local, state, now: now, choice: choice);
            // No fingerprint was compared for the space: the run answers with nothing, which is not what the space holds
            if (takeBridgeSignal(run.state).signal == BridgeSignal.uncompared) return null;
            // The change-password requests of the space, for the banners: read once the space is confirmed, and never a reason to fail
            if (run.confirmed) {
              final found = await _readPasswordRequests(space.id, connection);
              if (found != null) fetchedRequests[space.id] = found;
            }
            // The names the chain's commitments open are kept: the space's with its state, for the badges of its items, and its
            // collections' and groups' for the pages
            var name = _knownName(space.id);
            if (run.confirmed) {
              try {
                final names = await syncer.openNames(run.chain);
                name = names.space ?? name;
                _collectionNames[space.id] = names.collections;
                _groupNames[space.id] = names.groups;
              } catch (_) {
                // The names stay as they were
              }
            }
            if (name != null) _names[space.id] = name;
            final kept = takeBridgeSignal(run.state).state;
            settled = run.confirmed && run.skipped == 0 && run.takenIds.isEmpty && kmUnsentFilesOf(kept).isEmpty;
            return (
              doc: run.doc,
              known: run.known,
              state: {...kept, 'name': ?name},
              skipped: run.skipped,
              takenIds: run.takenIds,
              failure: null,
            );
          });
          return result;
        });
        final left = scopeLists(lists, space.id);
        final end = went && settled
            ? SpaceRunEnd.done
            : problems[space.id] == null || problems[space.id] == SyncProblem.spaceKeysPending.name
            ? SpaceRunEnd.waits
            : SpaceRunEnd.failed;
        spacesRan.add(() => _spaceRuns.ran(space.id, end: end, seen: seen, standing: standing, local: left));
      }
      spacesRan.add(_spaceRuns.ended);
    }
    // A server space the listing no longer names is not run: its chain is closed to this account, so its hold goes at once. On
    // the server's word alone only a few entries are taken off; more waits for the person, on the space's row
    if (session == null) return false;
    final drops = await _drops(session);
    // What the server never had is not taken off unasked, whatever a space's state says it knew
    final unsent = <String>{};
    if (target != null && listed != null && identical(session, _vault.session)) {
      final names = {for (final space in listed) space.id};
      if (states.keys.any((id) => isServerSpaceId(id) && !names.contains(id))) {
        for (final found in (await _unsent()).values) {
          unsent.addAll([for (final entry in found.keep) entry.id, ...found.held]);
        }
      }
    }
    final (:gone, :dropped) = target == null || listed == null
        ? (gone: const <String>[], dropped: const <String>[])
        : _goneFrom(states, listed, droppedLately: drops.fold(0, (sum, drop) => sum + drop.$2), unsent: unsent);
    for (final id in gone) {
      _holds.remove(id);
    }
    final takenOff = entriesOf(lists).where((entry) => dropped.contains(entry.spaceId)).length;
    for (final id in dropped) {
      lists = applyScope(lists, id, const Lists());
    }
    if (!identical(session, _vault.session)) return false;
    // The person changed something meanwhile: what the run read is out of date, and a new run merges that in
    if (_vault.revision != revision) return true;
    // What a run knew of a space that goes is forgotten first, as when leaving the server: kept, a worker stopped between the two
    // would send the removal to everyone, should the space be listed again
    final before = {for (final id in dropped) id: ?_host.scopeStates[id]};
    for (final MapEntry(:key, :value) in before.entries) {
      _host.scopeStates[key] = ScopeState(known: const [], lastSyncAt: value.lastSyncAt, extra: value.extra, deletedAt: value.deletedAt);
    }
    if (before.isNotEmpty) {
      await _host.saveScopeStates();
      await _vault.store.flush();
    }
    await _vault.expectRenames(taken);
    // The vault's write lock checks the revision again once this has its turn: a save ahead of it makes the run out of date too
    if (!sameLists(lists, _vault.lists) && !await _vault.applySynced(lists, ifRevision: revision)) {
      _host.scopeStates.addAll(before);
      await _host.saveScopeStates();
      return true;
    }
    // The entries are on disk before the states that say they were taken
    await _vault.store.flush();
    if (takenOff > 0) {
      await _vault.vault.saveEncryptedValue(keySpaceDrops, [
        for (final (at, count) in [...drops, (_millis, takenOff)]) [at, count],
      ], session);
    }
    for (final MapEntry(:key, :value) in fetchedRequests.entries) {
      takePasswordRequests(key, value, session: session);
    }
    _restartable
      ..removeAll(problems.keys)
      ..addAll(restartable);
    for (final MapEntry(:key, :value) in problems.entries) {
      if (value == null) {
        _problems.remove(key);
      } else {
        _problems[key] = value;
      }
    }
    // Kept for a worker started before the next run; a run that reached no space says nothing of them
    if (problems.isNotEmpty) {
      final older = [
        for (final MapEntry(:key, :value) in _problems.entries)
          if (value == SyncProblem.kemlockOlder.name) key,
      ];
      if (older.isEmpty) {
        _vault.vault.removeEncryptedValue(keySpacesOlder);
      } else {
        await _vault.vault.saveEncryptedValue(keySpacesOlder, older, session);
      }
    }
    for (final key in learned) {
      _host.scopeStates[key] = keepingMoves(states[key]!, started: started[key], held: _host.scopeStates[key]);
    }
    if (target != null && listed != null) {
      dropped.forEach(_dropSpace);
      _gone
        ..clear()
        ..addAll(gone.where((id) => !dropped.contains(id)));
    }
    await _host.saveScopeStates();
    for (final note in spacesRan) {
      note();
    }
    if (dropped.isNotEmpty) await _vault.store.flush();
    await _keepNotes(noted, startNotes);
    lastRunClean = !waiting && problems.values.every((problem) => problem == null);
    // A request whose login's password changed since is taken back (a `DELETE` an edit missed), now that the logins are the run's
    await clearRequestsByDate();
    if (taken.isNotEmpty) await renamed?.call(taken);
    // The spaces this run checked may be written to now
    final mended = await _mendLinks();
    // The entries under new ids, and those whose links were mended, are still to be sent
    return taken.isNotEmpty || mended;
  }

  /// The Owner of the server space [uuid], as the person is shown it, when it may be offered to merge a WebDAV space into; null when it
  /// can't be or can't be read now (the next run asks again).
  Future<String?> _offerFor(String uuid, int at) async {
    try {
      return await _host.withAccount((connection, account) async {
        final found = await _sync(uuid, connection, account, joining: true).joinOffer(now: at);
        if (found == null) return null;
        // The names are the server's and only label a row; an ordinary member can't read them
        var names = const <String, String>{};
        try {
          names = (await SpaceMembersClient(connection: connection, server: connection.server, space: uuid).read(found.chain)).names;
        } catch (_) {
          names = const {};
        }
        return [for (final id in found.owners) names[id] ?? _shortId(id)].join(', ');
      });
    } catch (_) {
      return null;
    }
  }

  /// Keeps what the moved spaces learned of their WebDAV copy (offered, joined or closed) last, so a device that stops before this
  /// learns it again at its next run. A change is applied only to the note the run started from: one that changed meanwhile (a move that
  /// began, the person's word, the Owner's close) is newer than what this run saw and is never written over.
  Future<void> _keepNotes(Map<String, SpaceOnServer> noted, Map<String, SpaceOnServer?> startNotes) async {
    if (noted.isEmpty) return;
    final current = _host.syncSettings;
    final applied = {
      for (final space in current.spaces)
        if (noted[space.id] case final next? when space.onServer == startNotes[space.id] && !_moving.contains(space.id)) space.id: next,
    };
    if (applied.isEmpty) return;
    await _host.saveSyncSettings(
      current.copyWith(
        spaces: [
          for (final space in current.spaces)
            if (applied[space.id] case final next?) space.withOnServer(next) else space,
        ],
      ),
    );
  }
}

/// What one scope's run gives back: the merged document, what the scope held, its state, how many items were left alone, and the
/// failure of one side of a bridged run that the other side went on without.
typedef _ScopeRun = ({SyncDoc doc, List<String> known, Map<String, Object?> state, int skipped, List<String> takenIds, Object? failure});

/// What a run may keep as [scope]'s own (null: the vault's) of [learned], the ids it says the scope holds: none of [keptOut]
/// (`heldElsewhere`), and none this browser holds only outside the scope, however old the copy that came under it: the scope
/// never held it here, and the next run would read its absence as a deletion for everyone. One [held] knew already is an entry
/// moved out on purpose, whose deletion is still to be sent. [lists] is the vault with the run's answer in it.
List<String> knownOfScope(String? scope, Lists lists, List<String> learned, {required ScopeState held, required Set<String> keptOut}) {
  final outside = {...lists.ids}.difference({...scopeLists(lists, scope).ids});
  return [
    for (final id in learned)
      if (!keptOut.contains(id) && (!outside.contains(id) || held.known.contains(id))) id,
  ];
}

/// [held] once the move of the WebDAV space [id] is done: [merged], what the server holds, in place of the space's entries.
/// [start] is what the move read of them, and [known] the ids it sent, when they are more than [start]'s: one an earlier round
/// sent may be gone since. An entry added, changed or deleted here since then isn't in [merged], so it is merged back in, and the
/// run after the move takes it to the server.
Lists takeMovedSpace(Lists held, String id, Lists start, Lists merged, {required int now, Iterable<String>? known}) {
  final here = scopeLists(held, id);
  final learned = [...known ?? start.ids];
  if (sameLists(here, start) && here.ids.toSet().containsAll(learned)) return applyScope(held, id, merged);
  final server = SyncDoc(
    accounts: merged.accounts,
    backupServices: merged.backupServices,
    keys: merged.keys,
    notes: merged.notes,
    passkeys: merged.passkeys,
    logins: merged.logins,
    cards: merged.cards,
    identities: merged.identities,
    files: merged.files,
  );
  return applyScope(held, id, mergeScope(here, learned, server, now: now).doc);
}

/// What [account] compares after a restore, where first contact gave [first]. A comparison is made even where first contact
/// would skip it: with an Owner, or else another confirmed member, or, alone in the space, of the account's own fingerprint as
/// the space records it. [chain] is the verified chain [state] comes from. As the phone does.
FirstContact restoredContact(FirstContact first, SpaceState state, List<SignedChainEntry> chain, String account) {
  if (first.kind != ContactKind.creator && first.kind != ContactKind.vouched) return first;
  final others = [
    for (final member in state.confirmedMembers)
      if (member.id != account) member,
  ];
  if (others.isEmpty) return compareWith(state: state, chain: chain, person: account, admittedAt: 0);
  final owners = [
    for (final member in others)
      if (member.role == SpaceRole.owner) member,
  ];
  return FirstContact(
    kind: ContactKind.pickOwner,
    admittedAt: 0,
    candidates: [for (final member in owners.isEmpty ? others : owners) member.id],
  );
}

/// [learned], the scope state a run worked out from [started], with the entries moved to another collection while it ran ([held]
/// is the state as it is by now): a move names the collection there before any run sees it, and is not to be written over.
ScopeState keepingMoves(ScopeState learned, {ScopeState? started, ScopeState? held}) {
  final before = spaceCollectionsOf(started?.extra ?? const {});
  final moved = {
    for (final MapEntry(:key, :value) in spaceCollectionsOf(held?.extra ?? const {}).entries)
      if (before[key] != value) key: value,
  };
  if (moved.isEmpty) return learned;
  return ScopeState(
    known: learned.known,
    lastSyncAt: learned.lastSyncAt,
    extra: withSpaceCollections(learned.extra, {...spaceCollectionsOf(learned.extra), ...moved}),
  );
}

/// Members of an entry that only the app reads, which are not content to look at.
const _heldSkipped = {
  'id',
  'spaceId',
  'addedAt',
  'updatedAt',
  'trashedAt',
  'accountId',
  'linkedLoginId',
  'links',
  'credentialId',
  'userHandle',
};

/// Private keys, which never leave the core, and the members whose values are shown only on request.
const _heldWithheld = {'private', 'privateKey', 'key', 'seed'};
const _heldSecret = {'password', 'secret', 'code', 'codes', 'pin', 'number', 'passphrase', 'totp'};

/// The members a page has words for; any other is shown under its own name.
const _heldFields = {
  'name': 'name',
  'title': 'name',
  'username': 'username',
  'password': 'password',
  'websites': 'website',
  'uri': 'website',
  'note': 'note',
  'text': 'note',
  'number': 'number',
  'cardholder': 'cardholder',
  'code': 'code',
  'pin': 'pin',
  'secret': 'secret',
};

/// The content of [entry] as rows for a person to look at before they keep it: every value it holds, under the field it is.
/// A secret one is marked, and with [hidden] (the account's grant hides passwords) not given out; a private key never is.
List<Map<String, Object?>> heldRows(Map<String, Object?> entry, {required bool hidden}) {
  final rows = <Map<String, Object?>>[];
  void add(String field, String? label, String value, {bool secret = false, bool withheld = false}) {
    final kept = withheld || (secret && hidden);
    rows.add({
      'field': field,
      'label': ?label,
      'value': kept ? '' : value,
      if (secret || withheld) 'secret': true,
      if (kept) 'withheld': true,
    });
  }

  void walk(List<String> path, Object? value) {
    if (value is Map<String, Object?>) {
      for (final MapEntry(:key, value: inner) in value.entries) {
        if (!_heldSkipped.contains(key)) walk([...path, key], inner);
      }
    } else if (value is List<Object?>) {
      for (final inner in value) {
        walk(path, inner);
      }
    } else if (value != null && value != '') {
      final known = _heldFields[path.last];
      add(
        known ?? 'other',
        known == null ? path.join(' ') : null,
        '$value',
        secret: path.any(_heldSecret.contains),
        withheld: path.any(_heldWithheld.contains),
      );
    }
  }

  for (final MapEntry(:key, :value) in entry.entries) {
    if (_heldSkipped.contains(key)) continue;
    switch (key) {
      case 'fields':
        for (final field in readFields(value)) {
          add('field', field.name, field.value, secret: field.kind == CustomFieldKind.hidden);
        }
      // A file is shown by its name: the record also holds the key that opens it
      case 'attachments' when value is List<Object?>:
        for (final file in value.whereType<Map<String, Object?>>()) {
          add('file', null, '${file['name'] ?? ''}');
        }
      case 'file' when value is Map<String, Object?>:
        add('file', null, '${value['name'] ?? ''}');
      // Earlier versions are counted, not listed
      case 'history' || 'previousPasswords' when value is List<Object?>:
        add('other', key, '${value.length}');
      default:
        walk([key], value);
    }
  }
  return rows;
}

/// Where this browser keeps the spaces whose last run stopped on a restored server.
const keySpacesOlder = 'kemlock_spaces_older';

/// Where this browser keeps what it took off on the server's word lately.
const keySpaceDrops = 'kemlock_space_drops';

/// The most entries of spaces the server no longer names that are taken off on its word alone in a day, as the removal guard
/// counts.
const _goneUnasked = 3;

/// The server spaces of [states] that the server no longer names ([gone]), and those of them to take off this browser without
/// asking ([dropped]). All of them go when they hold only a few entries between them and those [droppedLately], each one the
/// server had as it is here; else only the empty ones, and the rest wait for the person. [webdav] is the ids WebDAV spaces go
/// by, which are never a server's to drop.
({List<String> gone, List<String> dropped}) goneSpaces(
  Map<String, ScopeState> states, {
  required Set<String> listed,
  required Set<String> webdav,
  required Lists held,
  int droppedLately = 0,
  Set<String> unsent = const {},
}) {
  final gone = [
    for (final id in states.keys)
      if (isServerSpaceId(id) && !listed.contains(id) && !webdav.contains(id)) id,
  ];
  if (gone.isEmpty) return (gone: gone, dropped: const []);
  final items = [
    for (final entry in entriesOf(held))
      if (gone.contains(entry.spaceId)) entry,
  ];
  // One that was never sent, or changed since the last run, is the only copy there is: it isn't taken off unasked
  bool asSent(VaultEntry<Object?> entry) {
    if (unsent.contains(entry.id)) return false;
    final state = states[entry.spaceId]!;
    final last = state.lastSyncAt;
    return state.known.contains(entry.id) && (last == null || entry.changedAt <= last);
  }

  final unasked = droppedLately + items.length <= _goneUnasked && items.every(asSent);
  final full = {for (final entry in items) entry.spaceId};
  return (
    gone: gone,
    dropped: [
      for (final id in gone)
        if (unasked || !full.contains(id)) id,
    ],
  );
}
