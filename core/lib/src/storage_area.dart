// `storage.local` as the app's preferences (design decision 6): the values are strings exactly as the app's preferences
// hold them, under the same `backmycodes_*` keys, so the vault in the browser is the app's vault.
import 'package:kemlock_core/core/storage/preferences_interface.dart';

/// What the core needs of one of the browser's storage areas. The JavaScript side is js/chrome_storage.dart; tests give a map.
abstract interface class StorageArea {
  /// Every key of the area with its value, as `get(null)` gives them. Only strings are kept: anything else some other
  /// part of the extension stored under another key is not the vault's.
  Future<Map<String, String>> readAll();

  Future<void> write(String key, String value);

  Future<void> delete(String key);
}

/// [StorageArea] as the key-value store's backend.
class AreaPreferences implements PreferencesBackend {
  AreaPreferences(this._area);

  final StorageArea _area;

  @override
  Future<Map<String, String>> readAll() => _area.readAll();

  @override
  Future<void> set(String key, String value) => _area.write(key, value);

  @override
  Future<void> remove(String key) => _area.delete(key);
}

/// The browser's storage as the store writes to it, with a write the browser refused (a full disk) kept and no later one made
/// before it: what was written after must never be on disk without it. The sync's list of the ids it knows, written after the
/// items, would otherwise name items that never reached storage, and the next sync would take them for deleted and delete them
/// everywhere.
///
/// Keys starting with one of [independent] are written at once, whatever is held: they say nothing of any other value and none
/// says anything of them, so a large write that doesn't fit holds none of them back.
class OrderedPreferences implements PreferencesBackend {
  OrderedPreferences(this._backend, {this.independent = const []});

  final PreferencesBackend _backend;

  /// Only values kept in the clear: a sealed one must never be on disk ahead of the change of key it was sealed for.
  final List<String> independent;

  /// The writes not made yet, by key, in the order they are to be made: a new value for a key held keeps its place.
  final _held = <String, String>{};
  Future<void> _tail = Future.value();

  /// Whether something written has not reached storage.
  bool get failed => _held.isNotEmpty;

  @override
  Future<Map<String, String>> readAll() => _backend.readAll();

  @override
  Future<void> set(String key, String value) => _serial(() {
    if (independent.any(key.startsWith)) return _backend.set(key, value);
    _held[key] = value;
    return _drain();
  });

  @override
  Future<void> remove(String key) => _serial(() async {
    // A removal is not held back: it makes room, and only the erase of a vault removes what others are written after
    _held.remove(key);
    await _backend.remove(key);
    // The removal is made: what is still refused is not its failure, and may fit now that there is more room
    try {
      await _drain();
    } catch (_) {
      // Held still, and said by the writes that were refused
    }
  });

  /// Tries the held writes again; what is still refused stays held.
  Future<void> retry() => _serial(_drain).then((_) {}, onError: (Object _) {});

  Future<void> _drain() async {
    while (_held.isNotEmpty) {
      final MapEntry(:key, :value) = _held.entries.first;
      await _backend.set(key, value);
      _held.remove(key);
    }
  }

  Future<void> _serial(Future<void> Function() work) {
    final next = _tail.then((_) => work());
    _tail = next.then((_) {}, onError: (Object _) {});
    return next;
  }
}

/// A [StorageArea] in memory, for tests.
class MemoryArea implements StorageArea {
  MemoryArea([Map<String, String> values = const {}]) : values = {...values};

  final Map<String, String> values;

  @override
  Future<Map<String, String>> readAll() async => {...values};

  @override
  Future<void> write(String key, String value) async => values[key] = value;

  @override
  Future<void> delete(String key) async => values.remove(key);
}
