// The browser's vault: the app's `VaultStore` over `storage.local`, opened with a password, and the changes the extension
// makes to what it holds (browser-vault and browser-popup specs). Every format is Klavidor-core's; this only asks it to read and
// write, and keeps the open vault's lists in memory.
import 'dart:async' show unawaited;
import 'dart:convert';
import 'dart:math' show Random;
import 'dart:typed_data';

import 'package:crypto/crypto.dart' show sha256;
import 'package:kemlock_core/core/ids.dart';
import 'package:kemlock_core/core/public_suffix_list.dart';
import 'package:kemlock_core/core/storage/key_value_store.dart';
import 'package:kemlock_core/core/websites.dart';
import 'package:kemlock_core/crypto/account/encoding.dart' show Owner, uuidText;
import 'package:kemlock_core/crypto/aes_gcm.dart';
import 'package:kemlock_core/crypto/bytes.dart' show b64, unb64;
import 'package:kemlock_core/features/accounts/otp.dart';
import 'package:kemlock_core/features/accounts/otpauth.dart';
import 'package:kemlock_core/features/accounts/service_names.dart';
import 'package:kemlock_core/features/breaches/breach_scan.dart' show scanBreaches;
import 'package:kemlock_core/features/generator/username_settings.dart';
import 'package:kemlock_core/features/reports/leak_check_confirmation.dart';
import 'package:kemlock_core/features/reports/report_dismiss.dart' as dismissals;
import 'package:kemlock_core/features/reports/report_engine.dart' show report, reportUserInputs;
import 'package:kemlock_core/features/reports/report_input_builder.dart' as reports show SiteMatcher, reportInputFromVault;
import 'package:kemlock_core/features/reports/report_links.dart' show changePasswordUrl, newCompromisedSites, siteUrl;
import 'package:kemlock_core/features/reports/report_lists.dart';
import 'package:kemlock_core/features/reports/report_lists_refresh.dart';
import 'package:kemlock_core/features/reports/report_types.dart';
import 'package:kemlock_core/features/reports/space_report.dart' as space_report show SpaceReport, groupSpaceReport;
import 'package:kemlock_core/features/reports/strength/strength.dart';
import 'package:kemlock_core/features/sync/kemlock/km_kinds.dart' show itemKindOf;
import 'package:kemlock_core/features/sync/sync_merge.dart';
import 'package:kemlock_core/models/backup_service.dart';
import 'package:kemlock_core/models/contact.dart';
import 'package:kemlock_core/models/custom_field.dart';
import 'package:kemlock_core/models/generated_password.dart';
import 'package:kemlock_core/models/health_ignore.dart';
import 'package:kemlock_core/models/identity.dart';
import 'package:kemlock_core/models/item_history.dart';
import 'package:kemlock_core/models/json.dart';
import 'package:kemlock_core/models/key_account.dart';
import 'package:kemlock_core/models/login.dart';
import 'package:kemlock_core/models/otp_account.dart';
import 'package:kemlock_core/models/passkey.dart';
import 'package:kemlock_core/models/payment_card.dart';
import 'package:kemlock_core/models/report_settings.dart';
import 'package:kemlock_core/models/secure_note.dart';
import 'package:kemlock_core/models/trash.dart';
import 'package:kemlock_core/models/vault_entry.dart';
import 'package:kemlock_core/models/vault_file.dart';
import 'package:kemlock_core/models/vault_key.dart';
import 'package:kemlock_core/models/website_rule.dart';
import 'package:kemlock_core/vault/item_links.dart';
import 'package:kemlock_core/vault/sealed_value.dart' show isAuthenticatedWrapNonce;
import 'package:kemlock_core/vault/trash.dart' show TrashChange, TrashEntry, TrashKind, TrashLists;
import 'package:kemlock_core/vault/vault_registry.dart';
import 'package:kemlock_core/vault/vault_store.dart';

import 'directory.dart';
import 'failure.dart';
import 'health.dart';
import 'item_extras.dart';
import 'item_views.dart';
import 'matching.dart';
import 'passkey_unlock.dart';
import 'pending_deletions.dart';
import 'platform.dart';
import 'pwned.dart';
import 'qr.dart';
import 'session_seal.dart';
import 'storage_area.dart';
import 'views.dart';

part 'vault_history.dart';
part 'vault_items.dart';
part 'vault_links.dart';
part 'vault_reports.dart';
part 'vault_trash.dart';

/// The count of wrong passwords, in the app's own key and format: `{"count": n, "last": ms}`, in the clear like the vault's
/// config (openspec: harden-unlock-and-clipboard).
const keyUnlockFailures = 'backmycodes_unlock_failures';

/// The extension's own settings, sealed in the vault like the app's.
const keyExtensionSettings = 'backmycodes_extension_settings';

/// What the vault tools kept before the breach refresh moved to the synced report settings, `{"breachRefresh": true}`; read once, to move
/// the setting, and then removed.
const keyExtensionTools = 'backmycodes_extension_tools';

/// The account's report settings item, as the sync file holds it (`ReportSettings` in Klavidor-core), sealed in the vault: a list of the
/// one item. It is the item the sync carries to the account's other devices; the device's own answer about the password check is not
/// in it (`keyReportLeakCheckConfirm` in Klavidor-core's storage).
const keyExtensionReportSettings = 'backmycodes_extension_report_settings';

/// This device's dismissals of findings about items it may only read (a shared space's), `{loginId: {kind: {at, context}}}`, sealed in
/// the vault and never synced.
const keyExtensionReportIgnores = 'backmycodes_extension_report_ignores';

/// The ids of the `compromisedSite` findings the last security report held (and those the person dismissed), `{"ids": [...]}`, sealed
/// in the vault and never synced: what a refreshed breach list is compared with, to tell the person of logins it newly hits.
const keyExtensionReportHits = 'backmycodes_extension_report_hits';

/// "Always suggest here": the items the person picked on each host, `{host: [itemId]}`, sealed in the vault, never synced, and
/// deleted with it. Only the open vault can read or change them.
const keyExtensionPicks = 'backmycodes_extension_picks';

/// The sites the person keeps Klavidor out of, by name, `{host: [kind]}` with the kinds `save`, `button` and `passkeys`, sealed in the vault
/// and never synced. The background keeps a digest of each host beside it (in the clear, as the vault is locked when a page asks), which
/// is why an entry made before the names were kept shows only as a count.
const keyExtensionExclusions = 'backmycodes_extension_exclusions';

/// The kinds of exclusion a host may hold.
const exclusionKinds = ['save', 'button', 'passkeys'];

/// The files a save put in the vault that no run has uploaded yet, `[{item, kind, file, fresh}]`, sealed in the vault and never synced
/// (item_files.dart): the bytes wait in memory, so an entry still listed here with no server file after the worker stopped is taken
/// out again at the next unlock or run.
const keyExtensionPendingFiles = 'backmycodes_extension_pending_files';

/// The order the person gave their logins in this browser, sealed in the vault and never synced: the app keeps no order for logins
/// (it sorts them by name), and a key of its own on a login would be a format change, so the order stays in the extension.
const keyExtensionLoginOrder = 'backmycodes_extension_login_order';

/// The new ids entries are being given, `{old: new}`, sealed in the vault and never synced: written before the lists that hold the
/// new ones are stored, and taken out once the worker has taken them (`takeRenamedIds`), so that a worker stopped in between
/// finishes at the next unlock what is kept by an entry's id.
const keyExtensionPendingRenames = 'backmycodes_extension_pending_renames';

/// The ids something may still name after a rename that stopped halfway, `{named: meant}`, sealed in the vault and never synced:
/// kept until nothing names the first, since an entry of a space waits until a run has checked the space.
const keyExtensionPendingLinks = 'backmycodes_extension_pending_links';

/// [held] followed by [next], old id to new: an id renamed twice goes from the first to the last, and one that got its old id back
/// is not renamed. Nothing in the answer needs following further.
Map<String, String> composedRenames(Map<String, String> held, Map<String, String> next) =>
    {for (final MapEntry(:key, :value) in held.entries) key: next[value] ?? value, ...next}..removeWhere((from, to) => from == to);

/// The extension's settings, as `Settings` in src/shared/api.ts, with their defaults (browser-vault and browser-popup specs).
Map<String, Object?> defaultSettings() => {
  'autoLockMinutes': 5,
  'lockOnSleep': true,
  'codeAfterPassword': true,
  'buttonsOnPages': true,
  'listOnFocus': true,
  'offerToSave': true,
  'passkeys': true,
  'fillOnLoad': false,
  'clipboardSeconds': 30,
};

/// The settings [raw] holds on top of the defaults, with each value held to the type and values the extension takes.
Map<String, Object?> readSettings(Object? raw, [Map<String, Object?>? base]) {
  final settings = {...?base, ...defaultSettings().map((key, value) => MapEntry(key, base?[key] ?? value))};
  if (raw is! Map<String, Object?>) return settings;
  final minutes = raw['autoLockMinutes'];
  // 0 is "when the browser restarts" (no idle time) and -1 is "never" (docs/plans/add-browser-shell.md)
  if (minutes is int && const [1, 5, 15, 60, 240, 480, 0, -1].contains(minutes)) settings['autoLockMinutes'] = minutes;
  final seconds = raw['clipboardSeconds'];
  if (seconds is int && seconds >= 1 && seconds <= 3600) settings['clipboardSeconds'] = seconds;
  for (final name in const ['lockOnSleep', 'codeAfterPassword', 'buttonsOnPages', 'listOnFocus', 'offerToSave', 'passkeys', 'fillOnLoad']) {
    final value = raw[name];
    if (value is bool) settings[name] = value;
  }
  // Settings stored before the list on focus existed, by someone who had turned the buttons off, mean no Klavidor on pages: the new
  // setting follows the old one until it is saved. (A change on top of settings in memory is not such a read.)
  if (base == null && raw['buttonsOnPages'] == false && !raw.containsKey('listOnFocus')) settings['listOnFocus'] = false;
  return settings;
}

/// The picks [raw] holds: hosts with the ids picked on them; anything else in it is dropped.
Map<String, List<String>> readPicks(Object? raw) {
  final picks = <String, List<String>>{};
  if (raw is! Map<String, Object?>) return picks;
  for (final MapEntry(:key, :value) in raw.entries) {
    if (value is! List<Object?>) continue;
    final ids = value.whereType<String>().toSet().toList();
    if (key.isNotEmpty && ids.isNotEmpty) picks[key] = ids;
  }
  return picks;
}

/// The exclusions [raw] holds: hosts with their kinds; a kind that is not one, and a host left with none, are dropped.
Map<String, List<String>> readExclusions(Object? raw) {
  final out = <String, List<String>>{};
  if (raw is! Map<String, Object?>) return out;
  for (final MapEntry(:key, :value) in raw.entries) {
    if (value is! List<Object?> || key.isEmpty) continue;
    final kinds = [
      for (final kind in exclusionKinds)
        if (value.contains(kind)) kind,
    ];
    if (kinds.isNotEmpty) out[key] = kinds;
  }
  return out;
}

/// A save that failed and could not be written back whole: storage may hold part of the change, and the lists in memory are as they were.
class PartialSave implements Exception {
  const PartialSave(this.cause);

  /// What made the save fail.
  final Object cause;

  @override
  String toString() => 'PartialSave(${cause.runtimeType})';
}

/// The order [raw] holds: login ids, each once; anything else in it is dropped.
List<String> readOrder(Object? raw) => raw is List<Object?> ? raw.whereType<String>().toSet().toList() : <String>[];

/// A code's secret as it is compared: upper case, with no spaces, dashes or '=' padding, as the app's otpauth parsing reads it.
String comparableSecret(String secret) => normalizeSecret(secret).replaceAll('=', '');

/// The vault.
class VaultService {
  VaultService._(this.platform, this.data, this.storage, this.store, this.registry, this.vault);

  /// Opens the browser's storage and what the core reads from it.
  static Future<VaultService> start(CorePlatform platform, CoreData data) async {
    final storage = OrderedPreferences(platform.storage, independent: const [keyUnlockFailures, keyPasskeyFailures, keyPasswordUnlockedAt]);
    final store = await KeyValueStore.open(storage);
    final registry = VaultRegistry(store);
    // An erase of the vault that the browser stopped in the middle of is finished before anything reads it
    registry.finishCutShortErase();
    return VaultService._(platform, data, storage, store, registry, VaultStore(store, registry, clock: platform.clock));
  }

  final CorePlatform platform;
  final CoreData data;

  /// What [store] writes through, which says whether a write was refused.
  final OrderedPreferences storage;
  final KeyValueStore store;
  final VaultRegistry registry;
  final VaultStore vault;

  /// When the items deleted from the Trash were trashed, until a sync carries their deletions (the merge dates the tombstones then).
  final PendingDeletions pendingDeletions = PendingDeletions();

  /// The passkeys, Windows Hello and security keys that open the vault beside its password (docs/plans/add-passkey-unlock.md).
  late final PasskeyUnlock passkeyUnlock = PasskeyUnlock(store, registry, platform.clock);
  // Spaces (docs/plans/add-spaces.md), set by the core service: refuses a change to an entry of a space this account may not edit,
  // and describes the space an item is in for its view.
  void Function(String? space, String entryId)? editGuard;
  Map<String, Object?>? Function(String? space, String entryId, {bool login})? spaceNote;

  /// Whether the password of the login in [space] is hidden from this account: it takes no part in health, and is never sent to a
  /// breach check, as the app does.
  bool Function(String? space, String entryId)? passwordHides;

  /// Whether this account may sign in with the passkey [entryId] of [space] (set by the core service): the space's verified chain, its
  /// grants and its policy "Members can use shared passkeys". Without it a passkey of a space can't be used (fail closed).
  bool Function(String? space, String entryId)? passkeyUse;

  /// Whether the private key of the passkey [entryId] of [space] may go back to the vault (a move out): no grant that hides passwords from
  /// this account, and the space allows exports (set by the core service). Without it a passkey of a space keeps its key there.
  bool Function(String? space, String entryId)? passkeyKeyOut;

  /// Tells the spaces that a login of theirs was edited, so the change-password request on it can be taken back when the edit changed
  /// its password (set by the core service). It never fails the save: the spaces keep what goes wrong.
  Future<void> Function(Login before, Login after)? loginEdited;

  /// The Klavidor Server account's owner, which a link needs to name an entry whose id isn't a UUID (set by the core service); null
  /// without one.
  Owner? Function()? accountOwner;

  Lists? _countedFor;
  String _countedOwner = '';
  Map<String, int> _linkCounts = const {};

  /// How many items the entry [id] is linked to, from both ends (the figure of every view's `links`): worked out once for the lists the
  /// vault holds, so a list of items costs one pass.
  int linkCount(String id) {
    final owner = accountOwner?.call();
    final key = owner == null ? '' : owner.toWire();
    if (!identical(_countedFor, _lists) || _countedOwner != key) {
      _linkCounts = linkCountsOf(_lists, account: owner);
      _countedFor = _lists;
      _countedOwner = key;
    }
    return _linkCounts[id] ?? 0;
  }

  bool _hidden(Login login) => passwordHides?.call(login.spaceId, login.id) ?? false;

  /// The ids of the open vault's logins whose password is hidden from this account.
  Set<String> get hiddenPasswordIds => {
    for (final login in _lists.logins)
      if (_hidden(login)) login.id,
  };

  /// [logins] with every hidden password taken out, for what compares passwords and must never know a hidden one (health does the
  /// same): the duplicate cleaner matches on these.
  List<Login> withoutHiddenPasswords(List<Login> logins) => [
    for (final login in logins) _hidden(login) ? login.copyWith(password: unset) : login,
  ];

  VaultSession? _session;
  List<GeneratedPassword> _generated = [];
  Map<String, List<String>> _picks = {};
  Map<String, List<String>> _exclusions = {};
  List<String> _loginOrder = [];
  Lists _lists = const Lists();
  Map<String, Object?> _settings = defaultSettings();
  var _revision = 0;

  /// The open vault's keys, or null while it is locked.
  VaultSession? get session => _session;

  /// What the open vault holds (empty while it is locked), the items in the Trash too: what a write, a sync, a move or an import
  /// works on. What is listed, searched, matched or offered is [live].
  Lists get lists => _lists;

  Lists? _liveFor;
  Lists _liveLists = const Lists();

  /// What the open vault holds outside the Trash, as the popup lists it and the page menus, the passkey provider and the counts see it
  /// (docs/trash.md in Klavidor-core): [lists] with every item that has a `trashedAt` left out. Worked out once for the lists the vault
  /// holds, and the same object while nothing is in the Trash.
  Lists get live {
    if (!identical(_liveFor, _lists)) {
      _liveLists = liveListsOf(_lists);
      _liveFor = _lists;
    }
    return _liveLists;
  }

  /// Counts the changes made in the browser since the vault opened, so a sync that raced one is thrown away.
  int get revision => _revision;

  int get nowMs => platform.clock().millisecondsSinceEpoch;

  // Added by transfer (begin): what the transfer page asks of the vault (transfer_service.dart).

  /// How many wrong passwords [confirmPassword] has been given since the vault opened: each one makes the next try wait longer.
  var _confirmFailures = 0;

  /// The wait before the next try after [failures] wrong ones: one second, then two, four, and so on, to at most thirty.
  static Duration confirmDelay(int failures) => failures <= 0 ? Duration.zero : Duration(seconds: failures >= 6 ? 30 : 1 << (failures - 1));

  /// Whether [password] is the open vault's, for what asks the person to show it is them again (an export). Nothing opens and nothing
  /// is written but the count of wrong passwords, which a wrong one adds to as one at the lock screen does and a right one clears:
  /// only the active vault is tried, and it stays the active one. A wrong password makes the next try wait longer (a second, then two,
  /// four, up to thirty), so that the open page can't be used to guess the password quickly.
  Future<bool> confirmPassword(String password) async {
    requireSession();
    final wait = confirmDelay(_confirmFailures);
    if (wait > Duration.zero) await Future<void>.delayed(wait);
    final before = _failures();
    final key = registry.vaultKey(keyUnlockFailures);
    store.setItem(key, jsonEncode(UnlockCount(count: before.count + 1, last: nowMs).toJson()));
    await _flushIfItCan();
    if (!await vault.passwordOpens(password, registry.active)) {
      _confirmFailures++;
      return false;
    }
    _confirmFailures = 0;
    store.setItem(key, jsonEncode(const UnlockCount().toJson()));
    await _flushIfItCan();
    return true;
  }

  void _guardList<T extends VaultEntry<T>>(List<T> after, List<T> before) {
    final kept = <String, String>{for (final e in after) e.id: canonical(e.toJson()).toString()};
    for (final e in before) {
      if (kept[e.id] != canonical(e.toJson()).toString()) editGuard?.call(e.spaceId, e.id);
    }
  }

  /// Checks that [next] changes or removes no entry of a space the verified chain doesn't let this account edit (docs/plans/add-spaces.md),
  /// as the single-entry saves do, before anything is written. What it adds is not checked: an added entry is the vault's own.
  void _guardChanges(Lists next) {
    final now = _lists;
    _guardList(next.accounts, now.accounts);
    _guardList(next.backupServices, now.backupServices);
    _guardList(next.keys, now.keys);
    _guardList(next.notes, now.notes);
    _guardList(next.passkeys, now.passkeys);
    _guardList(next.keyAccounts, now.keyAccounts);
    _guardList(next.contacts, now.contacts);
    _guardList(next.logins, now.logins);
    _guardList(next.cards, now.cards);
    _guardList(next.identities, now.identities);
    _guardList(next.files, now.files);
  }

  /// [next], a change made to [now] (the lists the write holds, so this runs inside a builder), with every entry [_guardChanges] would
  /// refuse put back as [now] has it, and how many that was: a change to an entry of a space this account may not edit is left out, not
  /// made, for the bulk changes (a tag renamed, a merge, an import) that should do what they can and say what they skipped. The guard
  /// itself is not loosened: a change to one entry still fails as it did, and so does [saveChanged] when it is given an entry of such a
  /// space. What [next] adds is kept, as the guard lets it be.
  ({Lists lists, int skipped}) keepingEditable(Lists now, Lists next) {
    var skipped = 0;
    List<T> restoring<T extends VaultEntry<T>>(List<T> after, List<T> before) {
      final kept = {for (final e in after) e.id: e};
      final refused = <String>{};
      for (final e in before) {
        final changed = kept[e.id] == null || canonical(kept[e.id]!.toJson()).toString() != canonical(e.toJson()).toString();
        if (!changed) continue;
        try {
          editGuard?.call(e.spaceId, e.id);
        } on CoreFailure {
          refused.add(e.id);
        }
      }
      if (refused.isEmpty) return after;
      skipped += refused.length;
      final held = {for (final e in before) e.id: e};
      return [
        for (final e in after)
          if (refused.contains(e.id)) held[e.id]! else e,
        // What the change took away, and the guard refuses, stays
        for (final id in refused)
          if (!kept.containsKey(id)) held[id]!,
      ];
    }

    return (
      lists: Lists(
        accounts: restoring(next.accounts, now.accounts),
        backupServices: restoring(next.backupServices, now.backupServices),
        keys: restoring(next.keys, now.keys),
        notes: restoring(next.notes, now.notes),
        passkeys: restoring(next.passkeys, now.passkeys),
        keyAccounts: restoring(next.keyAccounts, now.keyAccounts),
        contacts: restoring(next.contacts, now.contacts),
        logins: restoring(next.logins, now.logins),
        cards: restoring(next.cards, now.cards),
        identities: restoring(next.identities, now.identities),
        files: restoring(next.files, now.files),
        settings: next.settings,
      ),
      skipped: skipped,
    );
  }

  // ─── The write lock ───────────────────────────────────────────────────

  /// The end of the writes queued so far: the next write starts when it is done.
  Future<void> _tail = Future<void>.value();

  /// Runs [work] after every write queued before it has finished, and holds the ones after it until it has. Every write to the store
  /// goes through here (a save, a sync's answer, an import), so that two of them never interleave across their waits and lose one:
  /// each re-reads the lists once it has the lock. A failed write passes its failure to its own caller and never blocks the next.
  ///
  /// [work] must not call another locked method (it would wait for itself): a locked method calls only the unlocked bodies.
  Future<T> _locked<T>(Future<T> Function() work) {
    final run = _tail.then((_) => work());
    _tail = run.then<void>((_) {}, onError: (Object _) {});
    return run;
  }

  /// Takes the lists an import made: each kind saved only when it changed, and counted as a change made here, so that a sync that
  /// raced it is thrown away and the next one carries it. The count goes up before the first wait, so that a sync that began before
  /// this and ends during it sees the change. [build] makes the lists from the ones the write holds once it has the lock, as for
  /// [saveChanged]; nothing is written when it throws.
  Future<void> saveImported(Lists Function(Lists held) build) {
    _revision++;
    return _locked(() async {
      final session = requireSession();
      final made = build(_lists);
      _guardChanges(made);
      await _writeLists(made, session);
      if (identical(_session, session)) _changed(made);
    });
  }

  // Added by transfer (end)

  VaultSession requireSession() =>
      _session ?? (vault.isVaultSetup() ? throw const CoreFailure(CoreFailure.locked) : throw const CoreFailure(CoreFailure.noVault));

  // ─── Site matching, health ────────────────────────────────────────────

  PublicSuffixList? _suffixes;
  TwoFactorDirectory? _directory;
  SiteMatcher? _matcher;

  /// The matcher over the Public Suffix List and the 2FA directory the background gave, read once.
  SiteMatcher get matcher => _matcher ??= SiteMatcher(suffixes: _readSuffixes(), directory: _readDirectory());

  /// The 2FA directory the background gave, or null without it.
  TwoFactorDirectory? get directory => _readDirectory();

  PublicSuffixList? _readSuffixes() {
    final text = data.publicSuffixList;
    if (text == null || text.isEmpty) return null;
    return _suffixes ??= PublicSuffixList.parse(text);
  }

  TwoFactorDirectory? _readDirectory() {
    final text = data.twoFactorDirectory;
    if (text == null || text.isEmpty) return null;
    try {
      final json = jsonDecode(text);
      return _directory ??= json is Map<String, Object?> ? TwoFactorDirectory.fromJson(json) : null;
    } on FormatException {
      return null;
    }
  }

  // ─── The vault ────────────────────────────────────────────────────────

  UnlockCount _failures() => UnlockCount.parse(store.getItem(registry.vaultKey(keyUnlockFailures)));

  /// The state of the vault as the popup asks for it, without the sync's part.
  Map<String, Object?> state() {
    final failures = _failures();
    return {'exists': vault.isVaultSetup(), 'unlocked': _session != null, 'wrongPasswords': failures.count, 'lastWrongAt': ?failures.last};
  }

  /// Makes the vault, with [password], and opens it.
  Future<void> createVault(String password) async {
    if (vault.isVaultSetup()) throw const CoreFailure(CoreFailure.exists);
    if (password.isEmpty) throw const CoreFailure(CoreFailure.invalid, 'the password is empty');
    final VaultSession session;
    try {
      session = await vault.setupVault(password);
      await store.flush();
    } on StorageWriteError {
      // Nothing half made stays: there was no vault before, and it is made again once there is room
      vault.wipeVault();
      await _flushIfItCan();
      rethrow;
    }
    await _open(session);
    await passkeyUnlock.passwordUsed();
  }

  /// Opens the vault with [password]; a wrong one is counted, writing the try down before checking it, and doesn't throw.
  Future<({bool ok, int wrongPasswords})> unlock(String password) async {
    if (!vault.isVaultSetup()) throw const CoreFailure(CoreFailure.noVault);
    final before = _failures();
    final key = registry.vaultKey(keyUnlockFailures);
    store.setItem(key, jsonEncode(UnlockCount(count: before.count + 1, last: nowMs).toJson()));
    await _flushIfItCan();
    final UnlockStep step;
    try {
      step = await vault.beginUnlock(password, registry.active);
    } on IncorrectPasswordError {
      return (ok: false, wrongPasswords: before.count + 1);
    }
    switch (step) {
      case UnlockNeedsKey(:final pending):
        pending.wipe();
        store.setItem(key, jsonEncode(before.toJson()));
        throw const CoreFailure(CoreFailure.keyNeeded);
      case UnlockOpened(:final session):
        store.setItem(key, jsonEncode(const UnlockCount().toJson()));
        await _flushIfItCan();
        await _open(session);
        await passkeyUnlock.passwordUsed();
        return (ok: true, wrongPasswords: before.count);
    }
  }

  /// Checks [password] against the open vault, as an unlock does: the try is written down before it is checked and counted when it is
  /// wrong (`wrongPassword`), and it clears the count when it is right, which also starts the days a passkey may go without the
  /// password over. For what must not be done from an open browser by whoever sits at it, such as adding a credential.
  Future<void> verifyPassword(String password) async {
    if (!vault.isVaultSetup()) throw const CoreFailure(CoreFailure.noVault);
    requireSession();
    final before = _failures();
    final key = registry.vaultKey(keyUnlockFailures);
    store.setItem(key, jsonEncode(UnlockCount(count: before.count + 1, last: nowMs).toJson()));
    await _flushIfItCan();
    final UnlockStep step;
    try {
      step = await vault.beginUnlock(password, registry.active);
    } on IncorrectPasswordError {
      throw const CoreFailure('wrongPassword', 'the password is wrong');
    }
    switch (step) {
      case UnlockNeedsKey(:final pending):
        pending.wipe();
        store.setItem(key, jsonEncode(before.toJson()));
        throw const CoreFailure(CoreFailure.keyNeeded);
      case UnlockOpened(:final session):
        // The vault is open already: this key only proved the password, and goes
        session.secretKey.fillRange(0, session.secretKey.length, 0);
        store.setItem(key, jsonEncode(const UnlockCount().toJson()));
        await passkeyUnlock.passwordUsed();
    }
  }

  /// Opens the vault with a passkey, Windows Hello or a security key: [credential] answered with the PRF output [prf]. The result
  /// says why it didn't open: `wrong` for an answer that opens nothing, `stale` for one that opens a key the vault no longer
  /// has. The password is needed instead (`passwordRequired`) after too many failed tries or too long without it. Opening
  /// clears the wrong-password count, as every open on the phone's lock screen does.
  Future<({bool ok, String? reason, int wrongPasswords})> unlockWithPasskey(Uint8List credential, Uint8List prf) async {
    if (!vault.isVaultSetup()) throw const CoreFailure(CoreFailure.noVault);
    // Open already: its keys stay as they are, not replaced by a second copy the first would then leave unwiped
    if (_session != null) return (ok: true, reason: null, wrongPasswords: 0);
    final before = _failures();
    final opened = await passkeyUnlock.open(credential, prf);
    if (opened == null) return (ok: false, reason: 'wrong', wrongPasswords: before.count);
    var nonce = '';
    String? publicKey;
    try {
      final config = store.getItem(registry.vaultKey(keyConfig));
      final json = config == null ? null : jsonDecode(config);
      if (json is Map<String, Object?>) {
        if (json['skNonce'] is String) nonce = json['skNonce']! as String;
        if (json['publicKey'] is String) publicKey = json['publicKey']! as String;
      }
    } on FormatException {
      // A config that can't be read gives nothing to lower: the open below says whether the key fits
    }
    // What the vault demands is never lowered by the way it was opened
    final VaultSession session;
    try {
      session = VaultSession.holding(opened.secretKey, authenticated: opened.authenticated || isAuthenticatedWrapNonce(nonce));
      // The config's public key is only compared, never taken (it is stored in the clear): a key that is not the vault's is stale
      if (publicKey != null && publicKey != b64(session.publicKey)) throw const AesGcmAuthError();
      await _open(session);
    } on AesGcmAuthError {
      opened.secretKey.fillRange(0, opened.secretKey.length, 0);
      return (ok: false, reason: 'stale', wrongPasswords: before.count);
    } on ArgumentError {
      // Bytes that are no ML-KEM private key at all: the same, a key the vault doesn't have
      opened.secretKey.fillRange(0, opened.secretKey.length, 0);
      return (ok: false, reason: 'stale', wrongPasswords: before.count);
    }
    await passkeyUnlock.opened(credential);
    store.setItem(registry.vaultKey(keyUnlockFailures), jsonEncode(const UnlockCount().toJson()));
    await _flushIfItCan();
    return (ok: true, reason: null, wrongPasswords: before.count);
  }

  Future<void> _open(VaultSession session) async {
    try {
      _lists = Lists(
        accounts: await vault.loadAccounts(session),
        backupServices: await vault.loadBackupServices(session),
        keys: await vault.loadKeys(session),
        notes: await vault.loadNotes(session),
        passkeys: await vault.loadPasskeys(session),
        keyAccounts: await vault.loadKeyAccounts(session),
        contacts: await vault.loadContacts(session),
        logins: await vault.loadLogins(session),
        cards: await vault.loadCards(session),
        identities: await vault.loadIdentities(session),
        files: await vault.loadFiles(session),
        settings: await VaultReports(this)._loadReportSettings(session),
      );
      _deviceIgnores = await VaultReports(this)._loadDeviceIgnores(session);
      _settings = readSettings(await vault.loadEncryptedValue(keyExtensionSettings, session));
      _picks = readPicks(await vault.loadEncryptedValue(keyExtensionPicks, session));
      _exclusions = readExclusions(await vault.loadEncryptedValue(keyExtensionExclusions, session));
      _loginOrder = readOrder(await vault.loadEncryptedValue(keyExtensionLoginOrder, session));
      // Generated passwords are kept a month, and until a login holds them, usernames three; a value that won't open doesn't keep the vault shut
      final stored = await vault
          .loadGenerated(session)
          .then<List<GeneratedPassword>>((list) => list, onError: (Object _) => const <GeneratedPassword>[]);
      final held = {for (final login in _lists.logins) ?login.password};
      // A username is kept 90 days whatever a login holds; a password 30 days and until a login holds it
      _generated = keptGenerated(stored, nowMs: nowMs, heldPasswords: held);
    } catch (_) {
      _forget();
      rethrow;
    }
    _session = session;
    _revision = 0;
    _healthKey = '';
    // Nothing is purged here: a vault that syncs must merge first (a device may have restored what is due), so the core service purges
    // once it knows the sync settings, and a sync purges after it merged (TH-C1)
  }

  void _forget() {
    _confirmFailures = 0;
    _session = null;
    pendingDeletions.clear();
    _generated = [];
    _picks = {};
    _exclusions = {};
    _loginOrder = [];
    _lists = const Lists();
    _settings = defaultSettings();
    _health = LoginHealth.empty;
    _report = const ReportResult();
    _healthKey = '';
    _leaked.clear();
    _deviceIgnores = {};
    _strengths.clear();
    _inUseLists = null;
  }

  /// Locks the vault: its keys and contents are forgotten.
  Future<void> lock() async {
    // What the person already did is written first: the writes queued before the lock finish (each is short), and any queued
    // after it find the vault shut
    await _tail;
    final session = _session;
    _forget();
    if (session != null) session.secretKey.fillRange(0, session.secretKey.length, 0);
    await _flushIfItCan();
  }

  /// Waits for what an unlock, a lock or a removal writes. A full disk stops none of them: what wasn't stored stays held, the
  /// state says so, and it is tried again.
  Future<void> _flushIfItCan() async {
    try {
      await store.flush();
    } on StorageWriteError {
      // Said by the state's storageFailed, and by the next save
    }
  }

  /// A copy of [session]'s keys, for what is wrapped or sealed after a wait: a lock clears the open session's key where it lies,
  /// and a wrap of the cleared bytes would replace a good one with one that opens nothing. `locked` when [session] is not the
  /// open one any more. The caller wipes the copy.
  VaultSession keysOf(VaultSession session) {
    if (!identical(_session, session)) throw const CoreFailure(CoreFailure.locked);
    return VaultSession(
      publicKey: session.publicKey,
      secretKey: Uint8List.fromList(session.secretKey),
      authenticated: session.authenticated,
    );
  }

  /// Deletes the vault and everything under it.
  Future<void> removeVault() async {
    final vaultId = registry.active;
    await lock();
    // The vault's sealed files go with it; they are only ciphertext, but nothing opens them without the vault
    try {
      await platform.fileBlobs.deleteVault(vaultId);
    } catch (_) {
      // A store that can't be opened leaves bytes nobody can read
    }
    vault.wipeVault();
    // Removing is what frees room: a write still refused is cleared with the rest of the browser's storage
    await _flushIfItCan();
  }

  /// The open vault's keys, sealed for `storage.session` (design decision 5).
  Future<String> exportSession() async {
    final session = requireSession();
    return sealSession(
      platform.sessionKey,
      SealedSession(vault: registry.active, secretKey: session.secretKey, authenticated: session.authenticated),
    );
  }

  /// Opens the vault again from the keys [sealed] holds (a PIN's wrap); false when they don't open it.
  Future<bool> openSealed(SealedSession sealed) async {
    if (!vault.isVaultSetup()) return false;
    // A wrap that doesn't open the vault leaves the active vault as it was
    final previous = registry.active;
    try {
      registry.active = sealed.vault;
      final session = VaultSession.holding(sealed.secretKey, authenticated: sealed.authenticated);
      // Keys of another vault open nothing of a vault that holds no value yet: its key info, sealed when it was made, says they are not its
      // own (it throws for a key that doesn't open it)
      await vault.loadKeyInfo(session);
      await _open(session);
      return true;
    } catch (_) {
      registry.active = previous;
      sealed.secretKey.fillRange(0, sealed.secretKey.length, 0);
      return false;
    }
  }

  /// Replaces the 32-byte key that seals `exportSession`, zeroing the prior key bytes.
  void setSessionKey(String encoded) {
    final Uint8List decoded;
    try {
      decoded = unb64(encoded);
    } on FormatException {
      throw const CoreFailure(CoreFailure.invalid, 'session key must be base64');
    }
    if (decoded.length != 32) throw const CoreFailure(CoreFailure.invalid, 'session key must be 32 bytes');
    platform.setSessionKey(decoded);
  }

  /// Opens the vault again from what [exportSession] gave; false when it doesn't open (another browser session's).
  Future<bool> restoreSession(String blob) async {
    final sealed = await unsealSession(platform.sessionKey, blob);
    if (sealed == null || !vault.isVaultSetup()) return false;
    // A blob that doesn't open the vault leaves the active vault as it was
    final previous = registry.active;
    try {
      registry.active = sealed.vault;
      await _open(VaultSession.holding(sealed.secretKey, authenticated: sealed.authenticated));
      return true;
    } on AesGcmAuthError {
      registry.active = previous;
      return false;
    } catch (_) {
      registry.active = previous;
      return false;
    }
  }

  // ─── Saving ───────────────────────────────────────────────────────────

  /// Keeps [next] for the lists, after [save] wrote it, and counts the change.
  void _changed(Lists next) {
    _lists = _keepingSettings(next);
    _revision++;
    _healthKey = '';
  }

  Lists _with({
    List<OtpAccount>? accounts,
    List<BackupService>? backupServices,
    List<VaultKey>? keys,
    List<Contact>? contacts,
    List<Login>? logins,
    List<ReportSettings>? settings,
  }) => Lists(
    accounts: accounts ?? _lists.accounts,
    backupServices: backupServices ?? _lists.backupServices,
    keys: keys ?? _lists.keys,
    notes: _lists.notes,
    passkeys: _lists.passkeys,
    keyAccounts: _lists.keyAccounts,
    contacts: contacts ?? _lists.contacts,
    logins: logins ?? _lists.logins,
    cards: _lists.cards,
    identities: _lists.identities,
    files: _lists.files,
    settings: settings ?? _lists.settings,
  );

  /// [next] with the report settings the vault holds when it has none of its own: the lists a change builds from the ones it read leave
  /// the settings item out, and a change to something else must not take it away. A sync that brings one is taken as it is.
  Lists _keepingSettings(Lists next) {
    if (next.settings.isNotEmpty || _lists.settings.isEmpty) return next;
    return Lists(
      accounts: next.accounts,
      backupServices: next.backupServices,
      keys: next.keys,
      notes: next.notes,
      passkeys: next.passkeys,
      keyAccounts: next.keyAccounts,
      contacts: next.contacts,
      logins: next.logins,
      cards: next.cards,
      identities: next.identities,
      files: next.files,
      settings: _lists.settings,
    );
  }

  /// Saves the keys. The lists are read again after the write, so a sync or a save that landed meanwhile stays; a vault that
  /// locked meanwhile is not put back in memory.
  ///
  /// The write has the vault's lock (see [_locked]), so a save that landed meanwhile is built on, never written over.
  Future<void> saveKeys(List<VaultKey> next) => updateKeys((_) => next);

  /// [saveKeys] with the new list worked out by [build] from the keys the vault holds when the write has the lock.
  Future<void> updateKeys(List<VaultKey> Function(List<VaultKey> held) build) => _locked(() async {
    final session = requireSession();
    final next = build(_lists.keys);
    _guardList(next, _lists.keys);
    final stamped = stampChanged(next, _lists.keys, now: nowMs);
    await vault.saveKeys(stamped, session);
    if (identical(_session, session)) _changed(_with(keys: stamped));
    await store.flush();
  });

  /// Saves the contacts, as [saveKeys] saves the keys.
  Future<void> saveContacts(List<Contact> next) => updateContacts((_) => next);

  /// [saveContacts] with the new list worked out by [build], as [updateKeys] does.
  Future<void> updateContacts(List<Contact> Function(List<Contact> held) build) => _locked(() async {
    final session = requireSession();
    final next = build(_lists.contacts);
    _guardList(next, _lists.contacts);
    final stamped = stampChanged(next, _lists.contacts, now: nowMs);
    await vault.saveContacts(stamped, session);
    if (identical(_session, session)) _changed(_with(contacts: stamped));
    await store.flush();
  });

  Future<void> _saveAccounts(List<OtpAccount> Function(List<OtpAccount> held) build) => _locked(() async {
    final session = requireSession();
    final next = build(_lists.accounts);
    _guardList(next, _lists.accounts);
    final stamped = stampChanged(next, _lists.accounts, now: nowMs);
    await vault.saveAccounts(stamped, session);
    if (identical(_session, session)) _changed(_with(accounts: stamped));
    await store.flush();
  });

  Future<void> _saveServices(List<BackupService> Function(List<BackupService> held) build) => _locked(() async {
    final session = requireSession();
    final next = build(_lists.backupServices);
    _guardList(next, _lists.backupServices);
    final stamped = stampChanged(next, _lists.backupServices, now: nowMs);
    await vault.saveBackupServices(stamped, session);
    if (identical(_session, session)) _changed(_with(backupServices: stamped));
    await store.flush();
  });

  /// Saves what [next] changes in the open lists, every kind through its own sealed value, for a change made here that touches more than
  /// one list (a tag, a merge): each entry that differs is stamped as just changed ([at] says when, [nowMs] by default), so sync carries
  /// it, and the change is counted, so a sync that raced it is thrown away. The lists in memory change only once every save is made.
  ///
  /// Memory and storage agree afterwards, whatever happens: when a save fails, each list already written (and the one that failed) is
  /// written back as it was, in the opposite order, and the failure goes on. Only when that write-back fails too, a [PartialSave] says
  /// storage may hold part of the change.
  ///
  /// [build] makes the new lists from [Lists] the vault holds once the write has the lock (see [_locked]), so a write that landed
  /// meanwhile is built on, never undone by a change worked out from lists read earlier. It runs inside the lock and must not wait; what
  /// it throws (a change that is stale by then) is the write's failure and nothing is written.
  Future<void> saveChanged(Lists Function(Lists held) build, {int? at}) => _locked(() => _saveChangedNow(build, at));

  Future<void> _saveChangedNow(Lists Function(Lists held) build, int? at) async {
    final session = requireSession();
    final now = _lists;
    final next = build(now);
    final stampAt = at ?? nowMs;
    bool differs(List<VaultEntry<Object?>> a, List<VaultEntry<Object?>> b) =>
        canonical([for (final e in a) e.toJson()]) != canonical([for (final e in b) e.toJson()]);
    final stamped = Lists(
      accounts: stampChanged(next.accounts, now.accounts, now: stampAt),
      backupServices: stampChanged(next.backupServices, now.backupServices, now: stampAt),
      keys: stampChanged(next.keys, now.keys, now: stampAt),
      notes: stampChanged(next.notes, now.notes, now: stampAt),
      passkeys: stampChanged(next.passkeys, now.passkeys, now: stampAt),
      keyAccounts: stampChanged(next.keyAccounts, now.keyAccounts, now: stampAt),
      contacts: stampChanged(next.contacts, now.contacts, now: stampAt),
      logins: stampChanged(next.logins, now.logins, now: stampAt),
      cards: stampChanged(next.cards, now.cards, now: stampAt),
      identities: stampChanged(next.identities, now.identities, now: stampAt),
      files: stampChanged(next.files, now.files, now: stampAt),
      // The settings item is never written by a builder of the other kinds: it keeps what the vault holds
      settings: now.settings,
    );
    _guardChanges(next);
    final undo = <Future<void> Function()>[];
    Future<void> put<T extends VaultEntry<T>>(
      String kind,
      List<T> after,
      List<T> before,
      Future<void> Function(List<T>, VaultSession) save,
    ) async {
      if (!differs(after, before)) return;
      // Written back even if this very write is the one that fails: it may have reached the store before it threw
      undo.add(() => save(before, session));
      await beforeWrite?.call(kind);
      await save(after, session);
    }

    try {
      await put('accounts', stamped.accounts, now.accounts, vault.saveAccounts);
      await put('backupServices', stamped.backupServices, now.backupServices, vault.saveBackupServices);
      await put('keys', stamped.keys, now.keys, vault.saveKeys);
      await put('notes', stamped.notes, now.notes, vault.saveNotes);
      await put('passkeys', stamped.passkeys, now.passkeys, vault.savePasskeys);
      await put('keyAccounts', stamped.keyAccounts, now.keyAccounts, vault.saveKeyAccounts);
      await put('contacts', stamped.contacts, now.contacts, vault.saveContacts);
      await put('logins', stamped.logins, now.logins, vault.saveLogins);
      await put('cards', stamped.cards, now.cards, vault.saveCards);
      await put('identities', stamped.identities, now.identities, vault.saveIdentities);
      await put('files', stamped.files, now.files, vault.saveFiles);
    } catch (error) {
      var restored = true;
      for (final step in undo.reversed) {
        try {
          await step();
        } catch (_) {
          restored = false;
        }
      }
      try {
        await store.flush();
      } catch (_) {
        restored = false;
      }
      if (!restored) throw PartialSave(error);
      rethrow;
    }
    // A vault that locked meanwhile is not put back in memory
    // A change that changed nothing is not counted as one: a sync that raced it need not be thrown away
    if (undo.isNotEmpty && identical(_session, session)) _changed(stamped);
    await store.flush();
  }

  /// Called before each list [saveChanged] writes, with the list's name. Tests make it throw to see what a failed save leaves behind.
  Future<void> Function(String kind)? beforeWrite;

  /// Keeps the order of the logins the person chose in this browser: the ids given first, in their order, then the others as they were.
  Future<void> saveLoginOrder(List<String> ids) => _locked(() async {
    final session = requireSession();
    final held = {for (final login in _lists.logins) login.id};
    final next = <String>{
      for (final id in ids)
        if (held.contains(id)) id,
    }.toList();
    await vault.saveEncryptedValue(keyExtensionLoginOrder, next, session);
    _loginOrder = next;
    _revision++;
    await store.flush();
  });

  /// A login's place in the list: where the person put it, else after those they placed, as the vault lists it.
  int _loginPlace(String id, int index) {
    final at = _loginOrder.indexOf(id);
    return at >= 0 ? at : _loginOrder.length + index;
  }

  Future<void> _saveLogins(List<Login> Function(List<Login> held) build) => _locked(() async {
    final session = requireSession();
    final stamped = stampChanged(build(_lists.logins), _lists.logins, now: nowMs);
    await vault.saveLogins(stamped, session);
    if (identical(_session, session)) _changed(_with(logins: stamped));
    await store.flush();
  });

  /// Keeps [next] as the vault's passkeys, each changed one stamped so a sync carries it (docs/plans/add-passkeys.md).
  Future<void> savePasskeys(List<Passkey> next) => updatePasskeys((_) => next);

  /// [savePasskeys] with the new list worked out by [build] from the passkeys the vault holds when the write has the lock.
  Future<void> updatePasskeys(List<Passkey> Function(List<Passkey> held) build) => _locked(() async {
    final session = requireSession();
    final stamped = stampChanged(build(_lists.passkeys), _lists.passkeys, now: nowMs);
    await vault.savePasskeys(stamped, session);
    if (!identical(_session, session)) return;
    _changed(
      Lists(
        accounts: _lists.accounts,
        backupServices: _lists.backupServices,
        keys: _lists.keys,
        notes: _lists.notes,
        passkeys: stamped,
        keyAccounts: _lists.keyAccounts,
        contacts: _lists.contacts,
        logins: _lists.logins,
        cards: _lists.cards,
        identities: _lists.identities,
        files: _lists.files,
        settings: _lists.settings,
      ),
    );
    await store.flush();
  });

  /// Takes what a sync merged: every kind, each saved only when it changed, and not counted as a change made here. When [ifRevision]
  /// is given and a change made here has been counted since (a save that had the lock first), nothing is taken and the answer is
  /// false: what the sync read is out of date, and the next run merges the change in.
  Future<bool> applySynced(Lists next, {int? ifRevision}) => _locked(() async {
    if (ifRevision != null && ifRevision != _revision) return false;
    final session = requireSession();
    await _writeLists(next, session);
    return true;
  });

  /// Takes the lists [build] makes from the ones the vault holds when the write has the lock, as [applySynced] takes a sync's (leaving
  /// a space takes its entries away this way).
  Future<void> applyReshaped(Lists Function(Lists held) build) => _locked(() async {
    final session = requireSession();
    await _writeLists(build(_lists), session);
    // Counted as a change made here, inside the lock, so a sync that read the lists before it is thrown away
    if (identical(_session, session)) _revision++;
  });

  /// The body of [applySynced], for what already has the lock.
  Future<void> _writeLists(Lists held, VaultSession session) async {
    final next = _keepingSettings(held);
    bool changed(List<VaultEntry<Object?>> a, List<VaultEntry<Object?>> b) =>
        canonical([for (final e in a) e.toJson()]) != canonical([for (final e in b) e.toJson()]);
    final now = _lists;
    if (changed(next.accounts, now.accounts)) await vault.saveAccounts(next.accounts, session);
    if (changed(next.backupServices, now.backupServices)) await vault.saveBackupServices(next.backupServices, session);
    if (changed(next.keys, now.keys)) await vault.saveKeys(next.keys, session);
    if (changed(next.notes, now.notes)) await vault.saveNotes(next.notes, session);
    if (changed(next.passkeys, now.passkeys)) await vault.savePasskeys(next.passkeys, session);
    if (changed(next.keyAccounts, now.keyAccounts)) await vault.saveKeyAccounts(next.keyAccounts, session);
    if (changed(next.contacts, now.contacts)) await vault.saveContacts(next.contacts, session);
    if (changed(next.logins, now.logins)) await vault.saveLogins(next.logins, session);
    if (changed(next.cards, now.cards)) await vault.saveCards(next.cards, session);
    if (changed(next.identities, now.identities)) await vault.saveIdentities(next.identities, session);
    if (changed(next.files, now.files)) await vault.saveFiles(next.files, session);
    if (changed(next.settings, now.settings)) {
      await vault.saveEncryptedValue(keyExtensionReportSettings, [for (final item in next.settings) item.toJson()], session);
    }
    // A vault that locked meanwhile is not put back in memory
    if (identical(_session, session)) {
      _lists = next;
      _healthKey = '';
    }
    await store.flush();
  }

  // ─── Codes ────────────────────────────────────────────────────────────

  OtpAccount _account(String id) {
    for (final account in live.accounts) {
      if (account.id == id) return account;
    }
    throw const CoreFailure(CoreFailure.notFound, 'no such code');
  }

  Login _login(String id) {
    for (final login in live.logins) {
      if (login.id == id) return login;
    }
    throw const CoreFailure(CoreFailure.notFound, 'no such login');
  }

  /// The backup codes saved for [account]'s service, or null.
  BackupService? backupFor(OtpAccount account) {
    final name = serviceOf(account);
    if (name.trim().isEmpty) return null;
    for (final service in live.backupServices) {
      if (sameService(name, service.serviceName)) return service;
    }
    return null;
  }

  /// The service an account belongs to: its issuer, else the label's part before ":".
  static String serviceOf(OtpAccount account) {
    if (account.issuer.trim().isNotEmpty) return account.issuer;
    final colon = account.label.indexOf(':');
    return colon > 0 ? account.label.substring(0, colon) : account.label;
  }

  Map<String, Object?> _codeView(OtpAccount account, int order) {
    final loginId = _codeLinks().loginOf[account.id];
    final backup = backupFor(account);
    final links = linkCount(account.id);
    return codeView(
      account,
      order: order,
      loginId: loginId,
      backupCodesLeft: backup?.codes.where((code) => !code.used).length,
      space: spaceNote?.call(account.spaceId, account.id),
      // An item that lends websites is a linked one: only a code with links asks
      lent: links == 0 ? null : lentWebsites(live, account, account: accountOwner?.call()),
      fields: fieldViews(account.fields),
      links: links,
    );
  }

  List<Map<String, Object?>> codes() {
    requireSession();
    return [
      for (final (i, account) in live.accounts.indexed) _codeView(account, i),
      for (final (i, account) in live.keyAccounts.indexed) keyAccountView(account, order: live.accounts.length + i),
    ];
  }

  List<Map<String, Object?>> liveCodes(List<String> ids, int now) {
    requireSession();
    final wanted = ids.toSet();
    return [
      for (final account in live.accounts)
        if (wanted.contains(account.id)) liveCode(account, now),
    ];
  }

  Future<Map<String, Object?>> nextHotp(String id) async {
    final account = _account(id);
    editGuard?.call(account.spaceId, id);
    if (account.kind != OtpType.hotp) throw const CoreFailure(CoreFailure.invalid, 'not a counter code');
    // The counter goes up from what the code holds once the write has the lock, so two presses never write the same number
    OtpAccount? bumped;
    await _saveAccounts((held) => [for (final a in held) a.id == id ? (bumped = a.copyWith(counter: (a.counter ?? 0) + 1)) : a]);
    final done = bumped;
    if (done == null) throw const CoreFailure(CoreFailure.notFound, 'no such code');
    return liveCode(done, nowMs);
  }

  /// What a code link would add, saving nothing: the name it would have, and the saved account that has its secret already (or null).
  Map<String, Object?> previewCode(String link) {
    requireSession();
    final parsed = parseOtpUri(link);
    if (parsed == null || !isValidSecret(normalizeSecret(parsed.secret))) {
      throw const CoreFailure(CoreFailure.notAnOtpauth, 'not a code link');
    }
    Map<String, Object?>? existing;
    for (final (i, held) in live.accounts.indexed) {
      if (held.issuer == parsed.issuer && comparableSecret(held.secret) == comparableSecret(parsed.secret)) {
        existing = _codeView(held, i);
        break;
      }
    }
    return {'issuer': serviceOf(parsed), 'account': parsed.label, 'existing': existing};
  }

  Future<Map<String, Object?>> addCode(String link, String? website, String? linkTo) async {
    requireSession();
    final parsed = parseOtpUri(link);
    if (parsed == null || !isValidSecret(normalizeSecret(parsed.secret))) {
      throw const CoreFailure(CoreFailure.notAnOtpauth, 'not a code link');
    }
    for (final held in live.accounts) {
      if (held.issuer == parsed.issuer && comparableSecret(held.secret) == comparableSecret(parsed.secret)) {
        // The same account is saved already: it isn't added twice, but a login asked to link to it is
        if (linkTo != null) await linkCode(held.id, linkTo);
        throw const CoreFailure(CoreFailure.duplicate, 'this code is saved already');
      }
    }
    final sites = website == null ? null : readSites([website], const [], isSuffix: _readSuffixes()?.isListed);
    final account = parsed.copyWith(id: newUuid(), addedAt: nowMs, websites: sites?.websites ?? keep, uris: sites?.uris ?? keep);
    await _saveAccounts((held) => [...held, account]);
    if (linkTo != null) await linkCode(account.id, linkTo);
    return _codeView(_account(account.id), live.accounts.length - 1);
  }

  /// Which code each login has (`codeOfLogin`: by the login's `accountId`, the code's `linkedLoginId` or a two-way link),
  /// and the first login of each code, worked out once for the lists as they are.
  ({Map<String, String> codeOf, Map<String, String> loginOf}) _codeLinks() {
    final lists = live;
    final owner = accountOwner?.call();
    final held = _codeLinksHeld;
    if (held != null && identical(held.lists, lists) && held.owner == owner) return held.links;
    final ids = {for (final code in lists.accounts) code.id};
    final tying = [
      for (final code in lists.accounts)
        if (code.linkedLoginId != null || code.links.isNotEmpty) code,
    ];
    final codeOf = <String, String>{};
    final loginOf = <String, String>{};
    for (final login in lists.logins) {
      final named = login.accountId;
      final code = named != null && ids.contains(named) ? named : (tying.isEmpty ? null : codeOfLogin(login, tying, account: owner)?.id);
      if (code == null) continue;
      codeOf[login.id] = code;
      loginOf.putIfAbsent(code, () => login.id);
    }
    final links = (codeOf: codeOf, loginOf: loginOf);
    _codeLinksHeld = (lists: lists, owner: owner, links: links);
    return links;
  }

  ({Lists lists, Owner? owner, ({Map<String, String> codeOf, Map<String, String> loginOf}) links})? _codeLinksHeld;

  /// Links the code to a login, or unlinks it; a login holds one code, and a code is linked from one login.
  Future<void> linkCode(String codeId, String? loginId) async {
    requireSession();
    editGuard?.call(_account(codeId).spaceId, codeId);
    if (loginId != null) editGuard?.call(_login(loginId).spaceId, loginId);
    final owner = accountOwner?.call();
    // The logins that have this code now, whichever client tied them, lose it
    final losing = {
      for (final login in _lists.logins)
        if (login.id != loginId && (login.accountId == codeId || codeOfLogin(login, _lists.accounts, account: owner)?.id == codeId))
          login.id,
    };
    // Every login the change touches, the ones it unlinks too, is one the person must be allowed to edit
    for (final login in _lists.logins) {
      if (losing.contains(login.id)) editGuard?.call(login.spaceId, login.id);
    }
    await saveChanged((held) {
      var code = held.accounts.firstWhere((account) => account.id == codeId);
      final logins = <Login>[];
      for (final login in held.logins) {
        if (login.id == loginId) {
          logins.add(login.copyWith(accountId: codeId));
        } else if (losing.contains(login.id)) {
          // `accountId` alone doesn't undo a tie the web vault made, on the code or in both items' links
          final cut = unlinkEntries(code, login, now: nowMs, account: owner);
          code = cut.a as OtpAccount;
          logins.add(cut.b as Login);
        } else {
          logins.add(login);
        }
      }
      return Lists(
        accounts: [for (final account in held.accounts) account.id == codeId ? code : account],
        backupServices: held.backupServices,
        keys: held.keys,
        notes: held.notes,
        passkeys: held.passkeys,
        keyAccounts: held.keyAccounts,
        contacts: held.contacts,
        logins: logins,
        cards: held.cards,
        identities: held.identities,
        files: held.files,
      );
    });
  }

  /// The text of the QR code in an image (a data URL, e.g. a screenshot of the tab), or null when there is none.
  Future<String?> readQr(String imageDataUrl) async {
    final reader = platform.decodeImage;
    if (reader == null) throw const CoreFailure(CoreFailure.unavailable, 'this browser cannot decode images in the background');
    final pixels = await reader(imageDataUrl);
    return pixels == null ? null : readQrCode(pixels);
  }

  // ─── Backup codes ─────────────────────────────────────────────────────

  List<Map<String, Object?>> backupCodes() {
    requireSession();
    return [for (final service in live.backupServices) VaultLinks(this).backupViewOf(service)];
  }

  Future<String> useBackupCode(String serviceId) async {
    requireSession();
    final service = live.backupServices.where((s) => s.id == serviceId).firstOrNull;
    if (service == null) throw const CoreFailure(CoreFailure.notFound, 'no such service');
    editGuard?.call(service.spaceId, service.id);
    // The code taken is the first unused one the service holds once the write has the lock, so two presses never take the same code
    String? taken;
    await _saveServices((held) {
      final current = held.where((s) => s.id == serviceId).firstOrNull;
      if (current == null) throw const CoreFailure(CoreFailure.notFound, 'no such service');
      final index = current.codes.indexWhere((code) => !code.used);
      if (index < 0) throw const CoreFailure(CoreFailure.notFound, 'no backup code left');
      taken = current.codes[index].code;
      final used = current.copyWith(
        codes: [for (final (i, c) in current.codes.indexed) i == index ? c.copyWith(used: true, usedAt: nowMs) : c],
      );
      return [for (final s in held) s.id == serviceId ? used : s];
    });
    final code = taken;
    if (code == null) throw const CoreFailure(CoreFailure.notFound, 'no backup code left');
    return code;
  }

  // ─── Logins ───────────────────────────────────────────────────────────

  // The report's state (vault_reports.dart): what the engine found, until a change makes it stale, and what this session learned.
  ReportResult _report = const ReportResult();
  LoginHealth _health = LoginHealth.empty;
  var _healthKey = '';

  /// What Pwned Passwords said this session, by the SHA-1 of each password, so each is asked once. Never stored.
  final Map<String, int> _leaked = {};

  /// How many passwords the last check couldn't get an answer for.
  int leakFailures = 0;

  /// The lookups of Pwned Passwords in flight, or null: one run at a time, so that two reports don't race on [leakFailures] or ask
  /// for the same prefix twice.
  Future<void>? _leakRun;

  /// This device's dismissals of findings about items it may only read, by login id, merged into the report. Never synced.
  Map<String, Map<String, HealthIgnoreEntry>> _deviceIgnores = {};

  /// The estimator's answer for each login's password, by a digest of what it was worked out from, so it is worked out once: the
  /// report and the rows share it, and a save works out only what changed.
  final Map<String, ({String key, StrengthResult result})> _strengths = {};

  StrengthData? _strengthData;
  ReportLists? _bundledLists;
  ReportLists? _inUseLists;

  Future<List<Map<String, Object?>>> logins() async {
    requireSession();
    final health = await VaultReports(this).health();
    return [
      for (final (i, login) in live.logins.indexed)
        loginView(
          login,
          order: _loginPlace(login.id, i),
          health: health,
          strength: VaultReports(this).strengthOf(login),
          space: spaceNote?.call(login.spaceId, login.id, login: true),
          hidden: _hidden(login),
          fields: fieldViews(login.fields),
          links: linkCount(login.id),
          codeId: _codeLinks().codeOf[login.id],
        ),
    ];
  }

  Map<String, Object?> revealLogin(String id) {
    requireSession();
    final login = _login(id);
    return {'username': login.username ?? '', 'password': login.password ?? ''};
  }

  Future<Map<String, Object?>> saveLogin(String? id, Map<String, Object?> input) async {
    requireSession();
    final name = asString(input['name']).trim();
    final username = asString(input['username']);
    // A password a grant hides is kept as it is (docs/plans/add-spaces.md): the form never held it
    final password = id != null && input['keepPassword'] == true ? (_login(id).password ?? '') : asString(input['password']);
    final isSuffix = _readSuffixes()?.isListed;
    final typed = (input['websites'] as List<Object?>? ?? const []).whereType<String>().toList();
    final websites = <String>[for (final site in typed) ?normaliseWebsite(site, isSuffix: isSuffix)];
    final note = asOptionalString(input['note']);
    final tags = asStrings(input['tags']);
    final fromAutofill = input['fromAutofill'] == true;
    if (name.isEmpty || (username.isEmpty && password.isEmpty)) {
      throw const CoreFailure(CoreFailure.invalid, 'a login needs a name and a username or a password');
    }
    // Websites with a rule each win over the plain hosts when the input has them; the rest of what the login holds there is kept
    final existing = id == null ? null : _login(id);
    // A name of one label and an IPv6 address are held by `uris` alone, so websites that have one are written as rules
    final ruleInput = input['websiteRules'] ?? (typed.any(isOwnAddress) ? rowsOfSites(typed, existing?.rules ?? const []) : null);
    final rules = ruleInput == null ? null : readRules(ruleInput, existing?.rules ?? const [], isSuffix: isSuffix);
    final fields = editFields(existing?.fields ?? const [], input);
    final changed = changedMembers(input);
    final refs = input.containsKey('links') ? parseRefs(input['links']) : null;
    final Login saved;
    if (id == null) {
      final now = nowMs;
      final Websites sites = rules == null ? (websites: websites.isEmpty ? null : websites, uris: null) : websitesOf(rules);
      saved = Login(
        id: newUuid(),
        name: name,
        username: username.isEmpty ? null : username,
        password: password.isEmpty ? null : password,
        websites: sites.websites,
        uris: sites.uris,
        fields: fields,
        note: note == null || note.isEmpty ? null : note,
        tags: tags == null || tags.isEmpty ? null : tags,
        passwordChangedAt: password.isEmpty ? null : now,
        addedAt: now,
        source: fromAutofill ? Login.fromAutofill : null,
      );
      await _saveLogins((held) => [...held, saved]);
    } else {
      final current = _login(id);
      editGuard?.call(current.spaceId, id);
      // The edit is made on the login the write holds, so what another write changed meanwhile (a link, a code, a field, a password or a
      // website a sync brought) is not put back by the copy read above. What the form sends back as it was given changed nothing, and is
      // decided against the copy the form was built from: the password, the website rules and the plain websites then stay the held
      // login's, byte for byte, and only what the person changed is written
      final passwordChanged = input['keepPassword'] != true && changed('password') && password != (current.password ?? '');
      final websitesChanged =
          (changed('websites') || changed('websiteRules')) &&
          (rules != null ? !sameRules(rules, current.rules) : jsonEncode(websites) != jsonEncode(current.websites ?? const <String>[]));
      Login edit(Login held) {
        final heldPassword = passwordChanged ? password : (held.password ?? '');
        final heldFields = editFields(held.fields, input);
        Object? hosts = keep;
        Object? uris = keep;
        if (websitesChanged) {
          if (rules != null) {
            final sites = websitesOf(readRules(ruleInput, held.rules, isSuffix: isSuffix));
            hosts = sites.websites ?? unset;
            uris = sites.uris ?? unset;
          } else {
            hosts = websites.isEmpty ? unset : websites;
          }
        }
        final next = held.copyWith(
          name: changed('name') ? name : null,
          username: !changed('username') ? keep : (username.isEmpty ? unset : username),
          websites: hosts,
          uris: uris,
          note: !changed('note') ? keep : (note == null || note.isEmpty ? unset : note),
          tags: !changed('tags') || tags == null ? keep : (tags.isEmpty ? unset : tags),
          fields: identical(heldFields, held.fields) ? null : heldFields,
        );
        // A changed password keeps the one it replaces among the previous passwords
        return next.withPassword(heldPassword.isEmpty ? null : heldPassword, nowMs);
      }

      // Looked at once now, so a bad input is refused before anything is written
      saved = edit(current);
      await _saveLogins((held) {
        // Deleted, or moved to the Trash, while the write waited: there is nothing to save
        if (!held.any((login) => login.id == id && !login.isTrashed)) throw const CoreFailure(CoreFailure.notFound, 'no such login');
        return [for (final login in held) login.id == id ? edit(login) : login];
      });
      // The request is taken back in the background: the save does not wait for a server, and the hook never fails it
      final hook = loginEdited;
      if (passwordChanged && hook != null) unawaited(hook(current, saved).catchError((Object _) {}));
    }
    // A login that holds a generated password now holds it for good: it is no longer "recently generated"
    if (password.isNotEmpty && _generated.any((item) => !item.isUsername && item.password == password)) {
      await _locked(() async {
        final session = requireSession();
        final next = [
          for (final item in _generated)
            if (item.isUsername || item.password != password) item,
        ];
        await vault.saveGenerated(next, session);
        _generated = next;
        await store.flush();
      });
    }
    final failures = refs == null
        ? const <String>[]
        : await VaultLinks(this).setLinksOf('login', saved.id, VaultLinks(this).rebaseLinks('login', saved.id, refs, input['linksBase']));
    final index = live.logins.indexWhere((login) => login.id == saved.id);
    // Deleted since the write: the person is told so, not handed a view of nothing
    if (index < 0) throw const CoreFailure(CoreFailure.notFound, 'no such login');
    final stored = live.logins[index];
    return {
      ...loginView(
        stored,
        order: _loginPlace(saved.id, index),
        health: await VaultReports(this).health(),
        strength: VaultReports(this).strengthOf(stored),
        space: spaceNote?.call(stored.spaceId, stored.id, login: true),
        hidden: _hidden(stored),
        fields: fieldViews(stored.fields),
        links: linkCount(stored.id),
        codeId: _codeLinks().codeOf[stored.id],
      ),
      if (failures.isNotEmpty) 'linkFailures': failures,
    };
  }

  /// Moves a login to the Trash, where it stays 30 days (vault_trash.dart): what Delete does.
  Future<void> deleteLogin(String id) => trashEntry(TrashKind.login, id);

  // ─── Recently generated passwords ─────────────────────────────────────

  /// The passwords and usernames the generator made that no saved login holds, newest first, as `GeneratedPassword` in
  /// src/shared/api.ts. (They are kept oldest first, each new one added at the end.)
  List<Map<String, Object?>> recentPasswords() {
    requireSession();
    return [
      for (final item in _generated.reversed)
        {'value': item.password, 'at': item.at, 'site': ?item.site, if (item.isUsername) 'kind': 'username', 'via': ?item.via},
    ];
  }

  /// Keeps a generated password or username (kept for [generatedPasswordDays] days, usernames [generatedUsernameDays], never synced
  /// or exported).
  Future<void> addRecentPassword(Map<String, Object?> password) async {
    requireSession();
    final value = asString(password['value']);
    if (value.isEmpty) throw const CoreFailure(CoreFailure.invalid, 'no password');
    final site = asOptionalString(password['site']);
    final at = asInt(password['at']) ?? nowMs;
    final kind = password['kind'] == 'username' ? GeneratedKind.username : GeneratedKind.password;
    await _locked(() async {
      final session = requireSession();
      // The record this one replaces: an alias filled after it was made keeps the service that made it
      final before = _generated.where((item) => item.password == value && item.kind == kind).firstOrNull;
      final via = asOptionalString(password['via']) ?? before?.via;
      final next = withGenerated(_generated, GeneratedPassword(password: value, site: site ?? before?.site, at: at, kind: kind, via: via));
      await vault.saveGenerated(next, session);
      _generated = next;
      await store.flush();
    });
  }

  // ─── Username generator ───────────────────────────────────────────────

  /// The username generator's settings of the open vault (kept encrypted in it, on this device only), the defaults when there are
  /// none or a stored value won't open.
  Future<UsernameSettings> usernameSettings() async {
    final session = requireSession();
    return vault
        .loadUsernameSettings(session)
        .then<UsernameSettings>((settings) => settings, onError: (Object _) => const UsernameSettings());
  }

  /// Keeps [settings], the whole value.
  Future<void> saveUsernameSettings(UsernameSettings settings) => _locked(() async {
    final session = requireSession();
    await vault.saveUsernameSettings(settings, session);
    await store.flush();
  });

  /// The renames written down and not yet done with (`keyExtensionPendingRenames`), old id to new.
  Future<Map<String, String>> pendingRenames() => _idMap(keyExtensionPendingRenames);

  /// The links still to be mended (`keyExtensionPendingLinks`), the id named to the id meant.
  Future<Map<String, String>> pendingLinks() => _idMap(keyExtensionPendingLinks);

  Future<Map<String, String>> _idMap(String key) async {
    final held = await vault.loadEncryptedValue(key, requireSession());
    return {
      if (held is Map<String, Object?>)
        for (final MapEntry(:key, :value) in held.entries)
          if (value is String) key: value,
    };
  }

  /// Writes [ids] down, before the lists that hold the new ids are stored (`keyExtensionPendingRenames`). Each step is kept as
  /// it is: the lists of the last one may never be stored.
  Future<void> expectRenames(Map<String, String> ids) async {
    if (ids.isEmpty) return;
    await _changeIdMap(keyExtensionPendingRenames, (held) => held.addAll(ids));
  }

  /// Forgets the renames of [ids], which are done with.
  Future<void> renamesDone(Iterable<String> ids) async {
    if (ids.isEmpty) return;
    await _changeIdMap(keyExtensionPendingRenames, (held) => ids.forEach(held.remove));
  }

  /// Writes down links to mend: [links], the id named to the id meant.
  Future<void> expectLinks(Map<String, String> links) => _changeIdMap(keyExtensionPendingLinks, (held) => held.addAll(links));

  /// The links still to be mended follow the ids [renames] gives (old to new): one to an entry renamed since is meant for its new id.
  Future<void> followLinks(Map<String, String> renames) => _changeIdMap(keyExtensionPendingLinks, (held) {
    for (final MapEntry(:key, :value) in held.entries.toList()) {
      held[key] = renames[value] ?? value;
    }
    held.removeWhere((named, meant) => named == meant);
  });

  /// Forgets the links of [named], which nothing names now.
  Future<void> linksMended(Iterable<String> named) => _changeIdMap(keyExtensionPendingLinks, (held) => named.forEach(held.remove));

  Future<void> _changeIdMap(String key, void Function(Map<String, String> held) change) => _locked(() async {
    final session = requireSession();
    final held = await _idMap(key);
    final next = {...held};
    change(next);
    if (next.length == held.length && next.entries.every((entry) => held[entry.key] == entry.value)) return;
    if (next.isEmpty) {
      vault.removeEncryptedValue(key);
    } else {
      await vault.saveEncryptedValue(key, next, session);
    }
    await store.flush();
  });

  /// Moves what this browser keeps by entry id, besides the entries, to the ids [ids] maps to: the picks of "Always suggest
  /// here", the order of the logins and this device's dismissals, with the ids a `reused` one says its group had.
  Future<void> renameKept(Map<String, String> ids) => _locked(() async {
    final session = requireSession();
    String to(String id) => ids[id] ?? id;
    // Two entries joined under one id keep what was kept of the one that had it
    List<String> renamed(List<String> held) => [
      for (final id in held)
        if (!held.contains(ids[id])) to(id),
    ];
    if (_picks.values.any((picked) => picked.any(ids.containsKey))) {
      final next = {for (final MapEntry(:key, :value) in _picks.entries) key: renamed(value)};
      await vault.saveEncryptedValue(keyExtensionPicks, next, session);
      _picks = next;
    }
    if (_loginOrder.any(ids.containsKey)) {
      final next = renamed(_loginOrder);
      await vault.saveEncryptedValue(keyExtensionLoginOrder, next, session);
      _loginOrder = next;
    }
    bool namesOne(Map<String, HealthIgnoreEntry> found) => found[FindingKind.reused]?.context.split(',').any(ids.containsKey) ?? false;
    if (_deviceIgnores.keys.any(ids.containsKey) || _deviceIgnores.values.any(namesOne)) {
      // The ids of the group, sorted, each once, as the report engine writes them
      HealthIgnoreEntry group(HealthIgnoreEntry held) =>
          HealthIgnoreEntry(at: held.at, context: ({for (final id in held.context.split(',')) to(id)}.toList()..sort()).join(','));
      _deviceIgnores = {
        for (final MapEntry(:key, :value) in _deviceIgnores.entries)
          if (!_deviceIgnores.containsKey(ids[key]))
            to(key): {
              for (final MapEntry(key: kind, value: ignore) in value.entries)
                kind: kind == FindingKind.reused && namesOne(value) ? group(ignore) : ignore,
            },
      };
      await VaultReports(this)._storeDeviceIgnores(session);
    }
    _revision++;
    await store.flush();
  });

  // ─── "Always suggest here" ────────────────────────────────────────────

  /// Saves the picks [build] makes from the ones held when the write has the lock.
  Future<void> _savePicks(Map<String, List<String>> Function(Map<String, List<String>> held) build) => _locked(() async {
    final session = requireSession();
    final next = build(_picks);
    await vault.saveEncryptedValue(keyExtensionPicks, next, session);
    _picks = next;
    await store.flush();
  });

  String _pickHost(String host) {
    final name = host.trim().toLowerCase();
    if (name.isEmpty || name.length > 253) throw const CoreFailure(CoreFailure.invalid, 'no host');
    return name;
  }

  /// Remembers that [itemId] (a login or a code) was picked on [host]. Sealed with the vault; a locked core has none.
  Future<void> rememberPick(String host, String itemId) async {
    requireSession();
    final name = _pickHost(host);
    if (itemId.isEmpty) throw const CoreFailure(CoreFailure.invalid, 'no item');
    final ids = _picks[name] ?? const <String>[];
    if (ids.contains(itemId)) return;
    await _savePicks(
      (held) => {
        ...held,
        name: [...?held[name]?.where((id) => id != itemId), itemId],
      },
    );
  }

  /// The items picked on [host].
  List<String> picks(String host) {
    requireSession();
    return [...?_picks[_pickHost(host)]];
  }

  /// The hosts [itemId] was picked on, sorted.
  List<String> pickedHosts(String itemId) {
    requireSession();
    return [
      for (final MapEntry(:key, :value) in _picks.entries)
        if (value.contains(itemId)) key,
    ]..sort();
  }

  Future<void> forgetPick(String host, String itemId) async {
    requireSession();
    final name = _pickHost(host);
    final ids = _picks[name];
    if (ids == null || !ids.contains(itemId)) return;
    await _savePicks((held) {
      final left = [
        for (final id in held[name] ?? const <String>[])
          if (id != itemId) id,
      ];
      return {
        for (final MapEntry(:key, :value) in held.entries)
          if (key != name) key: value else if (left.isNotEmpty) key: left,
      };
    });
  }

  // ─── Excluded sites ───────────────────────────────────────────────────

  /// The sites excluded by name, each with what is left out there, sorted by host: `[{host, kinds}]` (`SiteExclusion` in src/shared/fill-api.ts).
  List<Map<String, Object?>> siteExclusions() {
    requireSession();
    return [
      for (final host in _exclusions.keys.toList()..sort())
        {
          'host': host,
          'kinds': [..._exclusions[host]!],
        },
    ];
  }

  /// Turns [kind] on or off for [host]; a host with no kind left is forgotten. Sealed with the vault.
  Future<void> setSiteExclusion(String host, String kind, bool on) async {
    requireSession();
    final name = _pickHost(host);
    if (!exclusionKinds.contains(kind)) throw const CoreFailure(CoreFailure.invalid, 'no such kind');
    await _locked(() async {
      final session = requireSession();
      final kinds = {...?_exclusions[name]};
      if (on ? !kinds.add(kind) : !kinds.remove(kind)) return;
      final next = {..._exclusions};
      if (kinds.isEmpty) {
        next.remove(name);
      } else {
        next[name] = [
          for (final each in exclusionKinds)
            if (kinds.contains(each)) each,
        ];
      }
      await vault.saveEncryptedValue(keyExtensionExclusions, next, session);
      _exclusions = next;
      await store.flush();
    });
  }

  // ─── Settings ─────────────────────────────────────────────────────────

  Map<String, Object?> settings() => {..._settings};

  Future<Map<String, Object?>> saveSettings(Map<String, Object?> change) async {
    requireSession();
    return _locked(() async {
      final session = requireSession();
      _settings = readSettings(change, _settings);
      await vault.saveEncryptedValue(keyExtensionSettings, _settings, session);
      await store.flush();
      return {..._settings};
    });
  }

  /// The setting [name] as the vault holds it, read at the time of the call.
  Object? setting(String name) => _settings[name];
}

/// The wrong passwords typed since the vault last opened, and when the last one was (`UnlockFailures` in the app).
class UnlockCount {
  const UnlockCount({this.count = 0, this.last});

  /// What [raw] holds; none for anything that isn't a count.
  factory UnlockCount.parse(String? raw) {
    if (raw == null) return const UnlockCount();
    try {
      final json = jsonDecode(raw);
      if (json is! Map<String, Object?>) return const UnlockCount();
      final count = asInt(json['count']) ?? 0;
      return UnlockCount(count: count < 0 ? 0 : count, last: asInt(json['last']));
    } on FormatException {
      return const UnlockCount();
    }
  }

  final int count;

  /// Epoch ms of the last wrong password.
  final int? last;

  Map<String, Object?> toJson() => {'count': count, 'last': ?last};
}
