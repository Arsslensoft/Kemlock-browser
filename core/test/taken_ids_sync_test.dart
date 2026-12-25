@TestOn('vm')
library;

import 'package:kemlock_core/core/ids.dart';
import 'package:kemlock_core/crypto/account/encoding.dart' show Owner;
import 'package:kemlock_core/crypto/account/keys.dart' show newRootKey;
import 'package:kemlock_core/crypto/account/kx1.dart';
import 'package:kemlock_core/crypto/account/sig1.dart';
import 'package:kemlock_core/features/sync/kemlock/km_account.dart';
import 'package:kemlock_core/features/sync/kemlock/km_models.dart';
import 'package:kemlock_core/features/sync/kemlock/km_move.dart' show kmMovedId;
import 'package:kemlock_core/features/sync/kemlock/km_session.dart';
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/platform.dart' show CoreData;
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:kemlock_extension_core/src/sync_service.dart';
import 'package:test/test.dart';

import 'fake_kemlock_server.dart';
import 'support.dart';

const password = 'correct horse battery staple';

Future<KmAccount> newAccount() async {
  final kx1 = await Kx1.generate();
  final sig1 = await Sig1.generate();
  return KmAccount(
    accountId: newUuid(),
    keyVersion: 1,
    rootKey: newRootKey(),
    kx1PrivateKey: kx1.privateKey,
    sig1PrivateKey: sig1.privateKey,
    kx1PublicKey: kx1.publicKey,
    sig1PublicKey: sig1.publicKey,
  );
}

void main() {
  for (final named in [true, false]) {
    test(
      'a whole sync of a vault with an id another owner holds (${named ? 'named' : 'not named'}) sends the rest, gives that one a new id, and is quiet after',
      () async {
        final account = await newAccount();
        final server = FakeKemlockServer(userId: account.accountId)
          ..checkTokens = false
          ..namesTaken = named;
        final core = await CoreService.start(
          fakePlatform(MemoryArea(), clientFor: (_) => server.client),
          CoreData(publicSuffixList: smallSuffixList),
        );
        await core.call('createVault', [password]);
        final tag = deviceKeyTags(core.vault.registry.active).first;
        await core.vault.platform.deviceKeys.create(tag);
        final values = SealedValues(core.vault.vault, core.vault.session!);
        final session = KmSession(
          userId: account.accountId,
          deviceId: FakeKemlockServer.deviceId,
          tokens: KmTokens(
            access: server.issueTokens('jkt')['accessToken']! as String,
            refresh: 'refresh',
            accessExpiresAt: 1 << 50,
            refreshExpiresAt: 1 << 50,
          ),
          deviceKey: {'protection': 'browser', 'tag': tag},
        );
        await values.save(keyKemlockSession, session.toJson());
        await values.save(keyKemlockAccount, account.toJson());
        await core.sync.saveSyncSettings(
          core.sync.syncSettings.copyWith(
            kemlock: KemlockTarget(
              accountId: account.accountId,
              email: 'sam@example.co',
              servers: [KemlockServer(url: '${FakeKemlockServer.url}', role: KemlockServer.home)],
              deviceId: FakeKemlockServer.deviceId,
            ),
          ),
        );
        final ids = <String>[];
        for (final name in ['docs', 'mail', 'bank']) {
          final saved =
              (await core.call('saveLogin', [
                    null,
                    {
                      'name': name,
                      'username': 'sam',
                      'password': 'p4ss-$name',
                      'websites': ['$name.example.com'],
                    },
                  ]))!
                  as Map<String, Object?>;
          ids.add(saved['id']! as String);
        }
        final taken = ids.first;
        server.heldElsewhere = (id) => id == taken;
        List<String> held() => [for (final login in core.vault.lists.logins) login.id];

        final first = (await core.call('syncNow'))! as Map<String, Object?>;

        expect(first['problem'], isNull);
        final renamed = (await core.call('takeRenamedIds'))! as Map<String, String>;
        expect(renamed.keys, [taken]);
        final next = renamed[taken]!;
        expect(next, kmMovedId(taken, Owner.user(account.accountId)));
        expect(held(), unorderedEquals([next, ids[1], ids[2]]));
        expect(server.items.keys, containsAll(held()));
        expect(server.items.keys, isNot(contains(taken)));

        final sent = server.items.keys.toSet();
        final second = (await core.call('syncNow'))! as Map<String, Object?>;

        expect(second['problem'], isNull);
        expect(await core.call('takeRenamedIds'), isEmpty);
        expect(held(), unorderedEquals([next, ids[1], ids[2]]));
        expect(server.items.keys.toSet(), sent);

        // Refused for asking too often: the status says how long to wait, until a run goes through
        server.respond = (_) async => server.problem(429, 'rate-limited', extra: {'retryAfter': 20}, headers: {'retry-after': '20'});
        final refused = (await core.call('syncNow'))! as Map<String, Object?>;
        expect((refused['problem'], refused['retryAfter']), ('server', 20));
        server.respond = null;
        final last = (await core.call('syncNow'))! as Map<String, Object?>;
        expect((last['problem'], last['retryAfter']), (null, null));
      },
    );
  }
}
