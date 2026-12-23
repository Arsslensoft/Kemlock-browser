// A space whose server was restored from a backup: what is compared again (`restoredContact`), as the phone does it. The
// preview and the acceptance are Kemlock-core's (`restorePreview`, `acceptRestoredChain`) and tested there.
import 'package:kemlock_core/features/spaces/space_chain.dart';
import 'package:kemlock_core/features/spaces/space_state.dart';
import 'package:kemlock_extension_core/src/spaces/space_contact.dart';
import 'package:kemlock_extension_core/src/spaces_service.dart';
import 'package:test/test.dart';

import 'chain_kit.dart';

void main() {
  final alice = Person(1); // the maker, an Owner
  final bob = Person(2);
  final space = uuid(100);

  test('the maker compares someone after a restore, where first contact compared nobody', () {
    final chain = ChainBuilder(space)
      ..create(alice)
      ..invite(alice, bob)
      ..confirm(alice, bob);
    final state = chain.state;
    final first = firstContact(state: state, chain: chain.entries, account: alice.id);
    expect(first.kind, ContactKind.creator);

    final restored = restoredContact(first, state, chain.entries, alice.id);
    expect(restored.kind, ContactKind.pickOwner);
    expect(restored.candidates, [bob.id]);
  });

  test('a member is offered the Owners', () {
    final chain = ChainBuilder(space)
      ..create(alice)
      ..invite(alice, bob)
      ..confirm(alice, bob);
    final restored = restoredContact(const FirstContact(kind: ContactKind.vouched), chain.state, chain.entries, bob.id);
    expect(restored.kind, ContactKind.pickOwner);
    expect(restored.candidates, [alice.id]);
  });

  test('alone in the space, the own fingerprint as the space records it is compared', () {
    final chain = ChainBuilder(space)..create(alice);
    final state = chain.state;
    final restored = restoredContact(const FirstContact(kind: ContactKind.creator), state, chain.entries, alice.id);
    expect(restored.kind, ContactKind.compare);
    expect(restored.person, alice.id);
    expect(restored.bundle, state.member(alice.id)!.bundle);
  });

  test('a comparison that was due anyway stays as it was', () {
    final chain = ChainBuilder(space)
      ..create(alice)
      ..invite(alice, bob)
      ..confirm(alice, bob);
    final first = firstContact(state: chain.state, chain: chain.entries, account: bob.id);
    expect(first.kind, ContactKind.compare);
    expect(restoredContact(first, chain.state, chain.entries, bob.id), same(first));
  });
}
