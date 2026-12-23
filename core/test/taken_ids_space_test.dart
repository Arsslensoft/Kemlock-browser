// A whole space run from the extension against a server that refuses an id.
@TestOn('vm')
library;

import 'package:kemlock_core/crypto/account/encoding.dart' show Owner;
import 'package:kemlock_core/features/sync/kemlock/km_move.dart' show kmMovedId;
import 'package:kemlock_core/features/sync/sync_merge.dart';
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
}
