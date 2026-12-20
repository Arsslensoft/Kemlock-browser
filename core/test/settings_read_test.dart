// What the vault reads back of the settings it stored, whatever version wrote them.
import 'package:kemlock_extension_core/src/vault_service.dart' show readSettings;
import 'package:test/test.dart';

void main() {
  group('settings stored before the list on focus', () {
    test('follow the buttons: with them turned off, the list on focus is off too', () {
      final settings = readSettings({'buttonsOnPages': false, 'autoLockMinutes': 15});
      expect(settings['buttonsOnPages'], isFalse);
      expect(settings['listOnFocus'], isFalse);
      expect(settings['autoLockMinutes'], 15);
    });

    test('keep the defaults when the buttons were left on, or the vault stored nothing', () {
      expect(readSettings({'buttonsOnPages': true})['listOnFocus'], isTrue);
      expect(readSettings({'autoLockMinutes': 15})['listOnFocus'], isTrue);
      expect(readSettings(null)['listOnFocus'], isTrue);
      expect(readSettings(null)['buttonsOnPages'], isTrue);
    });

    test('keep a choice made since: the stored list on focus wins', () {
      expect(readSettings({'buttonsOnPages': false, 'listOnFocus': true})['listOnFocus'], isTrue);
      expect(readSettings({'buttonsOnPages': false, 'listOnFocus': false})['listOnFocus'], isFalse);
    });

    test('are not what a change on top of the settings in memory is: turning the buttons off alone leaves the list as it is', () {
      final memory = readSettings(null);
      final changed = readSettings({'buttonsOnPages': false}, memory);
      expect(changed['buttonsOnPages'], isFalse);
      expect(changed['listOnFocus'], isTrue);
    });
  });
}
