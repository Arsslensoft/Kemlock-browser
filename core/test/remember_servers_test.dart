// The servers that hold a copy of the vault are kept in the settings: the browser stops the extension's script whenever it is
// idle, and a home that is down can't be asked where the copies are.
@TestOn('vm')
library;

import 'dart:convert';

import 'package:kemlock_core/core/ids.dart';
import 'package:kemlock_core/crypto/account/encoding.dart' show b64urlEncode;
import 'package:kemlock_core/crypto/account/keys.dart' show newRootKey;
import 'package:kemlock_core/crypto/account/kx1.dart';
import 'package:kemlock_core/crypto/account/sig1.dart';
import 'package:kemlock_core/features/sync/kemlock/km_account.dart';
import 'package:kemlock_core/features/sync/kemlock/km_models.dart';
import 'package:kemlock_core/features/sync/kemlock/km_session.dart';
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/platform.dart' show CoreData;
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:kemlock_extension_core/src/sync_service.dart';
import 'package:test/test.dart';

import 'fake_kemlock_server.dart';
import 'support.dart';

const password = 'correct horse battery staple';

void main() {
  test('a copy the home names is known after the extension starts again', () async {
    final kx1 = await Kx1.generate();
    final sig1 = await Sig1.generate();
    final account = KmAccount(
      accountId: newUuid(),
      keyVersion: 1,
      rootKey: newRootKey(),
      kx1PrivateKey: kx1.privateKey,
      sig1PrivateKey: sig1.privateKey,
      kx1PublicKey: kx1.publicKey,
      sig1PublicKey: sig1.publicKey,
    );
    final home = '${FakeKemlockServer.url}';
    const copy = 'https://copy.example.com';
    Map<String, Object?> entry(String address, String role, List<int> key) => {
      'serverId': newUuid(),
      'address': address,
      'identityKey': b64urlEncode(key),
      'role': role,
    };
    final server = FakeKemlockServer(userId: account.accountId)
      ..checkTokens = false
      ..vaults = [
        {
          'vault': 'user:${account.accountId}',
          'epoch': 1,
          'servers': [entry(home, 'home', (await Sig1.generate()).publicKey), entry(copy, 'replica', (await Sig1.generate()).publicKey)],
          'promotion': null,
        },
      ];
    final platform = fakePlatform(MemoryArea(), clientFor: (_) => server.client);
    final data = CoreData(publicSuffixList: smallSuffixList);
    final core = await CoreService.start(platform, data);
    await core.call('createVault', [password]);
    final tag = deviceKeyTags(core.vault.registry.active).first;
    await core.vault.platform.deviceKeys.create(tag);
    final values = SealedValues(core.vault.vault, core.vault.session!);
    await values.save(
      keyKemlockSession,
      KmSession(
        userId: account.accountId,
        deviceId: FakeKemlockServer.deviceId,
        tokens: KmTokens(
          access: server.issueTokens('jkt')['accessToken']! as String,
          refresh: 'refresh',
          accessExpiresAt: 1 << 50,
          refreshExpiresAt: 1 << 50,
        ),
        deviceKey: {'protection': 'browser', 'tag': tag},
      ).toJson(),
    );
    await values.save(keyKemlockAccount, account.toJson());
    await core.sync.saveSyncSettings(
      core.sync.syncSettings.copyWith(
        kemlock: KemlockTarget(
          accountId: account.accountId,
          email: 'sam@example.co',
          servers: [KemlockServer(url: home, role: KemlockServer.home)],
          deviceId: FakeKemlockServer.deviceId,
          matching: true,
        ),
      ),
    );

    await core.sync.syncNow();
    await pumpEventQueue();

    final again = await CoreService.start(platform, data);
    await again.call('unlock', [password]);
    final target = again.sync.kemlockTarget!;
    expect(
      [for (final server in target.servers) '${server.role} ${server.url}'],
      ['home $home', 'replica $copy'],
      reason: jsonEncode(target.toJson()),
    );
    expect(target.homeEpoch, 1);
    // What the list doesn't say stays as it was
    expect(target.matching, isTrue);
    expect(target.email, 'sam@example.co');
  });
}
