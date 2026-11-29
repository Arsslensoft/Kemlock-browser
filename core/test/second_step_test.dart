import 'package:kemlock_core/features/sync/kemlock/km_signin.dart';
import 'package:kemlock_extension_core/src/sync_service.dart';
import 'package:test/test.dart';

void main() {
  group('the Kemlock Server second step as the pages read it', () {
    test('lists each method once, the recovery code last, with nothing repeated', () {
      final view = kmSecondStepView(KmSecondStep.of(['totp', 'email', 'webauthn']));
      expect(view['methods'], ['authenticator', 'email', 'securityKey', 'recoveryCode']);
      expect(view['unsupported'], isEmpty);
    });

    test('names a method no page answers, and still offers the recovery code', () {
      final view = kmSecondStepView(KmSecondStep.of(['duo', 'yubikey']));
      expect(view['methods'], ['recoveryCode']);
      expect(view['unsupported'], containsAll(['duo', 'yubikey']));
    });

    test('an account whose methods the server can not answer gets the recovery code', () {
      final view = kmSecondStepView(KmSecondStep.of(const []));
      expect(view['methods'], ['recoveryCode']);
    });

    test('an enrolment offers the authenticator code and the recovery code only', () {
      final view = kmSecondStepView(KmSecondStep.of(['totp', 'email', 'webauthn']), enrolling: true);
      expect(view['methods'], ['authenticator', 'recoveryCode']);
      expect(view['unsupported'], containsAll(['email', 'webauthn']));
    });

    test('an enrolment with no authenticator still offers the recovery code', () {
      final view = kmSecondStepView(KmSecondStep.of(['recovery']), enrolling: true);
      expect(view['methods'], ['recoveryCode']);
    });
  });
}
