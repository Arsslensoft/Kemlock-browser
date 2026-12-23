// A merge removes copies, and the server deletes a removed item's files with it: what the item that stays takes from a copy has
// to be on this device first, or the merge does not happen.
import 'dart:typed_data';

import 'package:kemlock_core/models/secure_note.dart';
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
}
