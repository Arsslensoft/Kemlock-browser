// A run that follows a change reads the server spaces it touched, and leaves the others (`SpacesService.runAll`).
import 'package:kemlock_core/features/spaces/space_runs.dart';
import 'package:kemlock_core/features/sync/sync_merge.dart';
import 'package:test/test.dart';

import 'space_chain_kit.dart';
import 'space_server_kit.dart';

void main() {
  late SpaceWorld world;
  setUpAll(() async => world = await SpaceWorld.make());

  test('after a change a space is read when it changed, here or there, and not otherwise', () async {
    final rig = await world.newRig();
    final (:core, :spaces, host: _) = await world.over(rig);
    final id = uuid(0x31);
    Lists holding(String password) => Lists(
      logins: [spaceLogin(id, name: 'Bank', password: password).inSpace(SpaceWorld.space)],
    );
    await core.vault.saveChanged((_) => holding('one'));

    // How often the space was read, by the reads of its chain
    var before = 0;
    Future<int> reads(SpaceItemsSeen? seen, {bool changed = true}) async {
      spaces.startSync();
      expect(await spaces.runAll(seen: seen, changed: changed), isFalse);
      expect(spaces.problems, isEmpty);
      expect(spaces.lastRunClean, isTrue);
      final now = rig.server.chainReads.length;
      final read = now - before;
      before = now;
      return read;
    }

    expect(await reads(const SpaceItemsSeen(cursor: '1')), isPositive, reason: 'the first run');
    expect(await reads(const SpaceItemsSeen(cursor: '2')), 0, reason: "a change of the vault's own items");
    expect(await reads(const SpaceItemsSeen(cursor: '3', bySpace: {})), 0);
    final theirs = SpaceItemsSeen(cursor: '4', bySpace: {SpaceWorld.space: 'x'});
    expect(await reads(theirs), isPositive, reason: 'an item of the space changed there');

    // As another page's write would leave it: the guard of a person's own edit is not what is tested here
    expect(await core.vault.applySynced(holding('two')), isTrue);
    expect(
      await reads(SpaceItemsSeen(cursor: '5', bySpace: {SpaceWorld.space: 'x'})),
      isPositive,
      reason: 'one changed here',
    );
    expect(await reads(SpaceItemsSeen(cursor: '6', bySpace: {SpaceWorld.space: 'x'})), 0);
    expect(spaces.lastRunOwed, isNull);

    expect(
      await reads(SpaceItemsSeen(cursor: '6', bySpace: {SpaceWorld.space: 'x'}), changed: false),
      isPositive,
      reason: 'Sync now',
    );
    expect(await reads(SpaceItemsSeen(cursor: '6', bySpace: {SpaceWorld.space: 'x'})), 0);
    expect(spaces.lastRunOwed, SpaceRuns.apart, reason: 'nothing explained the change, and all were just read');
    expect(await reads(null), isPositive, reason: "without the vault's own run");
  });
}
