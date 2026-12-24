// Passkeys in shared spaces over a fake browser (docs/space-passkeys.md in Klavidor-core): a passkey moves into a space and out of it,
// and a member signs in with it only as the verified chain says: confirmed, with access to its collection, while the policy "Members
// can use shared passkeys" is on; read-only members and members whose passwords are hidden may, and nobody may without a verified
// chain. The key is never in a view, and goes back to the vault only to a member who may be given it.
import 'package:kemlock_core/features/spaces/space_state.dart';
import 'package:kemlock_core/features/sync/sync_merge.dart' show Lists;
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/passkey_service.dart';
import 'package:kemlock_extension_core/src/spaces_service.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:test/test.dart';

import 'chain_kit.dart';
import 'support.dart';

const password = 'correct horse battery staple';
const challenge = 'a2VtbG9jay1maXh0dXJlLWNoYWxsZW5nZQ';

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

Future<List<Map<String, Object?>>> list(CoreService core, String method, [List<Object?> args = const []]) async =>
    ((await core.call(method, args))! as List<Object?>).cast<Map<String, Object?>>();

void main() {
  final space = uuid(0x5a);
  final alice = Person(1); // Owner
  final bob = Person(2); // Member: edit on everyone
  final erin = Person(3); // Member: view on everyone
  final gus = Person(4); // Member: view-hide-passwords on everyone
  final everyone = uuid(0xe0);
  const spaceKey = KeyRef.space();
  final everyoneKey = KeyRef.collection(everyone);

  ChainBuilder builder() => ChainBuilder(space)
    ..create(alice)
    ..invite(alice, bob, grants: {everyone: CollectionPermission.edit})
    ..confirm(alice, bob)
    ..seal(alice, [spaceKey, everyoneKey])
    ..invite(alice, erin, grants: {everyone: CollectionPermission.view})
    ..confirm(alice, erin)
    ..seal(alice, [spaceKey, everyoneKey])
    ..invite(alice, gus, grants: {everyone: CollectionPermission.viewHidePasswords})
    ..confirm(alice, gus)
    ..seal(alice, [spaceKey, everyoneKey]);

  late SpaceState open;
  late SpaceState closed;
  late CoreService core;
  late SpacesService spaces;
  late String id;

  Future<String> makePasskey() async {
    final made =
        (await core.call('createPasskey', [
              {
                'rp': {'id': 'orbit.test', 'name': 'Orbit'},
                'user': {'id': 'dXNlci0x', 'name': 'sam@orbit.test', 'displayName': 'Sam'},
                'challenge': challenge,
                'pubKeyCredParams': [
                  {'type': 'public-key', 'alg': -7},
                ],
              },
              'https://app.orbit.test',
            ]))!
            as Map<String, Object?>;
    return made['passkeyId']! as String;
  }

  /// The passkey as a sync would leave it: in the space, with this person's chain verified (or none).
  Future<void> inSpace({SpaceState? chain, Person? who}) async {
    await core.vault.saveChanged((lists) => Lists(passkeys: [for (final p in lists.passkeys) p.inSpace(space)]));
    if (chain != null) spaces.report(space, who!.id, chain, collections: {id: everyone});
  }

  Future<List<Object?>> found() async => (await core.call('findPasskeys', ['orbit.test', <String>[]]))! as List<Object?>;

  setUp(() async {
    open = builder().state;
    closed = (builder()..policies(alice, {'noPasskeyUse': true})).state;
    core = await startCore(MemoryArea());
    await core.call('createVault', [password]);
    spaces = core.sync.spaces;
    id = await makePasskey();
  });

  test('a passkey of the vault is listed with no space and no canUse, and moves with the spaces’ methods', () async {
    final view = (await list(core, 'passkeys')).single;
    expect(view.containsKey('space'), isFalse);
    expect(view.containsKey('canUse'), isFalse);
    expect(view.containsKey('privateKey'), isFalse);
    expect(CoreService.methods, contains('moveItem'));
  });

  group('members who may sign in', () {
    for (final (name, person) in [('an editor', bob), ('a read-only member', erin), ('a member whose passwords are hidden', gus)]) {
      test('$name is offered the passkey, sees where it is and signs with it', () async {
        await inSpace(chain: open, who: person);
        final view = (await list(core, 'passkeys')).single;
        expect(view['canUse'], isTrue);
        expect(view['space'], containsPair('id', space));
        expect(await found(), hasLength(1));
        final before = core.vault.lists.passkeys.single.changedAt;
        final signed = (await core.call('signPasskey', [id, challenge, 'https://app.orbit.test']))! as Map<String, Object?>;
        expect(signed['id'], view['credentialId']);
        // Signing in changes nothing: this passkey's counter is 0, so the item is not written
        expect(core.vault.lists.passkeys.single.changedAt, before);
      });
    }

    test('a counter is kept by an editor only, and a read-only member still signs in', () async {
      await core.vault.updatePasskeys((held) => [for (final p in held) p.copyWith(signCount: 7)]);
      await inSpace(chain: open, who: erin);
      final refused = (await core.call('signPasskey', [id, challenge, 'https://app.orbit.test']))! as Map<String, Object?>;
      expect(refused.containsKey('counterSaved'), isFalse);
      expect(core.vault.lists.passkeys.single.signCount, 7);
      spaces.report(space, bob.id, open, collections: {id: everyone});
      final kept = (await core.call('signPasskey', [id, challenge, 'https://app.orbit.test']))! as Map<String, Object?>;
      expect(kept['counterSaved'], isTrue);
      expect(core.vault.lists.passkeys.single.signCount, 8);
    });

    test('only an editor changes it', () async {
      await inSpace(chain: open, who: erin);
      expect((await list(core, 'passkeys')).single['space'], containsPair('canEdit', false));
      await expectLater(core.call('deletePasskey', [id]), failure('space_readOnly'));
      spaces.report(space, bob.id, open, collections: {id: everyone});
      expect((await list(core, 'passkeys')).single['space'], containsPair('canEdit', true));
    });
  });

  test('the view says whether the key may go back to the vault, and never holds it', () async {
    await inSpace(chain: open, who: gus);
    var note = (await list(core, 'passkeys')).single['space']! as Map<String, Object?>;
    expect(note['keyHidden'], isTrue, reason: 'their grant hides passwords');
    spaces.report(space, bob.id, open, collections: {id: everyone});
    note = (await list(core, 'passkeys')).single['space']! as Map<String, Object?>;
    expect(note['keyHidden'], isFalse);
    expect(note['canEdit'], isTrue);
    expect((await list(core, 'passkeys')).single.containsKey('privateKey'), isFalse);
  });

  group('members and devices that may not', () {
    test('nobody signs in while the policy is off, an editor included, though the passkey stays listed', () async {
      await inSpace(chain: closed, who: bob);
      final view = (await list(core, 'passkeys')).single;
      expect(view['canUse'], isFalse);
      expect(await found(), isEmpty);
      await expectLater(core.call('signPasskey', [id, challenge, 'https://app.orbit.test']), failure(PasskeyFailures.notAllowed));
    });

    test('a space whose chain this session has not verified gives nothing', () async {
      await inSpace();
      expect((await list(core, 'passkeys')).single['canUse'], isFalse);
      expect(await found(), isEmpty);
      await expectLater(core.call('signPasskey', [id, challenge, 'https://app.orbit.test']), failure(PasskeyFailures.notAllowed));
    });

    test('a space whose fingerprint was not compared gives nothing', () async {
      await inSpace();
      spaces.report(space, bob.id, open);
      expect(await found(), isEmpty);
    });

    test('a member with no grant of its collection gets nothing', () async {
      await inSpace();
      // The Owner made the first collection, so holds a grant of it: a member who holds a grant of another collection only has none here
      spaces.report(space, erin.id, open, collections: {id: uuid(0xe1)});
      expect(await found(), isEmpty);
    });
  });

  group('moving', () {
    test('into a space puts it there, and out again keeps the same key and credential', () async {
      final before = core.vault.lists.passkeys.single;
      spaces.report(space, bob.id, open, collections: {id: everyone});
      final there = (await core.call('moveItem', ['passkey', id, space, everyone]))! as String;
      expect(core.vault.lists.passkeys.single.spaceId, space);
      // Under a new id: the server keeps the old one for the vault that first wrote it
      expect(there, isNot(id));
      expect(core.vault.lists.passkeys.single.id, there);
      await core.call('moveItem', ['passkey', there, null, null]);
      final after = core.vault.lists.passkeys.single;
      expect(after.spaceId, isNull);
      expect((after.credentialId, after.privateKey), (before.credentialId, before.privateKey));
    });

    test('into a space nobody checked is refused', () async {
      await expectLater(core.call('moveItem', ['passkey', id, space, null]), failure('space_notChecked'));
    });

    test('into a space that has shut its passkeys is refused', () async {
      spaces.report(space, bob.id, closed, collections: {id: everyone});
      await expectLater(core.call('moveItem', ['passkey', id, space, everyone]), failure('space_passkeysClosed'));
      expect(core.vault.lists.passkeys.single.spaceId, isNull);
    });

    test('out of a space is refused to a member whose passwords are hidden, and to one of a space that forbids exports', () async {
      await inSpace(chain: open, who: gus);
      await expectLater(core.call('moveItem', ['passkey', id, null, null]), failure('space_passkeyKeyHidden'));
      final noExport = (builder()..policies(alice, {'disableExport': true})).state;
      spaces.report(space, bob.id, noExport, collections: {id: everyone});
      await expectLater(core.call('moveItem', ['passkey', id, null, null]), failure('space_passkeyKeyHidden'));
      expect(core.vault.lists.passkeys.single.spaceId, space);
    });

    test('out of a space nobody checked is refused: the key may not be taken on a guess', () async {
      await inSpace();
      await expectLater(core.call('moveItem', ['passkey', id, null, null]), failure('space_passkeyKeyHidden'));
    });
  });
}
