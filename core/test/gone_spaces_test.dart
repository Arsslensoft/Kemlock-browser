// What a sync keeps of a move made while it ran.
import 'package:kemlock_core/features/spaces/space_scope.dart';
import 'package:kemlock_core/features/sync/sync_merge.dart';
import 'package:kemlock_extension_core/src/spaces_service.dart' show keepingMoves;
import 'package:test/test.dart';

const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';

void main() {
  group('a move made while a run was under way', () {
    ScopeState at(Map<String, String> collections) => ScopeState(known: ['a', 'b'], extra: withSpaceCollections(const {}, collections));

    test('is kept over what the run read', () {
      final kept = keepingMoves(at({'a': first, 'b': first}), started: at({'a': first, 'b': first}), held: at({'a': second, 'b': first}));
      expect(spaceCollectionsOf(kept.extra), {'a': second, 'b': first});
    });

    test('takes nothing from a state that did not move', () {
      final learned = at({'a': second});
      expect(keepingMoves(learned, started: at({'a': first}), held: at({'a': first})), same(learned));
    });
  });
}
