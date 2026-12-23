// What a browser holds a server's sign-in to after the first time.
import 'dart:typed_data';

import 'package:kemlock_core/features/sync/kemlock/km_host.dart' show KmVaultValues;
import 'package:kemlock_extension_core/src/kemlock_pins.dart';
import 'package:test/test.dart';

class Values implements KmVaultValues {
  final held = <String, Object?>{};

  @override
  Future<Object?> load(String key) async => held[key];

  @override
  Future<void> save(String key, Object? value) async => held[key] = value;

  @override
  void remove(String key) => held.remove(key);
}

void main() {
  final server = Uri.parse('https://kem.example.co/kem');

  test('keeps the first identity key, and the highest protocol an address signed in with', () async {
    final pins = KemlockPins(Values());
    expect(await pins.opaque2ServerKey(server), isNull);
    expect(await pins.minAuthProtocolVersion(server, 'Sam@example.co'), 1);

    await pins.pinOpaque2ServerKey(server, Uint8List.fromList([1, 2, 3]));
    await pins.pinOpaque2ServerKey(server, Uint8List.fromList([4, 5, 6]));
    await pins.pinAuthProtocolVersion(server, 'sam@example.co', 2);
    await pins.pinAuthProtocolVersion(server, 'sam@example.co', 1);

    expect(await pins.opaque2ServerKey(server), [1, 2, 3]);
    expect(await pins.minAuthProtocolVersion(server, ' Sam@Example.co '), 2);
    expect(await pins.opaque2ServerKey(Uri.parse('https://other.example.co')), isNull);
  });

  test('forgets a server’s identity key on the person’s word, and nothing else', () async {
    final pins = KemlockPins(Values());
    await pins.pinOpaque2ServerKey(server, Uint8List.fromList([1, 2, 3]));
    await pins.pinAuthProtocolVersion(server, 'sam@example.co', 2);

    await pins.forgetOpaque2ServerKey(server);
    expect(await pins.opaque2ServerKey(server), isNull);
    expect(await pins.minAuthProtocolVersion(server, 'sam@example.co'), 2);

    await pins.pinOpaque2ServerKey(server, Uint8List.fromList([4, 5, 6]));
    expect(await pins.opaque2ServerKey(server), [4, 5, 6]);
  });
}
