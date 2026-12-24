// The sealed files of notes and File items, in the extension's IndexedDB (Klavidor-core's docs/item-files.md): one record per
// `<vault id>/<attachment id>` holding the `KMA1` bytes exactly as the vault keeps them, and a small record of its own beside it
// (the vault, the id and the size) so a vault's files are listed without reading any bytes. Only ciphertext goes in: the file's key
// is in its item, inside the vault. The page and the content scripts can't open this database; it is the extension's.
import 'dart:async';
import 'dart:js_interop';
import 'dart:typed_data';

import 'package:kemlock_core/vault/attachment_blob_store.dart';
import 'package:web/web.dart' as web;

import 'globals.dart';

const _database = 'kemlock-item-files';
const _blobs = 'blobs';
const _meta = 'meta';
const _byVault = 'vault';

/// The key of one file. A NUL never occurs in a vault id or an attachment id, so no two files share a key.
String _key(String vaultId, String id) => '$vaultId\u0000$id';

/// [AttachmentBlobs] in IndexedDB.
class IndexedDbBlobs implements AttachmentBlobs {
  Future<web.IDBDatabase> _open() async {
    final request = globalIndexedDb.open(_database, 1);
    request.onupgradeneeded = ((web.Event _) {
      final db = request.result! as web.IDBDatabase;
      if (!db.objectStoreNames.contains(_blobs)) db.createObjectStore(_blobs);
      if (!db.objectStoreNames.contains(_meta)) db.createObjectStore(_meta).createIndex(_byVault, _byVault.toJS);
    }).toJS;
    return await awaitRequest(request) as web.IDBDatabase;
  }

  /// Runs [work] in one transaction over both stores, and answers what it returned once the transaction has committed.
  Future<T> _transaction<T>(String mode, Future<T> Function(web.IDBObjectStore blobs, web.IDBObjectStore meta) work) async {
    final db = await _open();
    try {
      final transaction = db.transaction(<JSString>[_blobs.toJS, _meta.toJS].toJS, mode);
      final done = Completer<void>();
      void fail(web.Event _) {
        if (!done.isCompleted) done.completeError(StateError(transaction.error?.message ?? 'IndexedDB transaction failed'));
      }

      transaction.oncomplete = ((web.Event _) {
        if (!done.isCompleted) done.complete();
      }).toJS;
      transaction.onerror = fail.toJS;
      transaction.onabort = fail.toJS;
      final result = await work(transaction.objectStore(_blobs), transaction.objectStore(_meta));
      await done.future;
      return result;
    } finally {
      db.close();
    }
  }

  @override
  Future<void> put(String vaultId, String id, Uint8List bytes) => _transaction('readwrite', (blobs, meta) async {
    final key = _key(vaultId, id).toJS;
    blobs.put(Uint8List.fromList(bytes).toJS, key);
    meta.put({'vault': vaultId, 'id': id, 'size': bytes.length}.jsify()!, key);
  });

  @override
  Future<Uint8List?> get(String vaultId, String id) => _transaction('readonly', (blobs, meta) async {
    final found = await awaitRequest(blobs.get(_key(vaultId, id).toJS));
    if (!found.isDefinedAndNotNull || !found.isA<JSUint8Array>()) return null;
    return Uint8List.fromList((found! as JSUint8Array).toDart);
  });

  @override
  Future<bool> has(String vaultId, String id) => _transaction('readonly', (blobs, meta) async {
    return (await awaitRequest(meta.count(_key(vaultId, id).toJS)) as JSNumber).toDartInt > 0;
  });

  @override
  Future<void> delete(String vaultId, String id) => _transaction('readwrite', (blobs, meta) async {
    final key = _key(vaultId, id).toJS;
    blobs.delete(key);
    meta.delete(key);
  });

  @override
  Future<Map<String, int>> sizes(String vaultId) => _transaction('readonly', (blobs, meta) async {
    final records = await awaitRequest(meta.index(_byVault).getAll(vaultId.toJS));
    final sizes = <String, int>{};
    if (records.isDefinedAndNotNull) {
      for (final record in (records! as JSArray<JSAny?>).toDart) {
        final map = record.dartify();
        if (map is Map<Object?, Object?> && map['id'] is String && map['size'] is num) {
          sizes[map['id']! as String] = (map['size']! as num).toInt();
        }
      }
    }
    return sizes;
  });

  @override
  Future<void> deleteVault(String vaultId) async {
    for (final id in (await sizes(vaultId)).keys) {
      await delete(vaultId, id);
    }
  }

  @override
  Future<void> deleteAll() => _transaction('readwrite', (blobs, meta) async {
    blobs.clear();
    meta.clear();
  });
}
