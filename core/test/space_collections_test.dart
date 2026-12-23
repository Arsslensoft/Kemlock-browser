// Moving an item of a server space to another collection of the same space (SP-L1; the web vault's `recollect`): the item keeps its id
// and its space, the scope state names the new collection and the item is stamped changed, so the next run writes it there. It needs
// edit on both collections, and an item whose password or passkey key is hidden from the account stays hidden.
import 'package:kemlock_core/features/spaces/space_scope.dart' show spaceCollectionsOf, withSpaceCollections;
import 'package:kemlock_core/features/spaces/space_state.dart';
import 'package:kemlock_core/features/sync/kemlock/km_session.dart' show keyKemlockAccount;
import 'package:kemlock_core/features/sync/sync_merge.dart' show Lists;
import 'package:kemlock_core/models/item_link.dart';
import 'package:kemlock_core/models/login.dart';
import 'package:kemlock_core/models/otp_account.dart';
import 'package:kemlock_core/models/passkey.dart';
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/spaces_service.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:test/test.dart';

import 'chain_kit.dart';
import 'support.dart';
import 'taken_ids_sync_test.dart';

const password = 'correct horse battery staple';

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

void main() {
  final space = uuid(0x5a);
  final alice = Person(1); // Owner
  final bob = Person(2); // edit on everyone and on team, view on archive
  final hal = Person(3); // edit-hide-passwords on everyone and on team, edit on open
  final everyone = uuid(0xe0);
  final team = uuid(0xe1);
  final open = uuid(0xe2);
  final archive = uuid(0xe3);
  const spaceKey = KeyRef.space();
  final everyoneKey = KeyRef.collection(everyone);

  late SpaceState chain;
  late CoreService core;
  late SpacesService spaces;

  setUp(() async {
    chain =
        (ChainBuilder(space)
              ..create(alice)
              ..invite(alice, bob, grants: {everyone: CollectionPermission.edit})
              ..confirm(alice, bob)
              ..seal(alice, [spaceKey, everyoneKey])
              ..invite(alice, hal, grants: {everyone: CollectionPermission.editHidePasswords})
              ..confirm(alice, hal)
              ..seal(alice, [spaceKey, everyoneKey])
              ..collection(
                alice,
                team,
                grants: {'user:${bob.id}': CollectionPermission.edit, 'user:${hal.id}': CollectionPermission.editHidePasswords},
              )
              ..collection(alice, open, grants: {'user:${hal.id}': CollectionPermission.edit})
              ..collection(alice, archive, grants: {'user:${bob.id}': CollectionPermission.view}))
            .state;
    core = await startCore(MemoryArea());
    await core.call('createVault', [password]);
    spaces = core.sync.spaces;
    await core.vault.applySynced(
      Lists(
        logins: [
          Login(id: 'l1', name: 'Docs', username: 'sam', password: 'pw-1', websites: const ['docs.example'], spaceId: space, addedAt: 1),
        ],
        passkeys: [
          Passkey(
            id: 'p1',
            credentialId: 'Y3JlZA',
            rpId: 'orbit.test',
            rpName: 'Orbit',
            userHandle: 'dXNlci0x',
            userName: 'sam',
            userDisplayName: 'Sam',
            privateKey: 'a2V5',
            spaceId: space,
            addedAt: 1,
          ),
        ],
      ),
    );
  });

  void verifiedFor(Person person, {String? login, String? passkey}) =>
      spaces.report(space, person.id, chain, collections: {'l1': ?login, 'p1': ?passkey});

  Future<void> move(String kind, String id, String collection) => core.call('moveItem', [kind, id, space, collection]);

  Map<String, String> collections() => spaceCollectionsOf(core.sync.scopeStates[space]?.extra ?? const {});

  test('an editor of both puts an item in the other: same id and space, new collection, stamped changed', () async {
    verifiedFor(bob, login: everyone);
    final before = core.vault.lists.logins.single;

    await move('login', 'l1', team);

    final after = core.vault.lists.logins.single;
    expect((after.id, after.spaceId), ('l1', space));
    expect(after.changedAt, greaterThan(before.changedAt));
    expect(collections(), {'l1': team});
    // The item's view says where it is now
    final note = ((await core.call('logins'))! as List<Object?>).cast<Map<String, Object?>>().single['space']! as Map<String, Object?>;
    expect(note['collection'], team);
  });

  test('a move between owners gives an item a new id, and there and back never uses one twice', () async {
    verifiedFor(bob, login: everyone);
    final saved =
        (await core.call('saveLogin', [
              null,
              {
                'name': 'Mail',
                'username': 'sam',
                'password': 'pw-2',
                'websites': ['mail.example'],
              },
            ]))!
            as Map<String, Object?>;
    final first = saved['id']! as String;
    await core.call('rememberPick', ['mail.example', first]);
    final held = core.vault.lists;
    await core.vault.applySynced(
      Lists(
        logins: held.logins,
        passkeys: held.passkeys,
        accounts: [OtpAccount(id: uuid(0xc0), issuer: 'Mail', label: 'sam', secret: 'JBSWY3DPEHPK3PXP', linkedLoginId: first, addedAt: 1)],
      ),
    );
    List<String> mail() => [
      for (final login in core.vault.lists.logins)
        if (login.name == 'Mail') login.id,
    ];

    final there = (await core.call('moveItem', ['login', first, space, team]))! as String;

    // The old id is gone, to be deleted where it was; the collection chosen, and what named it, follow the new one
    expect(there, isNot(first));
    expect(mail(), [there]);
    expect(collections()[there], team);
    expect(core.vault.lists.accounts.single.linkedLoginId, there);
    expect(await core.call('picks', ['mail.example']), [there]);

    final back = (await core.call('moveItem', ['login', there, null, null]))! as String;

    expect({first, there, back}, hasLength(3));
    expect(mail(), [back]);
    expect(core.vault.lists.accounts.single.linkedLoginId, back);
    expect(await core.call('picks', ['mail.example']), [back]);
  });

  test('an id another owner holds is changed once a sync, and the item stays in its collection', () async {
    verifiedFor(bob, login: team);
    final extra = withSpaceCollections(const {}, {'l1': team});
    // The new id is made with a key of the account this browser holds
    await core.vault.vault.saveEncryptedValue(keyKemlockAccount, (await newAccount()).toJson(), core.vault.session!);
    spaces.startSync();

    final taken = await spaces.withIdsTaken(space, core.vault.lists, extra, ['l1']);

    final id = taken.ids['l1']!;
    expect(taken.lists.logins.single.id, id);
    // Without this the item would go to the space's first collection, which more members may read
    expect(spaceCollectionsOf(taken.extra), {id: team});
    // A server that refuses the new id too doesn't get it renamed again
    expect((await spaces.withIdsTaken(space, taken.lists, taken.extra, [id])).ids, isEmpty);
  });

  test('to the collection it is in already writes nothing', () async {
    verifiedFor(bob, login: everyone);
    final revision = core.vault.revision;

    await move('login', 'l1', everyone);

    expect(core.vault.revision, revision);
    expect(collections(), isEmpty);
  });

  test('to a collection the account may only view, or that is not in the space, is refused and leaves it', () async {
    verifiedFor(bob, login: everyone);

    await expectLater(move('login', 'l1', archive), failure('space_readOnly'));
    await expectLater(move('login', 'l1', uuid(0xff)), failure(CoreFailure.invalid));

    expect(collections(), isEmpty);
    expect(core.vault.lists.logins.single.changedAt, 1);
  });

  test('from a collection the account may only view is refused', () async {
    verifiedFor(bob, login: archive);
    await expectLater(move('login', 'l1', team), failure('space_readOnly'));
  });

  test('a space nobody checked this session is refused', () async {
    await expectLater(move('login', 'l1', team), failure('space_notChecked'));
  });

  test('a link a rename left behind waits for the space to be checked, and is not kept for an item only viewed', () async {
    final old = uuid(0x751);
    final next = uuid(0x752);
    Login linking(String id) =>
        Login(id: id, name: id, username: 'sam', password: 'pw', spaceId: space, addedAt: 1).withLinks([ItemLink(old)]);
    await core.vault.applySynced(
      Lists(
        logins: [
          Login(id: next, name: 'Bank', username: 'sam', password: 'pw', addedAt: 1),
          linking('l1'),
          linking('l2'),
        ],
      ),
    );
    await core.vault.expectRenames({old: next});
    List<String> linked(String id) => [for (final link in core.vault.lists.logins.firstWhere((login) => login.id == id).links) link.key];

    await spaces.finishRenames();

    expect(
      [linked('l1'), linked('l2')],
      [
        [old],
        [old],
      ],
    );
    expect(await core.vault.pendingLinks(), {old: next});

    spaces.report(space, bob.id, chain, collections: {'l1': everyone, 'l2': archive});
    await spaces.finishRenames();

    expect(
      [linked('l1'), linked('l2')],
      [
        [next],
        [old],
      ],
    );
    expect(await core.vault.pendingLinks(), isEmpty);
  });

  group('a password that is hidden from the account', () {
    test('goes to another collection that hides it, and stays in the space', () async {
      verifiedFor(hal, login: everyone);

      await move('login', 'l1', team);

      expect(core.vault.lists.logins.single.spaceId, space);
      expect(collections(), {'l1': team});
    });

    test('is not put where the account would read it', () async {
      verifiedFor(hal, login: everyone);

      await expectLater(move('login', 'l1', open), failure('space_hidden'));

      expect(collections(), isEmpty);
    });
  });

  group('a passkey whose key is hidden from the account', () {
    test('goes to another collection that hides it, and not to one that would give the key back', () async {
      verifiedFor(hal, passkey: everyone);

      await expectLater(move('passkey', 'p1', open), failure('space_passkeyKeyHidden'));
      await move('passkey', 'p1', team);

      expect(core.vault.lists.passkeys.single.spaceId, space);
      expect(collections(), {'p1': team});
    });
  });
}
