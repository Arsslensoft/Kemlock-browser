// An edit form saves after a sync changed the item it was opened on: only what the person changed in the form is written, so what
// the other device did (a password, a field, a link) stays.
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';

void main() {
  late CoreService core;

  setUp(() async {
    core = await startCore(MemoryArea());
    await core.call('createVault', [password]);
  });

  Future<Map<String, Object?>> save(String kind, String? id, Map<String, Object?> input) async =>
      (await core.call(kind, [id, input]))! as Map<String, Object?>;

  Map<String, Object?> login(String secret, {String note = ''}) => {
    'name': 'Orbit',
    'username': 'sam',
    'password': secret,
    'websites': ['orbit.example'],
    if (note.isNotEmpty) 'note': note,
  };

  test('a password another device changed is not put back by a note edit', () async {
    final id = (await save('saveLogin', null, login('first')))['id']! as String;
    // The form opens on 'first'; a sync brings 'second'
    await save('saveLogin', id, login('second'));
    await save('saveLogin', id, {...login('first', note: 'typed here'), 'base': login('first')});
    final revealed = (await core.call('revealLogin', [id]))! as Map<String, Object?>;
    expect(revealed['password'], 'second');
    final listed = ((await core.call('logins', const []))! as List<Object?>).cast<Map<String, Object?>>();
    expect(listed.single['note'], 'typed here');
  });

  test('a field added elsewhere stays when the form adds another and changes one', () async {
    Map<String, Object?> text(String name, String value, [int? origin]) => {
      'name': name,
      'kind': 'text',
      'value': value,
      'origin': ?origin,
    };
    final id =
        (await save('saveLogin', null, {
              ...login('pw'),
              'fields': [text('One', '1')],
            }))['id']!
            as String;
    final opened = [text('One', '1', 0)];
    // Another device adds a field
    await save('saveLogin', id, {
      ...login('pw'),
      'fields': [text('One', '1', 0), text('Elsewhere', 'e')],
    });
    final saved = await save('saveLogin', id, {
      ...login('pw'),
      'base': login('pw'),
      'fields': [text('One', 'uno', 0), text('Here', 'h')],
      'fieldsBase': opened,
    });
    final fields = (saved['fields']! as List<Object?>).cast<Map<String, Object?>>();
    expect({for (final field in fields) field['name']: field['value']}, {'One': 'uno', 'Elsewhere': 'e', 'Here': 'h'});
  });
}
