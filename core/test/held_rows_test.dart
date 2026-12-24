// What a held item is looked at by before it is kept (`heldRows`): every value, with secrets marked, hidden ones not given
// out and private keys never.
import 'package:kemlock_extension_core/src/spaces_service.dart' show heldRows;
import 'package:test/test.dart';

const login = <String, Object?>{
  'id': '5c3e4d1a-7b9c-4e2f-8a1d-6f0e9c8b7a65',
  'name': 'Orbit',
  'username': 'sam',
  'password': 'p4ss',
  'websites': ['orbit.example.com'],
  'spaceId': '3f1c2a9e-5b7d-4c1e-8a2b-9d4e6f708192',
  'addedAt': 1,
  'colour': 'blue',
};

void main() {
  test('every value is a row, and what the account may see is given', () {
    final rows = heldRows(login, hidden: false);
    expect(rows, [
      {'field': 'name', 'value': 'Orbit'},
      {'field': 'username', 'value': 'sam'},
      {'field': 'password', 'value': 'p4ss', 'secret': true},
      {'field': 'website', 'value': 'orbit.example.com'},
      {'field': 'other', 'label': 'colour', 'value': 'blue'},
    ]);
  });

  test('a secret a grant hides is not given out', () {
    final rows = heldRows(login, hidden: true);
    expect(rows.singleWhere((row) => row['field'] == 'password'), {'field': 'password', 'value': '', 'secret': true, 'withheld': true});
    expect(rows.toString(), isNot(contains('p4ss')));
  });

  test('a private key and a file’s key are never given out', () {
    final rows = heldRows({
      'name': 'ssh',
      'private': 'PRIVATE-BYTES',
      'attachments': [
        {'name': 'a.pdf', 'key': 'FILE-KEY'},
      ],
    }, hidden: false);
    expect(rows.toString(), isNot(contains('PRIVATE-BYTES')));
    expect(rows.toString(), isNot(contains('FILE-KEY')));
    expect(rows.map((row) => row['field']), ['name', 'other', 'file']);
  });
}
