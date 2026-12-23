// An id a scope never held is not one it knows: an entry this browser holds elsewhere, with a newer copy than the scope lists
// under its id, is not written as deleted there on the next run. The app's test of the same name, for the extension's two runs:
// the spaces' and the vault's own.
@TestOn('vm')
library;

import 'package:kemlock_core/core/ids.dart';
import 'package:kemlock_core/crypto/account/keys.dart' show newRootKey;
import 'package:kemlock_core/crypto/account/kx1.dart';
import 'package:kemlock_core/crypto/account/sig1.dart';
import 'package:kemlock_core/features/sync/kemlock/km_account.dart';
import 'package:kemlock_core/features/sync/kemlock/km_models.dart';
import 'package:kemlock_core/features/sync/kemlock/km_session.dart';
import 'package:kemlock_core/features/sync/sync.dart' show ScopeState;
import 'package:kemlock_core/features/sync/sync_merge.dart';
import 'package:kemlock_core/models/login.dart';
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/platform.dart' show CoreData;
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:kemlock_extension_core/src/sync_service.dart';
import 'package:test/test.dart';

import 'fake_kemlock_server.dart';
import 'space_chain_kit.dart';
import 'space_server_kit.dart';
import 'support.dart';

/// A browser signed in to [account]'s vault on [server].
Future<CoreService> signedIn(KmAccount account, FakeKemlockServer server) async {
  final core = await CoreService.start(
    fakePlatform(MemoryArea(), clientFor: (_) => server.client),
    CoreData(publicSuffixList: smallSuffixList),
  );
  await core.call('createVault', ['correct horse battery staple']);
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
  return core;
}

void main() {
  late SpaceWorld world;

  setUpAll(() async => world = await SpaceWorld.make());

  final mine = uuid(0x801);
  final beside = uuid(0x802);

  /// A space the server holds two logins of, and the browser that sent them.
  Future<({SpaceRig rig, CoreService core, Future<void> Function() run, FakeSpaceHost host})> sent() async {
    final rig = await world.newRig();
    final (:core, :spaces, :host) = await world.over(rig);
    await core.vault.saveChanged(
      (lists) => Lists(
        logins: [
          spaceLogin(mine, name: 'Bank', password: 'pw').inSpace(SpaceWorld.space),
          spaceLogin(beside, name: 'Shop', password: 'pw').inSpace(SpaceWorld.space),
        ],
      ),
    );
    Future<void> run() async {
      spaces.startSync();
      await spaces.runAll();
      await spaces.runAll();
      expect(spaces.problems, isEmpty);
    }

    await run();
    expect(rig.server.items.keys, unorderedEquals([mine, beside]));
    expect(host.scopeStates[SpaceWorld.space]!.known, containsAll([mine, beside]));
    return (rig: rig, core: core, run: run, host: host);
  }

  /// Takes [mine] into the own vault under its id, changed after the space's copy.
  Future<void> takeHome(CoreService core, int at) => core.vault.applyReshaped(
    (lists) => Lists(logins: [for (final login in lists.logins) login.id == mine ? login.inSpace(null).copyWith(updatedAt: at) : login]),
  );

  String? spaceOfMine(CoreService core) => core.vault.lists.logins.firstWhere((login) => login.id == mine).spaceId;

  test('an entry taken home from a space that started over is never written as deleted there', () async {
    final (:rig, :core, :run, :host) = await sent();
    // What a space that was left and listed again knows: nothing
    final state = host.scopeStates[SpaceWorld.space]!;
    host.scopeStates[SpaceWorld.space] = ScopeState(known: const [], lastSyncAt: state.lastSyncAt, extra: state.extra);
    await takeHome(core, rig.nowMs + 1000);

    await run();

    expect(rig.server.items[mine]!.deleted, isFalse, reason: 'no deletion was written');
    expect(spaceOfMine(core), isNull, reason: 'the copy taken home stays');
    expect(host.scopeStates[SpaceWorld.space]!.known, isNot(contains(mine)));

    // Deleted from the own vault afterwards: that is no deletion in the space, whose copy comes back to this browser
    await core.vault.applyReshaped((lists) => Lists(logins: [...lists.logins.where((login) => login.id != mine)]));
    await run();

    expect(rig.server.items[mine]!.deleted, isFalse);
    expect(spaceOfMine(core), SpaceWorld.space);
  });

  test('an entry moved out of a space on purpose is deleted there, and stays that way', () async {
    final (:rig, :core, :run, :host) = await sent();
    await takeHome(core, rig.nowMs + 1000);

    await run();

    expect(rig.server.items[mine]!.deleted, isTrue);
    expect(rig.server.items[beside]!.deleted, isFalse);
    expect(spaceOfMine(core), isNull);
    expect(host.scopeStates[SpaceWorld.space]!.known, isNot(contains(mine)));
  });

  test('the vault’s own run writes no deletion for an id this browser holds only in a space', () async {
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
    final server = FakeKemlockServer(userId: account.accountId)..checkTokens = false;
    // One browser puts the login in the account's own vault
    final first = await signedIn(account, server);
    final saved =
        (await first.call('saveLogin', [
              null,
              {'name': 'Bank', 'username': 'sam', 'password': 'pw'},
            ]))!
            as Map<String, Object?>;
    final id = saved['id']! as String;
    await first.call('syncNow');
    expect(server.items[id]!.deleted, isFalse);
    // Another holds a newer entry under its id in a space
    final second = await signedIn(account, server);
    final at = second.vault.nowMs + 100000;
    await second.vault.applyReshaped(
      (lists) => Lists(
        logins: [Login(id: id, name: 'Bank', username: 'sam', password: 'pw', spaceId: SpaceWorld.space, addedAt: 1, updatedAt: at)],
      ),
    );

    await second.call('syncNow');
    await second.call('syncNow');

    expect(server.items[id]!.deleted, isFalse);
    expect(second.vault.lists.logins.single.spaceId, SpaceWorld.space);
  });
}
