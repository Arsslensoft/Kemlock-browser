// The core as the TypeScript side calls it: one method name and a list of JSON arguments in, a JSON value out (js/bridge.dart
// carries them over the wire). Each method is a `CoreApi` method of src/shared/api.ts, with its arguments in order.
import 'dart:async';
import 'dart:typed_data';

import 'package:kemlock_core/core/storage/key_value_store.dart' show StorageWriteError;
import 'package:kemlock_core/crypto/account/encoding.dart' show MalformedException, Owner;
import 'package:kemlock_core/crypto/bytes.dart';
import 'package:kemlock_core/models/json.dart' show asInt;

import 'account/account_service.dart';
import 'browser.dart';
import 'custom_fields.dart';
import 'failure.dart';
import 'generate.dart';
import 'item_extras.dart';
import 'item_files.dart';
import 'keys_service.dart';
import 'matching.dart';
import 'passkey_service.dart';
import 'platform.dart';
import 'reports_service.dart';
import 'sends.dart';
import 'spaces_service.dart';
import 'sync_service.dart';
import 'tools_service.dart';
import 'transfer_service.dart';
import 'ui_service.dart';
import 'username_tools.dart';
import 'vault_service.dart';

/// Opens the vault's storage and answers calls.
class CoreService {
  CoreService._(this.vault)
    : sync = SyncService(vault),
      keys = KeysService(vault),
      passkeys = PasskeyService(vault),
      transfer = TransferService(vault),
      usernames = UsernameTools(vault) {
    // Spaces: a change to an entry of one is checked against the verified chain, and an item's view says where it is
    vault.editGuard = sync.spaces.requireEdit;
    vault.spaceNote = (space, id, {login = false}) => sync.spaces.note(space, id, login: login);
    vault.passwordHides = sync.spaces.hides;
    vault.passkeyUse = sync.spaces.mayUsePasskey;
    vault.passkeyKeyOut = sync.spaces.mayExportPasskey;
    // An edit that changes a shared login's password takes back the request to change it
    vault.loginEdited = sync.spaces.afterLoginEdit;
    // A link names an entry whose id isn't a UUID by the Klavidor Server account's own
    vault.accountOwner = () {
      final target = sync.kemlockTarget;
      if (target == null) return null;
      try {
        return Owner.user(target.accountId);
      } on MalformedException {
        return null;
      }
    };
    ui = UiService(vault, passkeys, _opened);
    sends = SendsApi(vault, sync);
    tools = ToolsService(vault, sync);
    reports = ReportsService(vault, sync.spaces);
    itemFiles = ItemFiles(vault, sync);
    // An export that includes files reads them where the vault keeps them, and an import sweeps what it did not keep
    transfer
      ..sealedFile = itemFiles.sealedForExport
      ..sweepFiles = itemFiles.sweep
      ..keepFiles = itemFiles.keepFiles
      ..releaseFiles = itemFiles.releaseFiles;
    tools.duplicates.holdFiles = itemFiles.holdHere;
    sync.spaces
      ..bringFiles = itemFiles.bringHere
      ..holdFiles = itemFiles.holdWhatCanBe
      ..renamed = (ids) async {
        final composed = composedRenames(_renamedIds, ids);
        _renamedIds
          ..clear()
          ..addAll(composed);
        await vault.renameKept(ids);
        await vault.followLinks(ids);
        await sync.spaces.keepNamed(ids);
        await itemFiles.renameItems(ids);
        await tools.duplicates.followIds(ids);
      }
      ..dropFiles = itemFiles.dropHere;
    customFields = CustomFieldDefs(sync);
    // A file that never went up is taken out once a run has merged, and the admin's fields are read again after one
    sync.afterMerge = () async {
      await itemFiles.settle();
      await itemFiles.sweep();
    };
    // What was trashed 30 days ago goes after a merge, on the merged lists, whichever device trashed it (TH-C1)
    sync.afterMergePurge = vault.purgeIfDue;
    sync.afterRun = customFields.invalidate;
  }

  static Future<CoreService> start(CorePlatform platform, CoreData data) async => CoreService._(await VaultService.start(platform, data));

  final VaultService vault;
  final SyncService sync;
  final PasskeyService passkeys;

  /// The username generator and its settings (username_tools.dart).
  final UsernameTools usernames;

  /// A new password, the PIN's wrap and a passkey's details (ui_service.dart).
  late final UiService ui;

  /// The new ids entries took and the worker hasn't asked for yet (`takeRenamedIds`), old to new.
  final _renamedIds = <String, String>{};

  /// Sends (sends.dart), which need the sync's Klavidor Server.
  late final SendsApi sends;

  /// Files of File items and notes (item_files.dart), which need the sync's Klavidor Server.
  late final ItemFiles itemFiles;

  /// The custom fields an admin offers (custom_fields.dart).
  late final CustomFieldDefs customFields;

  /// The vault's keys, contacts and the PGP tools (docs/plans/add-keys.md).
  final KeysService keys;

  /// Tags, order, backup codes, duplicates and breach alerts (docs/plans/add-vault-tools.md).
  late final ToolsService tools;

  /// The security reports and the strength estimator (reports_service.dart).
  late final ReportsService reports;

  /// Import and export (transfer_service.dart).
  final TransferService transfer;

  /// The account's own calls (account/account_service.dart).
  late final AccountService account = AccountService(sync, vault);

  /// The methods the TypeScript `CoreApi` has, by name.
  static const methods = {
    'state',
    'createVault',
    'unlock',
    'lock',
    'removeVault',
    'exportSession',
    'restoreSession',
    'setSessionKey',
    'codes',
    'liveCodes',
    'nextHotp',
    'logins',
    'revealLogin',
    'saveLogin',
    'deleteLogin',
    'backupCodes',
    'useBackupCode',
    'addCode',
    'previewCode',
    'readQr',
    'linkCode',
    'match',
    'generate',
    'syncStatus',
    'signInKemlock',
    'forgetServerIdentity',
    'signInKemlockSso',
    'signInKemlockPasskey',
    'signInWebdav',
    'answerStep',
    'cancelSignIn',
    'syncNow',
    'takeRenamedIds',
    'confirmRemovals',
    'acceptRestored',
    'heldItems',
    'keepHeld',
    'deleteHeld',
    'keepRemovals',
    'restartSyncFile',
    'signOut',
    'settings',
    'saveSettings',
    'recentPasswords',
    'addRecentPassword',
    'rememberPick',
    'picks',
    'pickedHosts',
    'forgetPick',
    'siteExclusions',
    'setSiteExclusion',
    'checkServer',
    'passkeyUnlockInfo',
    'passkeyUnlockPrepare',
    'addPasskeyUnlock',
    'renamePasskeyUnlock',
    'removePasskeyUnlock',
    'unlockWithPasskey',
    // Added by spaces
    'spaces',
    'space',
    'spaceContact',
    'spaceTrust',
    'spaceRestorePreview',
    'spaceRestoreAccept',
    'spaceKeepReturned',
    'spaceAnswer',
    'spaceMake',
    'spaceLeave',
    'spaceInvite',
    'spaceResend',
    'spaceConfirm',
    'spaceRole',
    'spaceRemove',
    'spaceGrant',
    'spaceHeld',
    'spaceHeldContent',
    'spaceKeepHeld',
    'spaceDeleteHeld',
    'ownFingerprint',
    'moveItem',
    'hiddenLoginIds',
    'joinDavSpace',
    'leaveDavSpace',
    'syncSpaces',
    'spaceReplaceKeys',
    'moveDavSpace',
    'closeDavCopy',
    'mergeDavSpace',
    'deleteDavFile',
    // End of added by spaces
    // Added by sends
    ...sendsMethods,
    ...keysMethods,
    ...usernameMethods,
    ...ToolsService.methods,
    // The security reports (reports_service.dart)
    ...ReportsService.methods,
    // Passkeys (docs/plans/add-passkeys.md)
    'passkeys',
    'deletePasskey',
    'checkPasskeyRp',
    'findPasskeys',
    'createPasskey',
    'signPasskey',
    ...TransferService.methods,
    'account',
    'liveUpgrade',
    // The shell's: a new password, a PIN and a passkey's details (ui_service.dart)
    ...uiMethods,
    // Custom fields, links, MFA code and backup codes members (item_extras.dart, vault_links.dart)
    'customFieldDefs',
    'revealField',
    'revealFields',
    'linkedItems',
    'linkCandidates',
    'setLinks',
    'saveCode',
    'deleteCode',
    'saveBackupCodes',
    // The history of an item (vault_history.dart)
    'itemHistory',
    'revealHistoryValue',
    'restoreHistory',
    // Files of items (item_files.dart)
    ...itemFilesMethods,
    // Notes, cards and identities
    'notes',
    'revealNote',
    'saveNote',
    'deleteNote',
    'cards',
    'revealCard',
    'saveCard',
    'deleteCard',
    'identities',
    'revealIdentity',
    'saveIdentity',
    'deleteIdentity',
    // The Trash (vault_trash.dart)
    'trash',
    'restoreFromTrash',
    'deleteFromTrash',
    'emptyTrash',
  };

  String _string(List<Object?> args, int at) {
    final value = at < args.length ? args[at] : null;
    if (value is! String) throw CoreFailure(CoreFailure.invalid, 'argument ${at + 1} is not text');
    return value;
  }

  String? _optionalString(List<Object?> args, int at) {
    final value = at < args.length ? args[at] : null;
    if (value == null) return null;
    if (value is! String) throw CoreFailure(CoreFailure.invalid, 'argument ${at + 1} is not text');
    return value;
  }

  /// The list of text [args] holds at [at].
  List<String> _strings(List<Object?> args, int at) {
    final value = at < args.length ? args[at] : null;
    if (value is! List<Object?> || value.any((item) => item is! String)) {
      throw CoreFailure(CoreFailure.invalid, 'argument ${at + 1} is not a list of text');
    }
    return value.cast<String>();
  }

  int _index(List<Object?> args, int at) {
    final value = at < args.length ? asInt(args[at]) : null;
    if (value == null) throw CoreFailure(CoreFailure.invalid, 'argument ${at + 1} is not a whole number');
    return value;
  }

  Map<String, Object?> _object(List<Object?> args, int at) {
    final value = at < args.length ? args[at] : null;
    if (value is! Map<String, Object?>) throw CoreFailure(CoreFailure.invalid, 'argument ${at + 1} is not an object');
    return value;
  }

  /// The base64url bytes of [object]'s member [name].
  Uint8List _bytes(Map<String, Object?> object, String name) {
    final value = object[name];
    if (value is! String || value.isEmpty) throw CoreFailure(CoreFailure.invalid, '$name is not text');
    try {
      return unb64url(value);
    } on FormatException {
      throw CoreFailure(CoreFailure.invalid, '$name is not base64url');
    }
  }

  /// Passkey unlock isn't offered in Firefox: its extension pages can only name a web domain as the relying party, so a credential
  /// there would answer to any page of that domain (docs/plans/add-passkey-unlock.md). The pages hide it; this keeps a page that
  /// doesn't from making one.
  void _passkeysAllowed() {
    if (vault.platform.browser == Browser.firefox) {
      throw const CoreFailure(CoreFailure.unavailable, 'no passkey unlock in Firefox');
    }
  }

  /// Opens the sync settings of the vault that just opened. A sync that can't be read leaves the vault open, with sync not loaded.
  Future<void> _opened() async {
    var loaded = true;
    try {
      await sync.load();
    } catch (_) {
      sync.unload();
      loaded = false;
    }
    // A worker stopped between storing an entry under its new id and following it: finished before a run takes its files for lost
    if (loaded) {
      try {
        await sync.spaces.finishRenames();
      } catch (_) {
        // What is left stays written down for the next unlock: the vault opens
      }
    }
    // What was trashed 30 days ago goes when the vault opens, in silence, but only where nothing syncs: a vault that syncs is purged
    // after a sync merged, since another device may have restored an item that is due here (TH-C1)
    if (loaded && !sync.syncsAnywhere) await vault.purgeIfDue();
    // The settings kept here before the synced item existed move to it, once the account (and so the item's id) is known
    await vault.migrateReportSettings();
  }

  /// Everything that holds a file's bytes or a definition lets go: the vault locks, or is removed.
  void _forgetFiles() {
    itemFiles.unload();
    customFields.unload();
  }

  /// The links [args] holds as `ItemRef`s, at [at].
  List<ItemRef> _refs(List<Object?> args, int at) => parseRefs(at < args.length ? args[at] : null);

  /// The item [args] names at [at], as an `ItemRef`.
  ItemRef _ref(List<Object?> args, int at) => parseRef(at < args.length ? args[at] : null);

  static const _noSpacesMethod = Object();

  /// The spaces' methods (docs/plans/add-spaces.md), or [_noSpacesMethod] for any other.
  Future<Object?> _spacesCall(String method, List<Object?> args) async {
    final spaces = sync.spaces;
    switch (method) {
      case 'spaces':
        vault.requireSession();
        return spaces.list(refresh: args.isEmpty || args[0] != false);
      case 'space':
        return spaces.space(_string(args, 0));
      case 'spaceContact':
        return spaces.contact(_string(args, 0), person: _optionalString(args, 1));
      case 'spaceTrust':
        await spaces.trust(_string(args, 0), person: _optionalString(args, 1), digits: _optionalString(args, 2));
        return null;
      case 'spaceRestorePreview':
        return spaces.restorePreview(_string(args, 0));
      case 'spaceRestoreAccept':
        await spaces.acceptRestore(_string(args, 0), _string(args, 1));
        return null;
      case 'spaceKeepReturned':
        await spaces.keepReturned(_string(args, 0), _string(args, 1));
        return null;
      case 'spaceAnswer':
        await spaces.answer(_string(args, 0), accept: args.length > 1 && args[1] == true);
        return null;
      case 'spaceMake':
        return {'id': await spaces.make(_string(args, 0))};
      case 'spaceLeave':
        await spaces.leave(_string(args, 0));
        return null;
      case 'spaceInvite':
        await spaces.invite(_string(args, 0), _string(args, 1), _string(args, 2));
        return null;
      case 'spaceResend':
        await spaces.resend(_string(args, 0), _string(args, 1));
        return null;
      case 'spaceConfirm':
        await spaces.confirm(_string(args, 0), _string(args, 1), _string(args, 2));
        return null;
      case 'spaceRole':
        await spaces.setRole(_string(args, 0), _string(args, 1), _string(args, 2));
        return null;
      case 'spaceRemove':
        await spaces.remove(_string(args, 0), _string(args, 1));
        return null;
      case 'spaceGrant':
        await spaces.grant(_string(args, 0), _string(args, 1), _string(args, 2), _optionalString(args, 3));
        return null;
      case 'spaceHeld':
        return spaces.held(_string(args, 0));
      case 'spaceHeldContent':
        return spaces.heldContent(_string(args, 0), _string(args, 1));
      case 'spaceKeepHeld':
        await spaces.keepHeld(_string(args, 0), _string(args, 1), seen: _optionalString(args, 2));
        return null;
      case 'spaceDeleteHeld':
        await spaces.deleteHeld(_string(args, 0), _string(args, 1));
        return null;
      case 'ownFingerprint':
        vault.requireSession();
        return spaces.ownFingerprint();
      case 'moveItem':
        return spaces.moveItem(_string(args, 0), _string(args, 1), _optionalString(args, 2), collection: _optionalString(args, 3));
      case 'hiddenLoginIds':
        vault.requireSession();
        return spaces.hiddenLoginIds();
      case 'joinDavSpace':
        return spaces.joinDav(_object(args, 0));
      case 'leaveDavSpace':
        await spaces.leaveDav(_string(args, 0));
        return null;
      case 'syncSpaces':
        await sync.syncSpacesNow();
        return spaces.list();
      case 'spaceReplaceKeys':
        final hold = args.length > 1 && args[1] != null ? _strings(args, 1).toSet() : const <String>{};
        return spaces.replaceKeys(_string(args, 0), hold: hold);
      case 'moveDavSpace':
        await spaces.moveDav(_string(args, 0));
        return null;
      case 'closeDavCopy':
        await spaces.closeDavCopy(_string(args, 0));
        return null;
      case 'mergeDavSpace':
        await spaces.mergeDav(_string(args, 0));
        return null;
      case 'deleteDavFile':
        await spaces.deleteDavFile(_string(args, 0));
        return null;
    }
    return _noSpacesMethod;
  }

  /// The calls that save what the person made or changed: they fail when the browser did not store it.
  static const _saves = {
    'addAttachments',
    'addBackupCodes',
    'addBackupService',
    'addCode',
    'addContacts',
    'changePassword',
    'createPasskey',
    'createVault',
    'deleteBackupService',
    'deleteCard',
    'deleteCode',
    'deleteContact',
    'deleteFile',
    'deleteFromTrash',
    'deleteIdentity',
    'deleteKey',
    'deleteLogin',
    'deleteNote',
    'deletePasskey',
    'deleteTag',
    'duplicateMerge',
    'duplicateRestore',
    'duplicateUndo',
    'editBackupService',
    'emptyTrash',
    'generateKey',
    'importKey',
    'linkCode',
    'makePin',
    'moveItem',
    'nextHotp',
    'removeAttachment',
    'removeBackupCode',
    'renameTag',
    'reorderCodes',
    'reorderLogins',
    'restoreFromTrash',
    'restoreHistory',
    'saveBackupCodes',
    'saveCard',
    'saveCode',
    'saveContact',
    'saveFile',
    'saveIdentity',
    'saveKey',
    'saveLogin',
    'saveNote',
    'saveSettings',
    'setBackupCodeUsed',
    'setLinks',
    'setNoBackupCodes',
    'setPinned',
    'setTags',
    'transferApply',
    'updatePasskey',
    'useBackupCode',
  };

  /// Answers [method] with [args], the JSON values `CoreApi`'s method takes in order; the result is JSON.
  Future<Object?> call(String method, [List<Object?> args = const []]) async {
    try {
      final result = await _dispatch(method, args);
      // A save is answered once the browser has it, never on the word of memory alone
      if (_saves.contains(method)) await vault.store.flush();
      return result;
    } on StorageWriteError {
      // The change is in the vault, held until the browser takes it: the pages close what made it, so it isn't made twice
      throw const CoreFailure(CoreFailure.notStored, 'the browser did not store the change');
    }
  }

  /// The lock under way. The person has locked from the moment they asked, though the keys stay a moment for a session
  /// renewal to be stored.
  Completer<void>? _locking;

  static const _whileLocking = {'state', 'lock', 'removeVault'};
  static const _afterLocking = {'createVault', 'unlock', 'unlockWithPasskey', 'unlockWithPin', 'restoreSession'};

  Future<Object?> _dispatch(String method, List<Object?> args) async {
    if (_locking case final locking? when !_whileLocking.contains(method)) {
      if (!_afterLocking.contains(method)) throw const CoreFailure(CoreFailure.locked, 'the vault is locked');
      await locking.future;
    }
    if (keys.handles(method)) return keys.call(method, args);
    if (usernameMethods.contains(method)) return usernames.call(method, args);
    if (ui.handles(method)) return ui.call(method, args);
    if (ToolsService.methods.contains(method)) return tools.call(method, args);
    if (ReportsService.methods.contains(method)) return reports.call(method, args);
    if (TransferService.methods.contains(method)) return transfer.call(method, args);
    if (itemFilesMethods.contains(method)) return itemFiles.call(method, args);
    switch (method) {
      case 'state':
        if (vault.storage.failed) await vault.storage.retry();
        final state = vault.state();
        final status = vault.session == null || _locking != null ? null : sync.status();
        // Files are kept with Klavidor Server, in the WebDAV folder, or in this browser alone
        return {
          ...state,
          if (_locking != null) 'unlocked': false,
          'fileSync': vault.session == null || _locking != null ? 'readOnly' : sync.fileSync,
          'sync': ?status,
          'syncNotice': ?(status == null ? sync.notice : null),
          if (vault.storage.failed) 'storageFailed': true,
        };
      case 'createVault':
        await vault.createVault(_string(args, 0));
        await _opened();
        return null;
      case 'unlock':
        final result = await vault.unlock(_string(args, 0));
        if (result.ok) await _opened();
        return {'ok': result.ok, 'wrongPasswords': result.wrongPasswords};
      case 'lock':
        final locking = _locking ??= Completer<void>();
        try {
          await sync.settle();
          _forgetFiles();
          sends.unload();
          transfer.forget();
          sync.unload();
          keys.forget();
          account.unload();
          await vault.lock();
        } finally {
          if (identical(_locking, locking)) {
            _locking = null;
            locking.complete();
          }
        }
        return null;
      case 'removeVault':
        _forgetFiles();
        sends.unload();
        transfer.forget();
        sync.unload();
        keys.forget();
        account.unload();
        await vault.removeVault();
        return null;
      case 'exportSession':
        return vault.exportSession();
      case 'restoreSession':
        final restored = await vault.restoreSession(_string(args, 0));
        if (restored) await _opened();
        return restored;
      case 'setSessionKey':
        vault.setSessionKey(_string(args, 0));
        return null;
      case 'codes':
        return vault.codes();
      case 'liveCodes':
        final ids = args.isNotEmpty && args[0] is List<Object?> ? (args[0]! as List<Object?>).whereType<String>().toList() : <String>[];
        final now = args.length > 1 && args[1] is num ? (args[1]! as num).toInt() : vault.nowMs;
        return vault.liveCodes(ids, now);
      case 'nextHotp':
        return vault.nextHotp(_string(args, 0));
      case 'logins':
        return vault.logins();
      case 'revealLogin':
        return vault.revealLogin(_string(args, 0));
      case 'saveLogin':
        return vault.saveLogin(_optionalString(args, 0), _object(args, 1));
      case 'deleteLogin':
        await vault.deleteLogin(_string(args, 0));
        return null;
      case 'backupCodes':
        return vault.backupCodes();
      case 'useBackupCode':
        return vault.useBackupCode(_string(args, 0));
      case 'addCode':
        return vault.addCode(_string(args, 0), _optionalString(args, 1), _optionalString(args, 2));
      case 'previewCode':
        return vault.previewCode(_string(args, 0));
      case 'readQr':
        return vault.readQr(_string(args, 0));
      case 'linkCode':
        await vault.linkCode(_string(args, 0), _optionalString(args, 1));
        return null;
      case 'match':
        vault.requireSession();
        final page = Page.parse(_string(args, 0));
        if (page == null) return const SiteMatches(site: '').toJson();
        final live = vault.live;
        return vault.matcher
            .match(page, logins: live.logins, accounts: live.accounts, passkeys: live.passkeys, account: vault.accountOwner?.call())
            .toJson();
      case 'generate':
        return generate(_object(args, 0), words: CoreDataAccess(vault).wordList);
      case 'syncStatus':
        return vault.session == null ? null : sync.status();
      case 'signInKemlock':
        return sync.signInKemlock(_object(args, 0));
      case 'forgetServerIdentity':
        await sync.forgetServerIdentity(_string(args, 0));
        return null;
      case 'signInKemlockSso':
        return sync.signInKemlockSso(_object(args, 0));
      case 'signInKemlockPasskey':
        return sync.signInKemlockPasskey(_object(args, 0));
      case 'signInWebdav':
        return sync.signInWebdav(_object(args, 0));
      case 'answerStep':
        return sync.answer(_object(args, 0));
      case 'cancelSignIn':
        await sync.cancelSignIn();
        return null;
      case 'takeRenamedIds':
        final taken = {..._renamedIds};
        _renamedIds.clear();
        if (taken.isNotEmpty && vault.session != null) await vault.renamesDone(taken.keys);
        return taken;
      case 'syncNow':
        return sync.syncNow(changed: args.isNotEmpty && _object(args, 0)['changed'] == true);
      case 'acceptRestored':
        return sync.acceptRestored();
      case 'confirmRemovals':
        return sync.confirmRemovals();
      case 'keepRemovals':
        return sync.keepRemovals();
      case 'heldItems':
        return sync.heldItems();
      case 'keepHeld':
        await sync.releaseHeld(_string(args, 0), keep: true);
        return null;
      case 'deleteHeld':
        await sync.releaseHeld(_string(args, 0), keep: false);
        return null;
      case 'restartSyncFile':
        await sync.restartFile(_optionalString(args, 0));
        return null;
      case 'signOut':
        return sync.signOut(_optionalString(args, 0));
      case 'settings':
        vault.requireSession();
        return vault.settings();
      case 'saveSettings':
        final patch = _object(args, 0);
        // "Never lock" keeps the vault's key on this device: whoever sits at an open browser doesn't get to turn it on without the password
        if (patch['autoLockMinutes'] == -1 && vault.settings()['autoLockMinutes'] != -1) {
          vault.requireSession();
          final typed = args.length > 1 ? args[1] : null;
          if (typed is! String || typed.isEmpty) throw const CoreFailure(CoreFailure.invalid, 'the password is missing');
          await vault.verifyPassword(typed);
        }
        return vault.saveSettings(patch);
      case 'recentPasswords':
        return vault.recentPasswords();
      case 'addRecentPassword':
        await vault.addRecentPassword(_object(args, 0));
        return null;
      case 'rememberPick':
        await vault.rememberPick(_string(args, 0), _string(args, 1));
        return null;
      case 'picks':
        return vault.picks(_string(args, 0));
      case 'pickedHosts':
        return vault.pickedHosts(_string(args, 0));
      case 'forgetPick':
        await vault.forgetPick(_string(args, 0), _string(args, 1));
        return null;
      case 'siteExclusions':
        return vault.siteExclusions();
      case 'setSiteExclusion':
        await vault.setSiteExclusion(_string(args, 0), _string(args, 1), args.length > 2 && args[2] == true);
        return null;
      case 'checkServer':
        return sync.checkServer(_string(args, 0));
      case 'passkeyUnlockInfo':
        return vault.passkeyUnlock.info();
      case 'passkeyUnlockPrepare':
        _passkeysAllowed();
        vault.requireSession();
        return vault.passkeyUnlock.prepare();
      case 'addPasskeyUnlock':
        _passkeysAllowed();
        final session = vault.requireSession();
        final added = _object(args, 0);
        final transports = added['transports'];
        final rp = added['rpId'];
        // Whoever sits at an open browser doesn't get to make a key of their own: the password is asked, and checked as an unlock does
        final typed = added['password'];
        if (typed is! String || typed.isEmpty) throw const CoreFailure(CoreFailure.invalid, 'the password is missing');
        final credential = _bytes(added, 'credentialId');
        final output = _bytes(added, 'prfOutput');
        await vault.verifyPassword(typed);
        final copy = vault.keysOf(session);
        try {
          return await vault.passkeyUnlock.add(
            secretKey: copy.secretKey,
            authenticated: copy.authenticated,
            credential: credential,
            prf: output,
            name: added['name'] is String ? added['name']! as String : '',
            rp: rp is String && rp.isNotEmpty ? rp : null,
            attachment: added['attachment'] is String ? added['attachment']! as String : null,
            transports: transports is List<Object?> ? transports.whereType<String>().take(8).toList() : const [],
          );
        } finally {
          copy.wipe();
        }
      case 'renamePasskeyUnlock':
        vault.requireSession();
        return vault.passkeyUnlock.rename(_string(args, 0), _string(args, 1));
      case 'removePasskeyUnlock':
        vault.requireSession();
        return vault.passkeyUnlock.remove(_string(args, 0));
      case 'unlockWithPasskey':
        _passkeysAllowed();
        final answer = _object(args, 0);
        final wasOpen = vault.session != null;
        final result = await vault.unlockWithPasskey(_bytes(answer, 'credentialId'), _bytes(answer, 'prfOutput'));
        if (result.ok && !wasOpen) await _opened();
        return {'ok': result.ok, 'wrongPasswords': result.wrongPasswords, 'reason': ?result.reason};
      // Passkeys (docs/plans/add-passkeys.md)
      case 'passkeys':
        return passkeys.list();
      case 'deletePasskey':
        await passkeys.delete(_string(args, 0));
        return null;
      case 'checkPasskeyRp':
        return passkeys.checkRp(_string(args, 0), _optionalString(args, 1));
      case 'findPasskeys':
        final allowed = args.length > 1 && args[1] is List<Object?> ? (args[1]! as List<Object?>).whereType<String>().toList() : <String>[];
        return passkeys.find(_string(args, 0), allowed);
      case 'createPasskey':
        return passkeys.create(_object(args, 0), _string(args, 1), _optionalString(args, 2));
      case 'signPasskey':
        return passkeys.sign(_string(args, 0), _string(args, 1), _string(args, 2), _optionalString(args, 3));
      case 'account':
        return account.call(_object(args, 0));
      case 'liveUpgrade':
        return account.liveUpgrade();
      // Custom fields, links, MFA code and backup codes (item_extras.dart, vault_links.dart)
      case 'customFieldDefs':
        vault.requireSession();
        return customFields.read(refresh: args.isNotEmpty && args[0] == true);
      case 'revealField':
        return vault.revealField(_ref(args, 0), _index(args, 1));
      case 'revealFields':
        // Only the worker's own fill asks with the second argument: a page's message carries the item alone
        return vault.revealFields(_ref(args, 0), forFill: args.length > 1 && args[1] == true);
      case 'linkedItems':
        return vault.linkedItemViews(_ref(args, 0));
      case 'linkCandidates':
        return vault.linkCandidateViews(args.isEmpty || args[0] == null ? null : _ref(args, 0), _string(args, 1));
      case 'setLinks':
        vault.requireSession();
        final ref = _ref(args, 0);
        return {'linkFailures': await vault.setLinksOf(ref.kind, ref.id, _refs(args, 1))};
      case 'itemHistory':
        return vault.historyView(_ref(args, 0));
      case 'revealHistoryValue':
        return vault.revealHistoryValue(_ref(args, 0), _index(args, 1), _string(args, 2));
      case 'restoreHistory':
        await vault.restoreHistory(_ref(args, 0), _index(args, 1), _index(args, 2));
        return null;
      case 'saveCode':
        return vault.saveCode(_string(args, 0), _object(args, 1));
      case 'deleteCode':
        await vault.deleteCode(_string(args, 0));
        return null;
      case 'saveBackupCodes':
        return vault.saveBackupCodes(_string(args, 0), _object(args, 1));
      // Notes, cards and identities (vault_items.dart)
      case 'notes':
        return vault.notes();
      case 'revealNote':
        return vault.revealNote(_string(args, 0));
      case 'saveNote':
        return vault.saveNote(_optionalString(args, 0), _object(args, 1));
      case 'deleteNote':
        await vault.deleteNote(_string(args, 0));
        return null;
      case 'cards':
        return vault.cards();
      case 'revealCard':
        return vault.revealCard(_string(args, 0));
      case 'saveCard':
        return vault.saveCard(_optionalString(args, 0), _object(args, 1));
      case 'deleteCard':
        await vault.deleteCard(_string(args, 0));
        return null;
      case 'identities':
        return vault.identities();
      case 'revealIdentity':
        return vault.revealIdentity(_string(args, 0));
      case 'saveIdentity':
        return vault.saveIdentity(_optionalString(args, 0), _object(args, 1));
      case 'deleteIdentity':
        await vault.deleteIdentity(_string(args, 0));
        return null;
      case 'trash':
        return vault.trash();
      case 'restoreFromTrash':
        return {'count': await vault.restoreFromTrash(_strings(args, 0))};
      // A file leaves this browser's store once the last item naming it is deleted for good (an item in the Trash still names it)
      case 'deleteFromTrash':
        final deleted = await vault.deleteFromTrash(_strings(args, 0));
        await itemFiles.sweep();
        return {'count': deleted};
      case 'emptyTrash':
        final emptied = await vault.emptyTrash();
        await itemFiles.sweep();
        return {'count': emptied};
    }
    final spaces = await _spacesCall(method, args);
    if (spaces != _noSpacesMethod) return spaces;
    if (sendsMethods.contains(method)) return sends.call(method, args);
    throw CoreFailure(CoreFailure.invalid, 'no such method: $method');
  }
}
