// What this browser takes once a WebDAV space has moved to Klavidor Server: the server's copy, and everything done here while the
// move was running, which that copy was made without.
import 'package:kemlock_core/features/sync/sync_merge.dart';
import 'package:kemlock_core/models/secure_note.dart';
import 'package:kemlock_extension_core/src/spaces_service.dart' show takeMovedSpace;
import 'package:test/test.dart';

SecureNote note(String id, String title, {String? space = 'team', int updatedAt = 10}) =>
    SecureNote(id: id, title: title, spaceId: space, addedAt: 1, updatedAt: updatedAt);

Map<String, String> titles(Lists lists) => {for (final n in lists.notes) n.id: n.title};

void main() {
  final start = Lists(notes: [note('kept', 'Kept'), note('changed', 'Old'), note('deleted', 'Gone soon')]);
  // What the server holds after the move: what the move read, under the server space's id
  final merged = Lists(notes: [for (final n in start.notes) note(n.id, n.title, space: '3f1c2a9e-5b7d-4c1e-8a2b-9d4e6f708192')]);

  test('takes the server’s copy when nothing changed here', () {
    final held = Lists(notes: [note('own', 'Mine', space: null), ...start.notes]);
    final after = takeMovedSpace(held, 'team', start, merged, now: 100);
    expect(titles(after), {'own': 'Mine', 'kept': 'Kept', 'changed': 'Old', 'deleted': 'Gone soon'});
    expect(after.notes.where((n) => n.id != 'own').map((n) => n.spaceId).toSet(), {'team'});
  });

  test('keeps what was added, changed and deleted while the move ran', () {
    final held = Lists(
      notes: [
        note('own', 'Mine', space: null),
        note('kept', 'Kept'),
        note('changed', 'New', updatedAt: 50),
        note('added', 'Added', updatedAt: 60),
      ],
    );
    final after = takeMovedSpace(held, 'team', start, merged, now: 100);
    expect(titles(after), {'own': 'Mine', 'kept': 'Kept', 'changed': 'New', 'added': 'Added'});
  });

  test('keeps what an earlier round sent deleted, though the last round read the space without it', () {
    final read = Lists(notes: [note('kept', 'Kept'), note('changed', 'Old')]);
    final after = takeMovedSpace(read, 'team', read, merged, now: 100, known: ['kept', 'changed', 'deleted']);
    expect(titles(after), {'kept': 'Kept', 'changed': 'Old'});
  });
}
