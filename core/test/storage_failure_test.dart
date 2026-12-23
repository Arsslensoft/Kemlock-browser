import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:test/test.dart';

/// Refuses writes of the keys in [full], as an area over its quota refuses a large value and takes a small one.
class FullArea extends MemoryArea {
  final full = <String>{};

  @override
  Future<void> write(String key, String value) async {
    if (full.contains(key)) throw StateError('QUOTA_BYTES quota exceeded');
    await super.write(key, value);
  }
}

void main() {
  test('nothing written after a refused write reaches storage before it', () async {
    final area = FullArea()..full.add('items');
    final storage = OrderedPreferences(AreaPreferences(area));
    await expectLater(storage.set('items', 'one'), throwsStateError);
    await expectLater(storage.set('known', 'one'), throwsStateError);
    await expectLater(storage.set('items', 'one, two'), throwsStateError);
    expect(area.values, isEmpty);
    expect(storage.failed, isTrue);
    expect(storage.failures, 3);

    area.full.clear();
    await storage.retry();
    expect(area.values, {'items': 'one, two', 'known': 'one'});
    expect(storage.failed, isFalse);
  });

  test('a removal goes through, and drops what was held for its key', () async {
    final area = FullArea()..full.add('items');
    final storage = OrderedPreferences(AreaPreferences(area));
    area.values['other'] = 'x';
    await expectLater(storage.set('items', 'one'), throwsStateError);
    await storage.remove('items');
    await storage.remove('other');
    expect(area.values, isEmpty);
    expect(storage.failed, isFalse);
  });
}
