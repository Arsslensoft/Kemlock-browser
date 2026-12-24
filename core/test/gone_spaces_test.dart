// What becomes of a server space the server stops naming: removed from it, or it was deleted. And what a sync keeps of a move
// made while it ran.
import 'package:kemlock_core/features/spaces/space_scope.dart';
import 'package:kemlock_core/features/sync/sync.dart';
import 'package:kemlock_core/features/sync/sync_merge.dart';
import 'package:kemlock_core/models/secure_note.dart';
import 'package:kemlock_extension_core/src/spaces_service.dart' show goneSpaces, keepingMoves;
import 'package:test/test.dart';

const team = '3f1c2a9e-5b7d-4c1e-8a2b-9d4e6f708192';
const family = '4a2d3b0f-6c8e-4d2f-9b3c-0e5f7a819203';
const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';

SecureNote note(String id, {String? space = team}) => SecureNote(id: id, title: id, spaceId: space, addedAt: 1, updatedAt: 1);

ScopeState state(List<String> known) => ScopeState(known: known);

void main() {
  group('a space the server no longer names', () {
    test('goes with its few items', () {
      final found = goneSpaces(
        {
          team: state(['a', 'b']),
          family: state([]),
        },
        listed: {family},
        webdav: {},
        held: Lists(notes: [note('a'), note('b'), note('own', space: null)]),
      );
      expect(found.gone, [team]);
      expect(found.dropped, [team]);
    });

    test('waits for the person when it holds many, and an empty one still goes', () {
      final found = goneSpaces(
        {
          team: state(['a', 'b', 'c', 'd']),
          family: state([]),
        },
        listed: {},
        webdav: {},
        held: Lists(notes: [note('a'), note('b'), note('c'), note('d')]),
      );
      expect(found.gone, [team, family]);
      expect(found.dropped, [family]);
    });

    test('waits for the person over an item the server never had', () {
      final found = goneSpaces(
        {team: state([])},
        listed: {},
        webdav: {},
        held: Lists(notes: [note('a')]),
      );
      expect(found.dropped, isEmpty);
    });

    test('waits for the person once a few went in the last day', () {
      final found = goneSpaces(
        {
          team: state(['a', 'b']),
        },
        listed: {},
        webdav: {},
        held: Lists(notes: [note('a'), note('b')]),
        droppedLately: 2,
      );
      expect(found.dropped, isEmpty);
    });

    test('waits for the person over an item changed since the last run', () {
      final found = goneSpaces(
        {
          team: ScopeState(known: ['a'], lastSyncAt: 1),
        },
        listed: {},
        webdav: {},
        held: Lists(
          notes: [SecureNote(id: 'a', title: 'a', spaceId: team, addedAt: 1, updatedAt: 2)],
        ),
      );
      expect(found.dropped, isEmpty);
    });

    test('is never a WebDAV space, nor the vault’s own scope', () {
      final found = goneSpaces(
        {
          team: state(['a']),
          'personal': state([]),
        },
        listed: {},
        webdav: {team},
        held: Lists(notes: [note('a')]),
      );
      expect(found.gone, isEmpty);
    });
  });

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
