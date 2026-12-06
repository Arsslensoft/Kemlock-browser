import 'package:kemlock_core/features/reports/report_types.dart';
import 'package:kemlock_core/models/backup_service.dart';
import 'package:kemlock_core/models/json.dart' show unset;
import 'package:kemlock_core/models/key_account.dart';
import 'package:kemlock_core/models/login.dart';
import 'package:kemlock_core/models/otp_account.dart';
import 'package:kemlock_extension_core/src/health.dart';
import 'package:kemlock_extension_core/src/views.dart';
import 'package:test/test.dart';

void main() {
  const totp = OtpAccount(
    id: 'a',
    type: OtpType.totp,
    issuer: 'Orbit',
    label: 'sam@orbit.test',
    secret: 'JBSWY3DPEHPK3PXP',
    websites: ['orbit-cloud.com'],
    tags: ['work'],
    addedAt: 1,
  );

  test('a code view names the account and holds no secret', () {
    final view = codeView(totp, order: 3, loginId: 'l', backupCodesLeft: 4);
    expect(view, {
      'id': 'a',
      'issuer': 'Orbit',
      'account': 'sam@orbit.test',
      'type': 'totp',
      'digits': 6,
      'period': 30,
      'tags': ['work'],
      'order': 3,
      'onSecurityKey': false,
      'websites': ['orbit-cloud.com'],
      'ownWebsites': ['orbit-cloud.com'],
      'loginId': 'l',
      'backupCodesLeft': 4,
      'fields': <Object?>[],
      'links': 0,
    });
    expect(view.values.join(), isNot(contains('JBSWY3DPEHPK3PXP')));
  });

  test('a code and backup codes carry their note, so an edit page does not start with a blank one', () {
    expect(codeView(totp.copyWith(note: 'Recovery in the safe'), order: 0)['note'], 'Recovery in the safe');
    expect(codeView(totp, order: 0).containsKey('note'), isFalse);
    expect(codeView(totp.copyWith(note: '  '), order: 0).containsKey('note'), isFalse);
    const service = BackupService(id: 's', serviceName: 'Orbit', codes: [], note: 'Printed', addedAt: 1);
    expect(backupView(service)['note'], 'Printed');
    expect(backupView(service.copyWith(note: unset)).containsKey('note'), isFalse);
  });

  test('an account on a security key is named, never computed', () {
    final view = keyAccountView(const KeyAccount(id: 'k', device: 'd', name: 'Orbit', label: 'sam', addedAt: 1), order: 0);
    expect(view['onSecurityKey'], isTrue);
    expect(view.containsKey('secret'), isFalse);
  });

  test('a live code ends with its window; a counter code has no end', () {
    final live = liveCode(totp, 1700000000000);
    expect(live['id'], 'a');
    expect(live['code'], matches(RegExp(r'^\d{6}$')));
    expect(live['expiresAt'], (1700000000 ~/ 30 + 1) * 30 * 1000);
    final hotp = liveCode(totp.copyWith(type: OtpType.hotp, counter: 3), 1700000000000);
    expect(hotp.containsKey('expiresAt'), isFalse);
  });

  test('a login view holds no password, and says how strong the estimator found it', () {
    const login = Login(id: 'l', name: 'Orbit', username: 'sam', password: 'Correct-Horse-9!', websites: ['orbit-cloud.com'], addedAt: 1);
    final view = loginView(login, order: 0, health: LoginHealth.empty, strength: 4);
    expect(view['hasPassword'], isTrue);
    expect(view['strength'], 4);
    expect(view['username'], 'sam');
    expect(view.values.join(), isNot(contains('Correct-Horse')));
    expect((view['health']! as Map<String, Object?>)['ignored'], isFalse);
  });

  test('a login view names the findings it is in, and keeps a hidden password\'s strength out', () {
    const login = Login(id: 'l', name: 'Orbit', username: 'sam', password: 'Correct-Horse-9!', websites: ['orbit-cloud.com'], addedAt: 1);
    final health = LoginHealth.of(
      ReportResult(
        findings: [
          Finding(kind: FindingKind.reused, itemIds: ['l', 'm']),
          Finding(kind: FindingKind.unsecured, itemIds: ['l']),
          Finding(kind: FindingKind.noTwoStep, itemIds: ['m']),
        ],
      ),
    );
    final shown = loginView(login, order: 0, health: health, strength: 1)['health']! as Map<String, Object?>;
    expect(shown['reused'], isTrue);
    expect(shown['unsecured'], isTrue);
    expect(shown['withoutItsCode'], isFalse);
    expect(shown.containsKey('breached'), isFalse);
    expect(loginView(login, order: 0, health: health, strength: 1, hidden: true).containsKey('strength'), isFalse);
  });

  test('a dismissal of the two-step finding shows as ignored', () {
    final login = const Login(id: 'l', name: 'Orbit', username: 'sam', password: 'x', websites: ['orbit-cloud.com'], addedAt: 1).copyWith(
      extra: {
        'healthIgnore': {
          'noTwoStep': {'at': 5, 'context': ''},
        },
      },
    );
    expect((loginView(login, order: 0, health: LoginHealth.empty)['health']! as Map<String, Object?>)['ignored'], isTrue);
  });
}
