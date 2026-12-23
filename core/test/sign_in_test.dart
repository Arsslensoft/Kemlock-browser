// A sign-in to Kemlock Server, up to where it needs a server that answers: what it may touch before it is done.
import 'package:kemlock_core/features/sync/kemlock/km_session.dart' show keyKemlockSession;
import 'package:kemlock_extension_core/src/account/account_context.dart' show maskedFingerprint;
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:kemlock_extension_core/src/sync_service.dart';
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';

void main() {
  test('a sign-in that goes nowhere leaves the key of the working session', () async {
    final core = await startCore(MemoryArea());
    await core.call('createVault', [password]);
    final keys = core.vault.platform.deviceKeys as FakeDeviceKeys;
    final tag = deviceKeyTags(core.vault.registry.active).first;
    final inUse = await keys.create(tag);
    await SealedValues(core.vault.vault, core.vault.session!).save(keyKemlockSession, {
      'userId': '3f1c2a9e-5b7d-4c1e-8a2b-9d4e6f708192',
      'deviceId': '6a0c9a52-5b7d-4c1e-8a2b-9d4e6f708192',
      'tokens': <String, Object?>{},
      'deviceKey': {'protection': 'browser', 'tag': tag},
    });
    // The server answers 404 to everything: the sign-in fails once its key is made
    await core.call('signInKemlock', [
      {'server': 'https://kemlock.example.com', 'email': 'sam@example.com', 'password': password},
    ]);
    expect(keys.keys[tag], same(inUse));
  });

  test('the groups of a fingerprint that are asked for are left out of what the page is given', () {
    const fingerprint = '11111 22222 33333 44444 55555 66666 77777 88888 99999 00000 12345 67890';
    expect(maskedFingerprint(fingerprint, [1, 12]), '..... 22222 33333 44444 55555 66666 77777 88888 99999 00000 12345 .....');
    expect(maskedFingerprint(fingerprint, [4, 9]), '11111 22222 33333 ..... 55555 66666 77777 88888 ..... 00000 12345 67890');
  });
}
