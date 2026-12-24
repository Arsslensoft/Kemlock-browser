// Import and export in the browser (the transfer page's side of the core): a file or QR images opened, previewed and merged into the
// vault exactly as the app's import does (Klavidor-core's import_merge.dart), and the vault's items written as a file the page
// downloads or as QR codes it draws. The formats, the readers and the merge are Klavidor-core's; this holds what a page can't: the
// opened file between its steps (a token names it), the vault's lists to merge into, and the password check an export asks for.
//
// What reaches the page is what it shows (names, counts, reasons); a file's items stay here until they are merged. An export's
// text goes to the page, which is the extension's own, and nowhere else.
import 'dart:convert';
import 'dart:typed_data';

import 'package:kemlock_core/core/ids.dart';
import 'package:kemlock_core/core/time.dart';
import 'package:kemlock_core/crypto/account/encoding.dart' show wipe;
import 'package:kemlock_core/crypto/aes_gcm.dart' show AesGcmAuthError;
import 'package:kemlock_core/crypto/attachment_core.dart' show kma1Length;
import 'package:kemlock_core/crypto/keys/keys.dart' as crypto;
import 'package:kemlock_core/features/contacts/contact_key_info.dart';
import 'package:kemlock_core/features/duplicates/duplicate_sites.dart' show siteResolver;
import 'package:kemlock_core/features/export/bitwarden_json_export.dart';
import 'package:kemlock_core/features/export/credential_export_plan.dart';
import 'package:kemlock_core/features/export/csv_export.dart';
import 'package:kemlock_core/features/export/export_scope.dart';
import 'package:kemlock_core/features/import/formats/cxf_writer.dart';
import 'package:kemlock_core/features/import/formats/google_migration.dart';
import 'package:kemlock_core/features/import/formats/keepass/kdbx_container.dart' show AesKdf, Argon2Kdf;
import 'package:kemlock_core/features/import/formats/keepass/keepass_import.dart';
import 'package:kemlock_core/features/import/import_destinations.dart';
import 'package:kemlock_core/features/import/import_file.dart';
import 'package:kemlock_core/features/import/import_merge.dart';
import 'package:kemlock_core/features/import/importers.dart' show ImportSource;
import 'package:kemlock_core/features/import/password_managers.dart' show csvColumnsOf;
import 'package:kemlock_core/features/keys/key_bridge.dart' show combinedPgpKey, keyIdentity;
import 'package:kemlock_core/features/sync/sync_merge.dart' show Lists, stampChanged;
import 'package:kemlock_core/models/backup_service.dart';
import 'package:kemlock_core/models/contact.dart';
import 'package:kemlock_core/models/identity.dart';
import 'package:kemlock_core/models/item_history.dart' show withoutHistory;
import 'package:kemlock_core/models/json.dart' show unset;
import 'package:kemlock_core/models/key_account.dart';
import 'package:kemlock_core/models/login.dart';
import 'package:kemlock_core/models/otp_account.dart';
import 'package:kemlock_core/models/passkey.dart';
import 'package:kemlock_core/models/payment_card.dart';
import 'package:kemlock_core/models/secure_note.dart';
import 'package:kemlock_core/models/trash.dart' show Trashable, TrashableItem;
import 'package:kemlock_core/models/vault_entry.dart' show VaultEntry;
import 'package:kemlock_core/models/vault_file.dart';
import 'package:kemlock_core/models/vault_key.dart';
import 'package:kemlock_core/vault/attachment_blob_store.dart';
import 'package:kemlock_core/vault/export_archive.dart';
import 'package:kemlock_core/vault/export_files.dart';
import 'package:kemlock_core/vault/qr_transfer.dart';
import 'package:kemlock_core/vault/vault_export.dart';

import 'account/kit_pieces.dart';
import 'failure.dart';
import 'qr.dart';
import 'vault_service.dart';

/// The most a file to import may be, as base64 text: 40 MiB of file, which is under the 64 MiB a message may be in Chrome.
const maxImportFile = 54 * 1024 * 1024;

/// The most names a preview lists of each kind.
const _sampleSize = 5;

/// The most fields a CSV mapping names, and the highest column index it may point to.
const maxMappedFields = 64;
const maxMappedColumn = 4096;

/// The most skipped items a preview lists by name.
const _skipListSize = 50;

/// An export password's least length, as the app asks.
const minExportPassword = 8;

/// The most plain bytes of files an export that includes them holds: its archive goes to the page as base64 in one message, and
/// what a page may read back as an import is `maxImportFile`, so an export made here opens here.
const maxExportFileBytes = 38 * 1024 * 1024;

/// What an opened file is held as between its steps.
class _Opened {
  _Opened({
    required this.format,
    required this.encrypted,
    this.text,
    this.detected,
    this.qrTexts,
    this.exporter,
    this.archiveFiles = 0,
    this.keepass,
    this.archive,
    this.leftOut = const [],
  }) : isKeepass = keepass != null;

  /// The files of another manager's archive that no reader takes, which the preview lists as left out.
  final List<String> leftOut;

  /// The format's name for the page: `kemlock`, `google`, `aegis`, `twoFas`, `bitwarden`, `uris`, `cxf`, `csv`, `onePassword`, `lastPass`, `dashlane`, `protonPass`, `enpass`,
  /// `genericCsv`, `keepass`, or a QR transfer.
  final String format;
  final bool encrypted;

  /// The file's text, until it has opened (a wrong password leaves it for another try).
  String? text;
  final DetectedImport? detected;

  /// A KeePass database (or its XML export), until it has opened: its bytes stay here, not on the page.
  Uint8List? keepass;

  /// Whether the file is KeePass's (which [keepass] is, until it has opened).
  final bool isKeepass;

  /// The text of each QR code, for images.
  final List<String>? qrTexts;
  final String? exporter;

  /// The attached files an archive holds.
  final int archiveFiles;

  /// The archive the file came in, whose files go into this browser's store when its notes and File items are merged.
  final ExportArchive? archive;

  /// What it holds, once it has opened.
  ImportPreview? preview;

  /// Another app's export, whose backup services a replace leaves alone: not Klavidor's own file, and of the QR codes only links and Google's
  /// (Klavidor's transfer carries its backup services, as the app's QR import treats it).
  bool get foreign => isKeepass || (qrTexts != null ? format == 'qr' : (detected?.foreign ?? false));
  bool get cxf => detected?.source == ImportSource.cxf;
}

/// What an import would add to the vault, by kind, after the person's choices.
class _Merged {
  const _Merged({
    required this.accounts,
    required this.services,
    required this.newAccounts,
    required this.newServices,
    required this.passkeys,
    required this.keys,
    required this.notes,
    required this.keyAccounts,
    required this.contacts,
    required this.logins,
    required this.cards,
    required this.identities,
    required this.files,
    required this.held,
  });

  /// The vault's accounts and services after the import (merge keeps its own and adds; replace takes the import's).
  final List<OtpAccount> accounts;
  final List<BackupService> services;
  final int newAccounts;
  final int newServices;

  /// What each other kind adds (the keys also those to combine with a copy the vault holds).
  final List<Passkey> passkeys;
  final List<VaultKey> keys;
  final List<SecureNote> notes;
  final List<KeyAccount> keyAccounts;
  final List<Contact> contacts;
  final List<Login> logins;
  final List<PaymentCard> cards;
  final List<Identity> identities;

  /// The File items it adds, each with its file in the archive the file came in.
  final List<VaultFile> files;

  /// What the file held for the vault, by kind.
  final Map<String, int> held;

  Map<String, int> get adding => {
    'codes': newAccounts,
    'backupServices': newServices,
    'logins': logins.length,
    'notes': notes.length,
    'passkeys': passkeys.length,
    'keys': keys.length,
    'cards': cards.length,
    'identities': identities.length,
    'contacts': contacts.length,
    'keyAccounts': keyAccounts.length,
  };

  int get total => adding.values.fold(files.length, (sum, count) => sum + count);
}

Map<String, int> _held(ImportPreview preview) => {
  'codes': preview.accounts.length,
  'backupServices': preview.backupServices.length,
  'logins': preview.logins.length,
  'notes': preview.notes.length,
  'passkeys': preview.passkeys.length,
  'keys': preview.keys.length,
  'cards': preview.cards.length,
  'identities': preview.identities.length,
  'contacts': preview.contacts.length,
  'keyAccounts': preview.keyAccounts.length,
};

/// An import's problem as the word the page reads: `importBadPassword`, `importUnsupported`, …
CoreFailure _failure(ImportReadError error) {
  final name = error.problem.name;
  return CoreFailure('import${name[0].toUpperCase()}${name.substring(1)}');
}

/// A KeePass file's problem as the word the page reads: `importKdbxCipher`, … (a wrong password or key file is `importKdbxWrongCredentials`).
CoreFailure _kdbxFailure(KdbxException error) => switch (error.problem) {
  KdbxProblem.unsupported => const CoreFailure('importUnsupported'),
  KdbxProblem.empty => const CoreFailure('importEmpty'),
  KdbxProblem.corrupt => const CoreFailure('importCorrupt'),
  KdbxProblem.tooLarge => const CoreFailure('importTooLarge'),
  final problem => CoreFailure('importKdbx${problem.name[0].toUpperCase()}${problem.name.substring(1)}'),
};

/// The most memory (KiB) a KeePass database's Argon2 may ask for here: 256 MiB, a quarter of what the app reads.
const _kdfMemoryKiB = 256 * 1024;

/// The most work (memory in KiB times passes) a database's Argon2 may ask for here: about 1 GiB of memory passes.
const _kdfWork = 1024 * 1024;

/// The most AES-KDF rounds a KeePass database may ask for on one browser thread (well above KeePass's 600,000 default).
const _kdfAesRounds = 10 * 1000 * 1000;

/// Runs a KeePass key derivation as the core does everywhere, after checking it fits what the browser can do on one thread (a refusal
/// comes as a failed future, never thrown at the call).
Future<Uint8List> runBoundedKdf(Uint8List key, KdbxKdf kdf) async {
  if (kdf is Argon2Kdf &&
      (kdf.memoryKiB <= 0 || kdf.iterations <= 0 || kdf.memoryKiB > _kdfMemoryKiB || kdf.iterations > _kdfWork ~/ kdf.memoryKiB)) {
    throw const KdbxException(KdbxProblem.tooHeavy, 'browser');
  }
  if (kdf is AesKdf && (kdf.rounds <= 0 || kdf.rounds > _kdfAesRounds)) {
    throw const KdbxException(KdbxProblem.tooHeavy, 'browser');
  }
  return runKdfInBackground(key, kdf);
}

/// [lists] with no item's earlier versions (`history`): what leaves the vault in the clear holds what the items are now, not the secrets
/// they had before. The encrypted export, which only its owner opens, keeps them (kemlock-core docs/item-history.md).
Lists _withoutHistory(Lists lists) => Lists(
  accounts: lists.accounts,
  backupServices: lists.backupServices,
  keys: lists.keys,
  notes: [for (final item in lists.notes) withoutHistory(item)],
  passkeys: lists.passkeys,
  keyAccounts: lists.keyAccounts,
  contacts: [for (final item in lists.contacts) withoutHistory(item)],
  logins: [for (final item in lists.logins) withoutHistory(item)],
  cards: [for (final item in lists.cards) withoutHistory(item)],
  identities: [for (final item in lists.identities) withoutHistory(item)],
  files: [for (final item in lists.files) withoutHistory(item)],
  settings: lists.settings,
);

/// The browser's import and export.
class TransferService {
  TransferService(this.vault);

  final VaultService vault;

  /// A file of an item as an archive holds it (sealed under its key), from this browser's store, or fetched from where the vault
  /// syncs it; null when it can't be had (item_files.dart).
  Future<Uint8List?> Function(VaultEntry<Object?> entry, NoteAttachment file)? sealedFile;

  /// Deletes this browser's files that nothing names (item_files.dart), which an import that kept fewer notes than it stored can leave.
  Future<void> Function()? sweepFiles;

  /// Keeps [ids] out of a sweep, and lets them go to it again (item_files.dart): the files an import stores wait for the write that names them.
  void Function(Iterable<String> ids)? keepFiles;
  void Function(Iterable<String> ids)? releaseFiles;

  /// This browser's store of sealed files, which an imported archive's files go into.
  late final BlobAttachmentStore _files = BlobAttachmentStore(vault.platform.fileBlobs);

  /// The files opened and not yet merged or cancelled; a lock drops them.
  final _opened = <String, _Opened>{};

  /// The methods the TypeScript `CoreApi` has for this, by name.
  static const methods = {
    'transferOpen',
    'transferOpenQr',
    'transferPreview',
    'transferPreviewKit',
    'transferPlan',
    'transferApply',
    'transferCancel',
    'transferExportInfo',
    'transferExport',
    'transferExportQr',
  };

  /// Forgets every file opened: the vault locked or went.
  void forget() => _opened.clear();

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

  /// The column mapping of a CSV (field name to the index of its column), or null for the guess.
  Map<String, int>? _mapping(List<Object?> args, int at) {
    final given = at < args.length ? args[at] : null;
    if (given == null) return null;
    if (given is! Map<Object?, Object?> || given.length > maxMappedFields) {
      throw CoreFailure(CoreFailure.invalid, 'argument ${at + 1} is not a column mapping');
    }
    final mapping = <String, int>{};
    for (final MapEntry(:key, value: column) in given.entries) {
      if (key is! String || column is! num || column != column.toInt() || column < 0 || column > maxMappedColumn) {
        throw CoreFailure(CoreFailure.invalid, 'argument ${at + 1} is not a column mapping');
      }
      mapping[key] = column.toInt();
    }
    return mapping;
  }

  Map<String, Object?> _options(List<Object?> args, int at) {
    final value = at < args.length ? args[at] : null;
    if (value == null) return const {};
    if (value is! Map || value.keys.any((key) => key is! String)) {
      throw CoreFailure(CoreFailure.invalid, 'argument ${at + 1} is not an object');
    }
    return value.cast<String, Object?>();
  }

  /// Answers [method] with [args]; the result is JSON.
  Future<Object?> call(String method, List<Object?> args) async {
    switch (method) {
      case 'transferOpen':
        return openFile(_string(args, 0));
      case 'transferOpenQr':
        final images = args.isNotEmpty && args[0] is List<Object?> ? (args[0]! as List<Object?>).whereType<String>().toList() : <String>[];
        return openQr(images);
      case 'transferPreview':
        // Argument 3 is a generic CSV's column mapping, argument 4 a KeePass database's key file (base64), argument 5 whether its
        // password is the empty one.
        return preview(
          _string(args, 0),
          _optionalString(args, 1),
          mapping: _mapping(args, 2),
          keyFile: _optionalString(args, 3),
          emptyPassword: args.length > 4 && args[4] == true,
        );
      case 'transferPreviewKit':
        final pieces = args.length > 1 ? args[1] : null;
        if (pieces is! List<Object?> || pieces.length > maxPieces || pieces.any((piece) => piece is! String)) {
          throw const CoreFailure(CoreFailure.invalid, 'argument 2 is not a list of pieces');
        }
        return previewWithKit(_string(args, 0), pieces.cast<String>());
      case 'transferPlan':
        return plan(_string(args, 0), _options(args, 1));
      case 'transferApply':
        return apply(_string(args, 0), _options(args, 1));
      case 'transferCancel':
        _opened.remove(_string(args, 0));
        return null;
      case 'transferExportInfo':
        return exportInfo();
      case 'transferExport':
        return export(_options(args, 0));
      case 'transferExportQr':
        return exportQr(_options(args, 0));
    }
    throw CoreFailure(CoreFailure.invalid, 'no such method: $method');
  }

  // ─── Import ───────────────────────────────────────────────────────────

  _Opened _get(String token) => _opened[token] ?? (throw const CoreFailure(CoreFailure.notFound, 'no such file is open'));

  String _keep(_Opened opened) {
    // One file at a time: opening another drops the last
    _opened.clear();
    final token = newUuid();
    _opened[token] = opened;
    return token;
  }

  Map<String, Object?> _opening(String token, _Opened opened) => {
    'token': token,
    'format': opened.format,
    'encrypted': opened.encrypted,
    'exporter': ?opened.exporter,
    'archiveFiles': opened.archiveFiles,
    // A CSV no known manager wrote: the page asks which column is which, starting from the guess
    if (opened.detected?.source == ImportSource.genericCsv && opened.text != null) 'columns': _columns(opened.text!),
  };

  Map<String, Object?> _columns(String text) {
    final columns = csvColumnsOf(text);
    return {'header': columns.header, 'suggested': columns.suggested};
  }

  /// A file's [data] (base64) opened as far as telling what it is, without its password.
  Map<String, Object?> openFile(String data) {
    vault.requireSession();
    if (data.length > maxImportFile) throw const CoreFailure('importTooLarge');
    final Uint8List bytes;
    try {
      bytes = base64.decode(data);
    } on FormatException {
      throw const CoreFailure(CoreFailure.invalid, 'the file is not base64');
    }
    // A KeePass database or XML export is binary or its own XML: told before the readers of the other formats look at it
    if (detectKeePass(bytes) case final kind?) {
      final held = _Opened(format: 'keepass', encrypted: kind == KeePassFormat.kdbx, keepass: bytes);
      return _opening(_keep(held), held);
    }
    try {
      final opened = openImportFile(bytes);
      final detected = detectImport(opened.text, archive: opened.archive != null);
      if (detected == null) throw const ImportReadError(ImportProblem.unsupported);
      final held = _Opened(
        format: detected.foreign ? detected.source!.name : 'kemlock',
        encrypted: detected.encrypted,
        text: opened.text,
        detected: detected,
        exporter: detected.exporter,
        archiveFiles: opened.archive?.files.length ?? 0,
        leftOut: opened.leftOut,
        archive: opened.archive,
      );
      return _opening(_keep(held), held);
    } on ImportReadError catch (error) {
      throw _failure(error);
    }
  }

  /// QR [images] (data URLs), each read for its code: what they hold opened as far as telling what it is.
  Future<Map<String, Object?>> openQr(List<String> images) async {
    vault.requireSession();
    final texts = <String>[];
    var unread = 0;
    for (final image in images) {
      final text = await vault.readQr(image);
      if (text == null) {
        unread++;
      } else if (!texts.contains(text)) {
        texts.add(text);
      }
    }
    final kind = detectQr(texts);
    if (kind == QrKind.none) throw const CoreFailure('importUnsupported');
    final held = _Opened(format: kind == QrKind.links ? 'qr' : 'kemlockQr', encrypted: kind == QrKind.transfer, qrTexts: texts);
    return {..._opening(_keep(held), held), 'codesRead': texts.length, 'imagesUnread': unread};
  }

  /// The file opened with [password] (and, for a KeePass database, [keyFile], the key file's bytes as base64; for a generic CSV, [mapping],
  /// its column mapping; for a KeePass database, [emptyPassword] says its password is the empty one), and what it holds, by kind, with
  /// what it left out.
  Future<Map<String, Object?>> preview(
    String token,
    String? password, {
    Map<String, int>? mapping,
    String? keyFile,
    bool emptyPassword = false,
  }) async {
    vault.requireSession();
    final opened = _get(token);
    final ImportPreview read;
    try {
      final texts = opened.qrTexts;
      final keepass = opened.keepass;
      read = keepass != null
          ? await _readKeePass(keepass, password, keyFile, emptyPassword)
          : texts != null
          ? await readQrImport(texts, password: password, now: vault.nowMs)
          : await readImport(
              opened.text!,
              opened.detected!,
              password: password,
              now: vault.nowMs,
              csvMapping: mapping,
              leftOut: opened.leftOut,
            );
    } on ImportReadError catch (error) {
      throw _failure(error);
    } on KdbxException catch (error) {
      throw _kdbxFailure(error);
    }
    return _previewOf(opened, read);
  }

  /// A KeePass file read as a preview. The browser keeps no file items, so attachments are left out (the preview lists them as skipped).
  /// The key derivation runs on the core's own thread (dart2wasm has no isolates), which is the extension's background context: it is
  /// off every page but it stops everything else there while it runs, so a database asking for more than the browser can give
  /// ([_kdfMemoryKiB], [_kdfWork]) is refused as `tooHeavy` before any of it runs.
  Future<ImportPreview> _readKeePass(Uint8List bytes, String? password, String? keyFile, bool emptyPassword) async {
    Uint8List? key;
    if (keyFile != null && keyFile.isNotEmpty) {
      try {
        key = base64.decode(keyFile);
      } on FormatException {
        throw const CoreFailure(CoreFailure.invalid, 'the key file is not base64');
      }
    }
    try {
      final result = await readKeePass(
        bytes,
        password: password == null || password.isEmpty ? null : password,
        keyFile: key,
        now: vault.nowMs,
        attachments: false,
        runKdf: runBoundedKdf,
        maxArgon2MemoryKiB: _kdfMemoryKiB,
        emptyPassword: emptyPassword,
      );
      return result.toPreview();
    } finally {
      if (key != null) wipe(key);
    }
  }

  /// An encrypted Klavidor export opened with pieces of the Recovery Kit its vault made, instead of the export's password: [pieces] are
  /// what the person typed (two of the account's three), read, put together and checked against the kit the file names, and the key
  /// they rebuild opens the file's wrap and is wiped as soon as it has. A file that holds no kit wrap says `importNoKit`, pieces of
  /// another kit `importKitOtherKit`, a piece with a typo `importKitChecksum`, and pieces that open nothing `importKitWrong`.
  Future<Map<String, Object?>> previewWithKit(String token, List<String> pieces) async {
    vault.requireSession();
    final opened = _get(token);
    final text = opened.text;
    final detected = opened.detected;
    // Only Klavidor's own encrypted file has a kit wrap: another app's export and the QR codes have none
    if (text == null || opened.qrTexts != null || detected == null || detected.foreign || !opened.encrypted) {
      throw const CoreFailure('importNoKit');
    }
    final kit = exportRecoveryKit(text);
    if (kit == null) throw const CoreFailure('importNoKit');
    final Uint8List key;
    try {
      var collected = <KitPiece>[];
      for (final piece in pieces) {
        collected = addPiece(collected, parsePiece(piece));
      }
      // A piece of another kit than the file's
      if (collected.any((piece) => piece.kitId != kit.kitId)) throw const PieceError(PieceProblem.otherKit);
      key = rebuildKey(collected);
    } on PieceError catch (error) {
      final name = error.problem.name;
      throw CoreFailure('importKit${name[0].toUpperCase()}${name.substring(1)}');
    }
    final ImportPreview read;
    try {
      read = ImportPreview.of(await importVaultWithRecoveryKey(text, key));
    } on AesGcmAuthError {
      // The pieces are of the right kit and open nothing: a kit the file was not made with, or a file changed since
      throw const CoreFailure('importKitWrong');
    } on ExportFileError {
      throw const CoreFailure('importNoKit');
    } on FormatException {
      throw const CoreFailure('importCorrupt');
    } finally {
      // The kit's key is wiped as soon as the file has opened with it, or failed to
      wipe(key);
    }
    return _previewOf(opened, read);
  }

  /// What [read], the file [opened] held, shows of it: the preview the page gets, and the items kept here for the merge.
  Map<String, Object?> _previewOf(_Opened opened, ImportPreview read) {
    final personal = _personal(read, opened.archive);
    opened.preview = personal.preview;
    // The text is no longer needed, and a plain file's secrets are not kept longer than they are read
    opened.text = null;
    opened.keepass = null;
    final unitOf = read.unitOf;
    return {
      'format': opened.format,
      'exporter': ?opened.exporter,
      'held': _held(read),
      'skipped': read.skipped,
      'skips': [
        for (final skip in read.skips.take(_skipListSize)) {'title': skip.title, 'reason': skip.reason.name, 'detail': ?skip.detail},
      ],
      'notices': [
        for (final notice in read.notices.take(_skipListSize)) {'title': notice.title, 'reason': notice.reason.name},
      ],
      if (read.cuts != null && read.cuts!.any)
        'cuts': {
          'items': read.cuts!.itemsLeftOut,
          'credentials': read.cuts!.credentialsLeftOut,
          'urls': read.cuts!.urlsLeftOut,
          'collections': read.cuts!.collectionsTooDeep,
          'values': read.cuts!.valuesTooLong,
        },
      'units': [
        for (final unit in read.units)
          {'id': unit.id, 'name': unit.name, 'shared': unit.shared, 'count': unitOf.values.where((id) => id == unit.id).length},
      ],
      'samples': _samples(read),
      // The files its notes and File items name that its archive does not hold: they come in missing
      'attachedFiles': _filesLeftOut(read, opened.archive),
      'spaceItems': personal.spaceItems,
    };
  }

  /// [read] with every item as the person's own (the browser has no destination to give an item of a shared space, which would be
  /// stranded under a space it is not in), and how many items came from a space. A note keeps the files its [archive] holds and no
  /// other, and so does a File item, which comes in only with its file: without an archive no note keeps a file and no File item comes
  /// in, since nothing would hold the bytes.
  ({ImportPreview preview, int spaceItems}) _personal(ImportPreview read, ExportArchive? archive) {
    var spaceItems = 0;
    T own<T>(T item, String? spaceId, T Function() copy) {
      if (spaceId == null) return item;
      if (spaceId.isNotEmpty) spaceItems++;
      return copy();
    }

    bool held(NoteAttachment file) => archive?.files.containsKey(file.id) ?? false;

    SecureNote note(SecureNote item) {
      final kept = [
        for (final file in item.files)
          if (held(file)) file,
      ];
      final same = kept.length == item.files.length;
      // A note with files that are left out is changed even when it is the person's own (an empty id counts for no space)
      return own(item, item.spaceId ?? (same ? null : ''), () => item.copyWith(spaceId: unset, attachments: kept.isEmpty ? unset : kept));
    }

    final preview = ImportPreview(
      accounts: [for (final item in read.accounts) own(item, item.spaceId, () => item.copyWith(spaceId: unset))],
      backupServices: [for (final item in read.backupServices) own(item, item.spaceId, () => item.copyWith(spaceId: unset))],
      skipped: read.skipped,
      passkeys: read.passkeys,
      keys: [for (final item in read.keys) own(item, item.spaceId, () => item.copyWith(spaceId: unset))],
      notes: [for (final item in read.notes) note(item)],
      keyAccounts: read.keyAccounts,
      contacts: read.contacts,
      logins: [for (final item in read.logins) own(item, item.spaceId, () => item.copyWith(spaceId: unset))],
      cards: [for (final item in read.cards) own(item, item.spaceId, () => item.copyWith(spaceId: unset))],
      identities: [for (final item in read.identities) own(item, item.spaceId, () => item.copyWith(spaceId: unset))],
      files: [
        for (final item in read.files)
          if (held(item.file)) own(item, item.spaceId, () => item.copyWith(spaceId: unset)),
      ],
      skips: read.skips,
      notices: read.notices,
      units: read.units,
      unitOf: read.unitOf,
      cuts: read.cuts,
    );
    return (preview: preview, spaceItems: spaceItems);
  }

  /// How many files [read]'s notes and File items name that [archive] doesn't hold.
  int _filesLeftOut(ImportPreview read, ExportArchive? archive) =>
      [...attachedFiles(notes: read.notes, files: read.files)].where((file) => !(archive?.files.containsKey(file.id) ?? false)).length;

  List<Map<String, Object?>> _samples(ImportPreview read) => [
    for (final account in read.accounts.take(_sampleSize))
      {
        'kind': 'code',
        'name': account.issuer.isEmpty ? account.label : account.issuer,
        'detail': account.issuer.isEmpty ? '' : account.label,
      },
    for (final login in read.logins.take(_sampleSize)) {'kind': 'login', 'name': login.name, 'detail': login.username ?? ''},
    for (final service in read.backupServices.take(_sampleSize)) {'kind': 'backupServices', 'name': service.serviceName, 'detail': ''},
    for (final note in read.notes.take(_sampleSize)) {'kind': 'note', 'name': note.title, 'detail': ''},
    for (final passkey in read.passkeys.take(_sampleSize)) {'kind': 'passkey', 'name': passkey.displayName, 'detail': ''},
    for (final key in read.keys.take(_sampleSize)) {'kind': 'key', 'name': key.name, 'detail': ''},
    for (final card in read.cards.take(_sampleSize)) {'kind': 'card', 'name': card.name, 'detail': ''},
    for (final identity in read.identities.take(_sampleSize)) {'kind': 'identity', 'name': identity.name, 'detail': ''},
  ];

  /// [options] for [opened]: a KeePass file only ever adds (it is not a backup of the codes, so it never replaces the vault's).
  Map<String, Object?> _merging(_Opened opened, Map<String, Object?> options) => opened.isKeepass ? {...options, 'mode': 'merge'} : options;

  /// What the file would add to the vault under [options] (`mode`: `merge` or `replace`; `excluded`: the places left out;
  /// `keepChecks`), the app's import merge applied to the open vault's lists, and nothing saved.
  Future<_Merged> _merge(_Opened opened, Map<String, Object?> options) async {
    final preview = opened.preview ?? (throw const CoreFailure(CoreFailure.notFound, 'the file is not read yet'));
    final mode = options['mode'] == 'replace' ? ImportMode.replace : ImportMode.merge;
    final excluded = {
      for (final id in (options['excluded'] is List<Object?> ? options['excluded']! as List<Object?> : const <Object?>[]))
        if (id is String) id,
    };
    // A place the person leaves out goes to a space that is never made: the browser has the vault only for a destination
    const vaultPlace = ImportDestination.vault();
    final destinations = ImportDestinations(
      byUnit: {for (final unit in preview.units) unit.id: excluded.contains(unit.id) ? const ImportDestination.newSpace('') : vaultPlace},
    );
    final placed = placeImport(preview, destinations).where((part) => part.destination == vaultPlace).map((part) => part.preview);
    final part = placed.firstOrNull ?? const ImportPreview(accounts: [], backupServices: []);
    // The matchers count only the live items as held: an item of the file whose id the Trash holds comes back (TH-M3, `addingImported`)
    final lists = vault.lists;
    final sites = siteResolver(suffixes: vault.matcher.suffixes);
    final merged = mergeImport(
      part,
      accounts: lists.accounts,
      services: lists.backupServices,
      mode: mode,
      // Other apps' backups hold no backup codes, so replacing must not wipe ours
      keepServices: opened.foreign,
    );
    final counts = countImport(part, accounts: lists.accounts, services: lists.backupServices, mode: mode);
    // A code that went in under another id (one the vault held already, or a taken id) is named by that id in what comes with it
    final rest = part.relinked(merged.accountIds);
    final keepChecks = options['keepChecks'] == true;
    // A file is outside input: each key it brings is read and checked again before it is kept, and comes in not checked
    // unless the person kept the checks the file records
    final contacts = [
      for (final contact in await soundContacts(newContacts(rest, lists.contacts), crypto.readPublicKeys))
        keepChecks ? contact : contact.unchecked(),
    ];
    return _Merged(
      accounts: merged.accounts,
      services: merged.backupServices,
      newAccounts: counts.newAccounts,
      newServices: counts.newServices,
      passkeys: newPasskeys(rest, lists.passkeys),
      keys: [...newKeys(rest, lists.keys), ...keysToCombine(rest, lists.keys)],
      notes: newNotes(rest, lists.notes),
      keyAccounts: newKeyAccounts(rest, lists.keyAccounts),
      contacts: contacts,
      logins: newLogins(rest, lists.logins, accounts: lists.accounts, mode: mode, sites: sites),
      // A card from another app matches on its number and expiry too, as the duplicate cleaner shows them
      cards: opened.cxf ? planCards(rest, lists.cards).adds : newCards(rest, lists.cards),
      identities: newIdentities(rest, lists.identities),
      files: newFiles(rest, lists.files),
      held: _held(part),
    );
  }

  /// What the file would add under [options], and what the vault holds already, by kind: the preview's numbers.
  Future<Map<String, Object?>> plan(String token, Map<String, Object?> options) async {
    vault.requireSession();
    final opened = _get(token);
    options = _merging(opened, options);
    final merged = await _merge(opened, options);
    final adding = merged.adding;
    final replace = options['mode'] == 'replace';
    // A file of codes can replace the vault's, and only the codes that go in count: a place left out holds none
    final hasCodes = (merged.held['codes'] ?? 0) + (merged.held['backupServices'] ?? 0) > 0;
    return {
      'adding': adding,
      'held': merged.held,
      'duplicates': {
        for (final MapEntry(:key, :value) in merged.held.entries)
          key: replace && key == 'codes' ? 0 : (value - (adding[key] ?? 0)).clamp(0, value),
      },
      'canImport': replace ? hasCodes : merged.total > 0,
      'contacts': [
        for (final contact in merged.contacts)
          () {
            final info = contactKeyInfo(contact);
            final fingerprint = info?.primary.fingerprintHex;
            return {
              'name': contact.name,
              'fingerprint': ?fingerprint,
              'checkedInFile': contact.checkedFingerprint != null && contact.checkedFingerprint!.toUpperCase() == fingerprint,
            };
          }(),
      ],
    };
  }

  /// Merges the file into the vault under [options], and saves it: counted as a change made here, so sync carries it.
  Future<Map<String, Object?>> apply(String token, Map<String, Object?> options) async {
    vault.requireSession();
    final archive = _get(token).archive;
    // The archive's files are kept out of a sweep from the moment they are stored until the merge that names them is written: a sweep
    // between the two would take them for files of no item
    final held = archive == null ? const <String>[] : archive.files.keys.toList();
    keepFiles?.call(held);
    final Map<String, Object?> answer;
    try {
      answer = await _apply(token, options);
    } finally {
      releaseFiles?.call(held);
    }
    // What the import stored and did not keep (it kept fewer notes than it stored) goes now
    if (archive != null) await sweepFiles?.call();
    return answer;
  }

  Future<Map<String, Object?>> _apply(String token, Map<String, Object?> options) async {
    final opened = _get(token);
    options = _merging(opened, options);
    final merged = await _merge(opened, options);
    final replace = options['mode'] == 'replace';
    final hasCodes = (merged.held['codes'] ?? 0) + (merged.held['backupServices'] ?? 0) > 0;
    if (replace ? !hasCodes : merged.total == 0) throw const CoreFailure('importNothing');
    final now = vault.nowMs;
    // What the vault held when the file was read: an item added since (by a save or a sync that went first) is not the file's to take away
    final before = vault.lists;
    // A key the file brings back from the Trash takes the place of the one there, and is not combined with it
    final trashed = {
      for (final key in before.keys)
        if (key.isTrashed) key.id,
    };
    final restored = [
      for (final key in merged.keys)
        if (trashed.contains(key.id)) key,
    ];
    final keyPlan = await _planKeys(
      [
        for (final key in before.keys)
          if (!key.isTrashed) key,
      ],
      [
        for (final key in merged.keys)
          if (!trashed.contains(key.id)) key,
      ],
    );

    List<T> stamped<T extends VaultEntry<T>>(List<T> next, List<T> was) => stampChanged(next, was, now: now);

    /// The file's own list, with what the vault gained since it was read kept.
    List<T> keepingNew<T extends VaultEntry<T>>(List<T> theirs, List<T> was, List<T> held) {
      final seen = {for (final item in was) item.id, for (final item in theirs) item.id};
      return [
        ...theirs,
        for (final item in held)
          if (!seen.contains(item.id)) item,
      ];
    }

    // The files of the notes and File items that come in go into this browser's store first, so none is named that nothing holds. One
    // that is missing from the archive or doesn't open with its key is left out, and its item shows it as missing.
    final archive = opened.archive;
    final report = archive == null
        ? const ArchiveFilesReport()
        : await storeArchiveFiles(
            _files,
            vault.registry.active,
            attachedFiles(notes: merged.notes, files: merged.files),
            archive,
            plain: !opened.encrypted,
          );

    /// [held] with the items of [incoming] that it does not hold live added, each that the Trash holds put in its place with the file's
    /// content: the import brings back what was deleted (TH-M3). An item the vault holds live, as a save or a sync may have just
    /// brought it, is left as it is.
    List<T> bringing<T extends Trashable<T>>(List<T> held, List<T> incoming) {
      final live = {
        for (final item in held)
          if (!item.isTrashed) item.id,
      };
      return addingImported(held, [
        for (final item in incoming)
          if (live.add(item.id)) item,
      ], at: now);
    }

    var skipped = 0;
    // Built on the lists the write holds once it has the lock, so that what a change made meanwhile is kept, and what replacing would
    // change or take away in a space this account may not edit is left as it is and counted, rather than the whole import refused (the
    // guard itself stays as it was)
    await vault.saveImported((held) {
      final heldKeys = {for (final key in held.keys) keyIdentity(key)};
      final keys = [
        for (final key in held.keys) key.isTrashed ? key : keyPlan.combined[keyIdentity(key)] ?? key,
        for (final key in keyPlan.added)
          if (!heldKeys.contains(keyIdentity(key))) key,
      ];
      // A passkey in the Trash is not held: the one the file has comes back in its place
      final passkeyIds = {
        for (final passkey in held.passkeys)
          if (!passkey.isTrashed) passkey.credentialId,
      };
      final contactIds = {for (final contact in held.contacts) contact.id};
      final next = Lists(
        accounts: stamped(keepingNew(merged.accounts, before.accounts, held.accounts), held.accounts),
        backupServices: stamped(keepingNew(merged.services, before.backupServices, held.backupServices), held.backupServices),
        keys: stamped(bringing(keys, restored), held.keys),
        notes: stamped(bringing(held.notes, merged.notes), held.notes),
        passkeys: stamped(
          bringing(held.passkeys, [
            for (final passkey in merged.passkeys)
              if (passkeyIds.add(passkey.credentialId))
                passkey.copyWith(addedAt: passkey.addedAt == 0 ? now : passkey.addedAt, updatedAt: unset),
          ]),
          held.passkeys,
        ),
        keyAccounts: stamped([...held.keyAccounts, ...merged.keyAccounts], held.keyAccounts),
        contacts: stamped([
          ...held.contacts,
          for (final contact in merged.contacts) contactIds.add(contact.id) ? contact : contact.copyWith(id: newUuid()),
        ], held.contacts),
        logins: stamped(bringing(held.logins, merged.logins), held.logins),
        cards: stamped(bringing(held.cards, merged.cards), held.cards),
        identities: stamped(bringing(held.identities, merged.identities), held.identities),
        // The File items whose file the archive held come in; the ones the vault holds stay
        files: stamped(bringing(held.files, merged.files), held.files),
      );
      // A code or a backup service the file leaves out is removed, and so are the links to it (a login's `accountId` naming the code, a
      // note naming the service), in the same write: none is left naming an item that is gone
      var linked = next;
      final kept = {for (final account in next.accounts) account.id, for (final service in next.backupServices) service.id};
      for (final removed in <VaultEntry<Object?>>[...held.accounts, ...held.backupServices]) {
        if (!kept.contains(removed.id)) linked = VaultLinks(vault).withLinksDroppedTo(linked, removed);
      }
      final editable = vault.keepingEditable(held, linked);
      skipped = editable.skipped;
      return editable.lists;
    });
    _opened.remove(token);
    return {
      'added': merged.adding,
      'replaced': replace && hasCodes,
      'skipped': skipped,
      if (archive != null) 'files': {'stored': report.stored.length, 'missing': report.absent.length + report.damaged.length},
    };
  }

  /// What [incoming] does to the keys [held]: a PGP key the vault holds is combined with the imported copy (the app's `_importKeys`),
  /// by its identity; a key it doesn't hold is added. Only this part waits, so it is worked out first, and the lists the write holds
  /// once it has the lock take it (see [apply]).
  Future<({Map<String, VaultKey> combined, List<VaultKey> added})> _planKeys(List<VaultKey> held, List<VaultKey> incoming) async {
    final next = [...held];
    final at = {for (final (index, key) in held.indexed) keyIdentity(key): index};
    for (final key in incoming) {
      final identity = keyIdentity(key);
      final index = at[identity];
      if (index == null) {
        at[identity] = next.length;
        next.add(key);
      } else if (await combinedPgpKey(next[index], key) case final combined?) {
        next[index] = combined;
      }
    }
    return (
      combined: {
        for (var i = 0; i < held.length; i++)
          if (!identical(next[i], held[i])) keyIdentity(held[i]): next[i],
      },
      added: next.sublist(held.length),
    );
  }

  // ─── Export ───────────────────────────────────────────────────────────

  /// What an export of the open vault could hold, by kind, and what no format carries: nothing secret.
  Map<String, Object?> exportInfo() {
    vault.requireSession();
    final plan = CredentialExportPlan.of(vault.live, owner: vault.accountOwner?.call());
    final scope = exportScope(vault.lists);
    final lists = scope.lists;
    final kinds = {for (final kind in ExportKind.values) kind};
    return {
      'counts': {
        'codes': lists.accounts.length,
        'backupServices': lists.backupServices.length,
        'logins': lists.logins.length,
        'notes': lists.notes.length,
        'passkeys': lists.passkeys.length,
        'keys': lists.keys.length,
        'cards': lists.cards.length,
        'identities': lists.identities.length,
        'contacts': lists.contacts.length,
        'keyAccounts': lists.keyAccounts.length,
      },
      'spaceItems': scope.spaceItems,
      // The files its notes name and its File items hold: an encrypted export may carry them (`includeFiles`), up to `filesLimit` bytes
      'attachedFiles': attachedFiles(notes: lists.notes, files: lists.files).length,
      // Sealed, once each: the size [_archiveOf] holds against `filesLimit`
      'fileBytes': {for (final file in attachedFiles(notes: lists.notes, files: lists.files)) file.id: file}.values
          .fold<int>(0, (sum, file) => sum + (file.size > 0 ? kma1Length(file.size) : 0)),
      'filesLimit': maxExportFileBytes,
      'cxf': {
        'sendable': {for (final kind in ExportKind.values) kind.name: plan.sendable(kind)},
        'leftOut': {for (final MapEntry(:key, :value) in plan.leftOut(kinds).entries) key.name: value},
      },
    };
  }

  /// The time as a file name carries it: `2026-11-24T09-00-00`, in UTC.
  String _stamp() {
    final now = DateTime.fromMillisecondsSinceEpoch(vault.nowMs, isUtc: true);
    return isoString(now).replaceAll(RegExp('[:.]'), '-').substring(0, 19);
  }

  Future<void> _confirm(Map<String, Object?> options) async {
    final password = options['password'];
    if (password is! String || password.isEmpty) throw const CoreFailure(CoreFailure.invalid, 'no password');
    if (!await vault.confirmPassword(password)) throw const CoreFailure('badPassword');
  }

  /// An export file of [options]`.format`: `encrypted` (Klavidor's, with `exportPassword`), `plain` (Klavidor's), `csv`, `links` (the
  /// codes as otpauth:// links), `bitwarden` (Bitwarden's unencrypted JSON) or `cxf` (Credential Exchange, of the `kinds` named). Items
  /// in the Trash are never in one (`exportScope`), and the formats written in the clear carry no item's history. Takes the vault's
  /// own `password` first, as the app asks the owner to show it is them. Answers the file's name, type and text, and what it holds and left out.
  Future<Map<String, Object?>> export(Map<String, Object?> options) async {
    vault.requireSession();
    await _confirm(options);
    final format = options['format'];
    final now = DateTime.fromMillisecondsSinceEpoch(vault.nowMs, isUtc: true);
    final scope = exportScope(vault.lists);
    final lists = scope.lists;
    // What is written in the clear has no history, whatever the format writer does with it (TH-H3)
    final clear = _withoutHistory(lists);
    final attached = attachedFiles(notes: lists.notes, files: lists.files).length;
    final counts = <String, int>{
      'codes': lists.accounts.length,
      'backupServices': lists.backupServices.length,
      'logins': lists.logins.length,
      'notes': lists.notes.length,
      'passkeys': lists.passkeys.length,
      'keys': lists.keys.length,
      'cards': lists.cards.length,
      'identities': lists.identities.length,
      'contacts': lists.contacts.length,
      'keyAccounts': lists.keyAccounts.length,
    };
    Map<String, Object?> file(
      String name,
      String mime,
      String text, {
      Map<String, int>? held,
      List<Map<String, Object?>> leftOut = const [],
    }) => {
      'name': name,
      'mime': mime,
      'text': text,
      'counts': held ?? counts,
      'leftOut': leftOut,
      'spaceItems': scope.spaceItems,
      'attachedFiles': attached,
    };

    switch (format) {
      case 'encrypted':
        final password = options['exportPassword'];
        if (password is! String || password.length < minExportPassword) throw const CoreFailure('exportTooShort');
        final json = await exportVault(
          lists.accounts,
          lists.backupServices,
          password,
          keys: lists.keys,
          notes: lists.notes,
          passkeys: lists.passkeys,
          keyAccounts: lists.keyAccounts,
          contacts: lists.contacts,
          logins: lists.logins,
          cards: lists.cards,
          identities: lists.identities,
          files: lists.files,
          now: now,
        );
        // The check the app offers after a backup: the file opens with its password, and holds what was exported
        final opened = await importVault(json, password);
        if (opened.accounts.length != lists.accounts.length ||
            opened.logins.length != lists.logins.length ||
            opened.notes.length != lists.notes.length) {
          throw const CoreFailure('exportCheckFailed');
        }
        // With the person's choice, the files go beside the export in a `.zip`, sealed as the vault keeps them
        if (exportCarriesFiles(encrypted: true, includeFiles: options['includeFiles'] == true) && attached > 0) {
          return {...file('klavidor-export-${_stamp()}.zip', 'application/zip', ''), ...await _archiveOf(json, lists)};
        }
        return file('klavidor-export-${_stamp()}.json', 'application/json', json);
      case 'plain':
        return file(
          'klavidor-export-${_stamp()}.json',
          'application/json',
          exportVaultPlaintext(
            clear.accounts,
            clear.backupServices,
            keys: clear.keys,
            notes: clear.notes,
            passkeys: clear.passkeys,
            keyAccounts: clear.keyAccounts,
            contacts: clear.contacts,
            logins: clear.logins,
            cards: clear.cards,
            identities: clear.identities,
            files: clear.files,
            now: now,
          ),
        );
      case 'csv':
        return file(
          'klavidor-logins-${_stamp()}.csv',
          'text/csv',
          exportLoginsCsv(clear.logins, clear.accounts, notes: clear.notes),
          held: {'logins': lists.logins.length, 'notes': lists.notes.length},
        );
      case 'bitwarden':
        final made = await exportBitwardenJson(
          logins: clear.logins,
          accounts: clear.accounts,
          cards: clear.cards,
          identities: clear.identities,
          notes: clear.notes,
          keys: clear.keys,
        );
        // The writer counts the codes no login holds and the keys it can't write ([BitwardenJsonExport.skipped]); the rest has no
        // Bitwarden item
        final noItem = made.skipped + clear.passkeys.length + clear.files.length + clear.contacts.length + clear.backupServices.length;
        return file(
          'klavidor-bitwarden-${_stamp()}.json',
          'application/json',
          made.text,
          held: {
            'logins': clear.logins.length,
            'notes': clear.notes.length,
            'cards': clear.cards.length,
            'identities': clear.identities.length,
            'keys': made.exported - clear.logins.length - clear.notes.length - clear.cards.length - clear.identities.length,
          },
          leftOut: [
            if (noItem > 0) {'title': '', 'reason': 'noBitwardenItem', 'count': noItem},
          ],
        );
      case 'links':
        final links = exportCodeLinks(lists.accounts);
        return file(
          'klavidor-codes-${_stamp()}.txt',
          'text/plain',
          links.text,
          held: {'codes': links.exported},
          leftOut: [
            if (links.skipped > 0) {'title': '', 'reason': 'secret', 'count': links.skipped},
          ],
        );
      case 'cxf':
        final wanted = options['kinds'] is List<Object?> ? (options['kinds']! as List<Object?>).whereType<String>().toSet() : <String>{};
        final kinds = {
          for (final kind in ExportKind.values)
            if (wanted.contains(kind.name)) kind,
        };
        if (kinds.isEmpty) throw const CoreFailure(CoreFailure.invalid, 'no kind picked');
        final plan = CredentialExportPlan.of(vault.live, owner: vault.accountOwner?.call());
        final written = writeCxf(plan.pick(kinds), now: vault.nowMs, accountId: vault.registry.active);
        return file(
          'kemlock-credentials-${_stamp()}.json',
          'application/json',
          written.json,
          held: {for (final kind in kinds) kind.name: plan.sendable(kind)},
          leftOut: [
            for (final item in written.leftOut) {'title': item.title, 'reason': item.reason.name},
          ],
        );
    }
    throw const CoreFailure(CoreFailure.invalid, 'no such format');
  }

  /// The archive of the encrypted export [json] with the files [lists]'s notes and File items name: `data` (base64 of the `.zip`) and
  /// `filesMissing`, the files that could not be had (not in this browser and not fetched from where the vault syncs them), which the
  /// archive then lacks. Over [maxExportFileBytes] of files it fails with `exportFilesTooLarge`: the archive goes to the page in one
  /// message. A fetched file is sealed again under its own key, which opens it as the stored one does.
  Future<Map<String, Object?>> _archiveOf(String json, Lists lists) async {
    final owners = <String, VaultEntry<Object?>>{};
    final attached = <NoteAttachment>[];
    for (final note in lists.notes) {
      for (final file in note.files) {
        owners.putIfAbsent(file.id, () => note);
        attached.add(file);
      }
    }
    for (final item in lists.files) {
      owners.putIfAbsent(item.file.id, () => item);
      attached.add(item.file);
    }
    final seen = <String>{};
    final unique = [
      for (final file in attached)
        if (seen.add(file.id)) file,
    ];
    if (unique.fold<int>(0, (sum, file) => sum + (file.size > 0 ? kma1Length(file.size) : 0)) > maxExportFileBytes) {
      throw const CoreFailure('exportFilesTooLarge');
    }
    final vaultId = vault.registry.active;
    final missing = <String>[];
    final zip = await buildExportArchive(
      exportJson: json,
      files: sealedArchiveFiles(unique, (id) async {
        final held = await _files.readSealed(vaultId, id);
        if (held != null) return held;
        final file = unique.firstWhere((candidate) => candidate.id == id);
        return sealedFile?.call(owners[id]!, file);
      }),
      missing: missing,
    );
    if (zip.length > maxImportFile * 3 ~/ 4) throw const CoreFailure('exportFilesTooLarge');
    return {'data': base64Encode(zip), 'filesMissing': missing.length};
  }

  /// The vault's codes as QR codes, `format`: `google` (Google Authenticator's transfer codes, which any authenticator reads),
  /// `kemlock` (Klavidor's transfer, encrypted with `transferPassword`) or `kemlockPlain`. Each is answered as its modules, `size`
  /// by `size` as `1` and `0`, for the page to draw.
  Future<Map<String, Object?>> exportQr(Map<String, Object?> options) async {
    vault.requireSession();
    await _confirm(options);
    final lists = exportScope(vault.lists, codesOnly: true).lists;
    final List<String> contents;
    var exported = lists.accounts.length;
    var leftOut = <Map<String, Object?>>[];
    switch (options['format']) {
      case 'google':
        final made = buildGoogleMigration(lists.accounts, batchId: (vault.nowMs ~/ 1000) & 0x7fffffff);
        contents = made.uris;
        exported = made.exported;
        leftOut = [
          for (final item in made.leftOut) {'title': item.title, 'reason': item.reason.name},
        ];
      case 'kemlock':
        final password = options['transferPassword'];
        if (password is! String || password.length < minExportPassword) throw const CoreFailure('exportTooShort');
        contents = await exportVaultQr(lists.accounts, lists.backupServices, password);
      case 'kemlockPlain':
        contents = exportVaultQrPlaintext(lists.accounts, lists.backupServices);
      default:
        throw const CoreFailure(CoreFailure.invalid, 'no such format');
    }
    return {
      'codes': [
        for (final content in contents)
          () {
            final code = qrModules(content);
            return {'size': code.size, 'modules': code.modules};
          }(),
      ],
      'exported': exported,
      'backupServices': options['format'] == 'google' ? 0 : lists.backupServices.length,
      'leftOut': leftOut,
    };
  }
}
