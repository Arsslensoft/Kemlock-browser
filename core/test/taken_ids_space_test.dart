// A whole space run from the extension against a server that refuses an id.
@TestOn('vm')
library;

import 'package:kemlock_core/crypto/account/encoding.dart' show Owner;
import 'package:kemlock_core/features/spaces/space_bridge.dart';
import 'package:kemlock_core/features/sync/kemlock/km_move.dart' show kmMovedId;
import 'package:kemlock_core/features/sync/sync.dart';
import 'package:kemlock_core/features/sync/sync_merge.dart';
import 'package:kemlock_core/features/sync/webdav.dart';
import 'package:kemlock_core/models/item_link.dart';
import 'package:kemlock_extension_core/src/spaces_service.dart' show spaceCacheKey;
import 'package:test/test.dart';

import 'space_chain_kit.dart';
import 'space_server_kit.dart';

void main() {
  late SpaceWorld world;

  setUpAll(() async => world = await SpaceWorld.make());

  for (final named in [true, false]) {
    test(
      'a whole space run sends the rest of a refused id, gives that one a new id, and is quiet after (${named ? 'named' : 'not named'})',
      () async {
        final rig = await world.newRig();
        final taken = uuid(0x701);
        final beside = uuid(0x702);
        rig.server
          ..namesTaken = named
          ..heldElsewhere = (id) => id == taken;
        final (:core, :spaces, host: _) = await world.over(rig);
        await core.vault.saveChanged(
          (lists) => Lists(
            logins: [
              spaceLogin(taken, name: 'Bank', password: 'pw').inSpace(SpaceWorld.space),
              spaceLogin(beside, name: 'Shop', password: 'pw').inSpace(SpaceWorld.space),
            ],
          ),
        );
        final renamed = <String, String>{};
        spaces.renamed = (ids) async => renamed.addAll(ids);
        spaces.startSync();
        List<String> held() => [for (final login in core.vault.lists.logins) login.id];

        // The first pass leaves the refused one out and renames it, and asks to go round again
        expect(await spaces.runAll(), isTrue);
        expect(renamed.keys, [taken]);
        final next = renamed[taken]!;
        // The id every device that sees the refusal makes, so none sends a second copy
        expect(next, kmMovedId(taken, Owner.space(SpaceWorld.space)));
        expect(held(), unorderedEquals([next, beside]));
        expect(rig.server.items.keys, [beside]);

        expect(await spaces.runAll(), isFalse);
        expect(rig.server.items.keys, unorderedEquals([beside, next]));
        expect(spaces.problems, isEmpty);

        final sent = rig.server.batchWrites.length;
        expect(await spaces.runAll(), isFalse);
        expect(rig.server.batchWrites.length, sent);
        expect(renamed.keys, [taken]);
      },
    );
  }

  test('a link a stopped rename left in a space is mended once the space is checked, and sent', () async {
    final rig = await world.newRig();
    final (:core, :spaces, host: _) = await world.over(rig);
    final old = uuid(0x711);
    final next = uuid(0x712);
    final linker = uuid(0x713);
    // The renamed entry was stored, the space's entry that names it was not
    await core.vault.applySynced(
      Lists(
        logins: [
          spaceLogin(next, name: 'Bank', password: 'pw'),
          spaceLogin(linker, name: 'Shop', password: 'pw').inSpace(SpaceWorld.space).withLinks([ItemLink(old)]),
        ],
      ),
    );
    await core.vault.expectRenames({old: next});
    List<String> linked() => [for (final link in core.vault.lists.logins.firstWhere((login) => login.id == linker).links) link.key];

    await spaces.finishRenames();

    expect(linked(), [old], reason: 'no space is checked yet');
    expect(await core.vault.pendingLinks(), {old: next});

    spaces.startSync();
    expect(await spaces.runAll(), isTrue, reason: 'what was mended is still to be sent');
    expect(linked(), [next]);
    expect(await core.vault.pendingLinks(), isEmpty);
    await spaces.runAll();
    expect(rig.server.items[linker]!.revision, 2);
  });

  test('a rename made before a space is checked is written down for the entry of it that names the old id', () async {
    final rig = await world.newRig();
    final (:core, spaces: _, host: _) = await world.over(rig);
    final old = uuid(0x731);
    final next = uuid(0x732);
    await core.vault.applySynced(
      Lists(
        logins: [
          spaceLogin(old, name: 'Bank', password: 'pw'),
          spaceLogin(uuid(0x733), name: 'Shop', password: 'pw').inSpace(SpaceWorld.space).withLinks([ItemLink(old)]),
        ],
      ),
    );

    await core.sync.spaces.renameVault({old: next});

    expect(await core.vault.pendingLinks(), {old: next});
  });

  test('without the account key a refused id waits for a later run', () async {
    final rig = await world.newRig();
    final (:core, :spaces, :host) = await world.over(rig);
    final taken = uuid(0x741);
    await core.vault.applySynced(
      Lists(
        logins: [spaceLogin(taken, name: 'Bank', password: 'pw').inSpace(SpaceWorld.space)],
      ),
    );
    host.keyless = true;
    spaces.startSync();

    expect(await spaces.newIdsFor(SpaceWorld.space, core.vault.lists, [taken]), isEmpty);
  });

  test('a run still under way at a sign-out writes no space cache back', () async {
    final rig = await world.newRig();
    final (:core, :spaces, host: _) = await world.over(rig);
    await core.vault.applySynced(
      Lists(
        logins: [spaceLogin(uuid(0x721), name: 'Bank', password: 'pw').inSpace(SpaceWorld.space)],
      ),
    );
    Future<Object?> cache() => core.vault.vault.loadEncryptedValue(spaceCacheKey(SpaceWorld.space), core.vault.session!);
    spaces.startSync();
    await spaces.runAll();
    expect(await cache(), isNotNull);
    var signedOut = false;
    rig.server.beforeManifest = () async {
      signedOut = true;
      await spaces.forgetServerSpaces();
    };

    await spaces.runAll();

    expect(signedOut, isTrue);
    expect(await cache(), isNull);
  });

  test('a refused id whose new id another device made already is joined with it, not sent twice', () async {
    final rig = await world.newRig();
    final taken = uuid(0x701);
    final next = kmMovedId(taken, Owner.space(SpaceWorld.space));
    rig.server.heldElsewhere = (id) => id == taken;
    final (:core, :spaces, host: _) = await world.over(rig);
    await core.vault.saveChanged(
      (lists) => Lists(
        logins: [
          spaceLogin(taken, name: 'Bank', password: 'pw').inSpace(SpaceWorld.space),
          spaceLogin(next, name: 'Bank', password: 'pw').inSpace(SpaceWorld.space),
        ],
      ),
    );
    spaces.startSync();

    await spaces.runAll();
    await spaces.runAll();

    expect([for (final login in core.vault.lists.logins) login.id], [next]);
    expect(rig.server.items.keys, [next]);
    expect(spaces.problems, isEmpty);
  });

  test('a whole WebDAV space move gets past an id the server holds, under a new one that what named it follows', () async {
    final rig = await world.newRig();
    final old = uuid(0x701);
    final other = uuid(0x702);
    final next = kmMovedId(old, Owner.space(SpaceWorld.space));
    rig.server.heldElsewhere = (id) => id == old;
    final (:core, :spaces, :host) = await world.over(rig);
    host.syncSettings = host.syncSettings.copyWith(
      spaces: [
        Space(
          id: SpaceWorld.space,
          name: 'Family',
          target: SyncTarget(
            dav: const DavAccount(url: 'https://dav.example.com/', username: 'u', password: 'p'),
            file: 'backmycodes-space-${SpaceWorld.space}.json',
            key: 'key',
          ),
          joinedAt: 0,
        ),
      ],
    );
    await core.vault.saveChanged(
      (lists) => Lists(
        logins: [
          spaceLogin(old, name: 'Bank', password: 'pw').inSpace(SpaceWorld.space),
          spaceLogin(other, name: 'Mail', password: 'pw').withLinks([ItemLink(old)]).inSpace(SpaceWorld.space),
        ],
      ),
    );
    final renamed = <String, String>{};
    spaces.renamed = (ids) async => renamed.addAll(ids);

    await spaces.moveDav(SpaceWorld.space);

    expect(renamed, {old: next});
    final logins = core.vault.lists.logins;
    expect([for (final login in logins) login.id], unorderedEquals([next, other]));
    expect([for (final link in logins.firstWhere((login) => login.id == other).links) link.key], [next]);
    expect(rig.server.items.keys, containsAll([next, other]));
    expect(rig.server.items.keys, isNot(contains(old)));
    expect(host.syncSettings.spaces.single.onServer?.state, SpaceCopy.bridged);
  });
}
