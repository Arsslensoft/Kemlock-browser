// A lock clears the open vault's key where it lies. Nothing that wraps or seals the key after a wait may use the cleared bytes:
// a new password, a PIN or a passkey made of zeros would open nothing (and the old password's wrap would be gone).
import 'dart:async';

import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';
const next = 'a much better password for this';

/// Runs [onWrite] once, at the next write to the store: the moment a lock can come in the middle of a call.
class HookedArea extends MemoryArea {
  void Function()? onWrite;

  @override
  Future<void> write(String key, String value) {
    final run = onWrite;
    onWrite = null;
    run?.call();
    return super.write(key, value);
  }
}

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

void main() {
  late HookedArea area;
  late CoreService core;
  late Future<void> locked;

  setUp(() async {
    area = HookedArea();
    core = await startCore(area);
    await core.call('createVault', [password]);
  });

  /// Locks at the first write of the next call, which is the count of the password about to be checked.
  void lockMidway() => area.onWrite = () => locked = core.vault.lock();

  Future<Object?> open(String typed) async => ((await core.call('unlock', [typed]))! as Map<String, Object?>)['ok'];

  test('a lock while the password is changed leaves the old password opening the vault', () async {
    lockMidway();
    await expectLater(core.call('changePassword', [password, next]), failure(CoreFailure.locked));
    await locked;
    expect(await open(password), isTrue);
  });

  test('a lock while a PIN is made gives no wrap', () async {
    lockMidway();
    await expectLater(core.call('makePin', [password, '246810']), failure(CoreFailure.locked));
    await locked;
  });

  test('a lock while a passkey is added adds none', () async {
    await core.call('passkeyUnlockPrepare');
    lockMidway();
    await expectLater(
      core.call('addPasskeyUnlock', [
        {'password': password, 'credentialId': 'AQID', 'prfOutput': 'AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA', 'name': 'Key'},
      ]),
      failure(CoreFailure.locked),
    );
    await locked;
    expect(await open(password), isTrue);
    expect(((await core.call('passkeyUnlockInfo'))! as Map<String, Object?>)['credentials'], isEmpty);
  });
}
