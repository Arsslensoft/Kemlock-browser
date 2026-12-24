// What this browser saw of a Klavidor Server's sign-in the first time, and holds it to afterwards: the protocol an address signed
// in with, and the server's `sig2` identity key. Sealed in the vault under the key and in the form the phone uses, and kept
// across sign-out, so a server that answers for the address later with another key or the older protocol is refused.
import 'dart:typed_data';

import 'package:kemlock_core/crypto/account/encoding.dart';
import 'package:kemlock_core/features/sync/kemlock/km_host.dart' show KmVaultValues;

const keyKemlockPins = 'backmycodes_kemlock_pins';

class KemlockPins {
  KemlockPins(this.values, {this.flush});

  final KmVaultValues values;

  /// Writes what was saved to storage.
  final Future<void> Function()? flush;

  String _slot(Uri server, String email) => '${server.origin}|${email.trim().toLowerCase()}';

  Future<Map<String, Object?>> _read() async {
    final stored = await values.load(keyKemlockPins);
    return stored is Map<String, Object?> ? Map<String, Object?>.of(stored) : <String, Object?>{};
  }

  Map<String, Object?> _section(Map<String, Object?> record, String name) {
    final section = record[name];
    return section is Map<String, Object?> ? Map<String, Object?>.of(section) : <String, Object?>{};
  }

  Future<void> _write(Map<String, Object?> record) async {
    await values.save(keyKemlockPins, record);
    await flush?.call();
  }

  /// The highest sign-in protocol seen for [email] on [server].
  Future<int> minAuthProtocolVersion(Uri server, String email) async => switch (_section(await _read(), 'auth')[_slot(server, email)]) {
    final int version => version,
    _ => 1,
  };

  Future<void> pinAuthProtocolVersion(Uri server, String email, int version) async {
    if (version <= await minAuthProtocolVersion(server, email)) return;
    final record = await _read();
    record['auth'] = {..._section(record, 'auth'), _slot(server, email): version};
    await _write(record);
  }

  /// [server]'s identity key as the first verified sign-in saw it, or null when none was seen.
  Future<Uint8List?> opaque2ServerKey(Uri server) async {
    final text = _section(await _read(), 'opaque2Key')[server.origin];
    if (text is! String) return null;
    try {
      return b64urlDecode(text);
    } on FormatException {
      return null;
    }
  }

  /// Forgets [server]'s identity key, on the person's word that it was set up again: the next sign-in pins the one it shows.
  Future<void> forgetOpaque2ServerKey(Uri server) async {
    final record = await _read();
    final keys = _section(record, 'opaque2Key');
    if (keys.remove(server.origin) == null) return;
    record['opaque2Key'] = keys;
    await _write(record);
  }

  /// Keeps [key] as [server]'s identity key. The first one stays: another is a changed identity, which a sign-in refuses.
  Future<void> pinOpaque2ServerKey(Uri server, Uint8List key) async {
    final record = await _read();
    final keys = _section(record, 'opaque2Key');
    if (keys.containsKey(server.origin)) return;
    keys[server.origin] = b64urlEncode(key);
    record['opaque2Key'] = keys;
    await _write(record);
  }
}
