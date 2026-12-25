// An invitation says who sent it: the space's own name opens only once this account is confirmed.
import 'package:test/test.dart';

import 'space_server_kit.dart';

void main() {
  late SpaceWorld world;

  setUpAll(() async => world = await SpaceWorld.make());

  Future<({Map<String, Object?> row, Map<String, Object?> contact})> invitation({required String invitedBy}) async {
    final rig = await world.newRig(invited: true);
    final over = await world.over(rig, invitedBy: invitedBy, inviterEmail: 'bob@example.com');
    final listing = await over.spaces.list();
    expect(listing['problem'], isNull);
    final row = (listing['server']! as List<Object?>).single! as Map<String, Object?>;
    return (row: row, contact: await over.spaces.contact(SpaceWorld.space));
  }

  test('names the account that the chain says invited this one', () async {
    final (:row, :contact) = await invitation(invitedBy: world.bob.id);
    expect(row['status'], 'invited');
    expect(row['inviter'], 'bob@example.com');
    expect(contact['inviter'], 'bob@example.com');
    expect(contact['personName'], 'bob@example.com');
  });

  test('does not give the email of anyone else beside the fingerprint to compare', () async {
    final (:row, :contact) = await invitation(invitedBy: world.alice.id);
    expect(row.containsKey('inviter'), isFalse);
    expect(contact.containsKey('inviter'), isFalse);
    expect(contact['personName'], world.bob.id.substring(0, 8));
  });

  test('a member on a new device is told whose digits to ask for, by the member list', () async {
    final rig = await world.newRig(invited: true);
    rig.chain.confirm(world.bob, world.alice);
    final names = {world.bob.id: 'Bob Reyes', world.alice.id: 'Alice Moreau'};
    final over = await world.over(rig, memberNames: names);

    final row = ((await over.spaces.list())['server']! as List<Object?>).single! as Map<String, Object?>;
    expect((row['status'], row['unnamed']), ('compare', true));
    final contact = await over.spaces.contact(SpaceWorld.space);
    expect((contact['personName'], contact['invited'], contact['unnamed']), ('Bob Reyes', false, true));

    final unknown = await world.over(rig);
    expect((await unknown.spaces.contact(SpaceWorld.space))['personName'], world.bob.id.substring(0, 8));
  });

  test('the last listing is asked of the server when there is none yet', () async {
    final rig = await world.newRig(invited: true);
    final over = await world.over(rig);

    expect((await over.spaces.list(refresh: false))['server'], hasLength(1));

    over.spaces.unload();
    expect((await over.spaces.list(refresh: false))['server'], hasLength(1), reason: 'the vault was locked and opened again');
  });
}
