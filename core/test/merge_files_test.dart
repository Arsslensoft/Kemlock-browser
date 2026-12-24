// A merge removes copies, and the server deletes a removed item's files with it: what the item that stays takes from a copy has
// to be on this device first, or the merge does not happen.
import 'dart:typed_data';

import 'package:kemlock_core/features/sync/sync_merge.dart' show Lists;
import 'package:kemlock_core/models/secure_note.dart';
import 'package:kemlock_core/models/trash.dart';
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:test/test.dart';

import 'support.dart';

const file = NoteAttachment(
  id: 'AAAAAAAAAAAAAAAAAAAAAA',
  name: 'scan.pdf',
  size: 3,
  key: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
  addedAt: 1,
  extra: {'kemlockFile': 'file-1'},
);
final copy = SecureNote(id: 'n1', title: 'Router', attachments: const [file], addedAt: 1, updatedAt: 1);

void main() {
  late CoreService core;

  setUp(() async {
    core = await startCore(MemoryArea());
    await core.call('createVault', ['correct horse battery staple']);
  });

  test('a copy’s file that is nowhere this device can reach stops the merge', () async {
    await expectLater(
      core.itemFiles.holdHere(copy, const [file]),
      throwsA(isA<CoreFailure>().having((e) => e.code, 'code', 'mergeFileMissing')),
    );
  });

  test('a copy’s file that is held here needs nothing fetched', () async {
    await core.sync.fileBlobs.writeSealed(core.vault.registry.active, file.id, Uint8List.fromList([1, 2, 3]));
    await core.itemFiles.holdHere(copy, const [file]);
  });

  test('a merge made through the core stops while a copy’s file can’t be had, and removes nothing', () async {
    await core.vault.saveChanged(
      (lists) => Lists(
        notes: [
          // Notes are matched by their text
          SecureNote(id: 'n1', title: 'Router', text: 'behind the door', addedAt: 1, updatedAt: 1),
          SecureNote(id: 'n2', title: 'Router', text: 'behind the door', attachments: const [file], addedAt: 2, updatedAt: 2),
        ],
      ),
    );
    final found = (await core.call('duplicates'))! as Map<String, Object?>;
    final group = (found['groups']! as List<Object?>).single! as Map<String, Object?>;
    await expectLater(
      core.call('duplicateMerge', [group['key'], 'n1', <String, Object?>{}]),
      throwsA(isA<CoreFailure>().having((e) => e.code, 'code', 'mergeFileMissing')),
    );
    expect(core.vault.lists.notes.where((note) => !note.isTrashed), hasLength(2));
  });
}
