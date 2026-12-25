// The security reports' one entry (src/shared/reports-api.ts): a method name and its JSON arguments in, a JSON value out, as
// `CoreService.call` has it. The work is in vault_reports.dart; this reads the arguments and checks the vault is open, except for the
// strength estimator, which a master password's meter asks before a vault exists.
import 'failure.dart';
import 'spaces_service.dart';
import 'vault_service.dart';

class ReportsService {
  ReportsService(this.vault, this.spaces);

  final VaultService vault;
  final SpacesService spaces;

  /// The methods this answers, by name (each is a method of `ReportsCoreApi` in src/shared/reports-api.ts).
  static const methods = {
    'securityReport',
    'openFindings',
    'dismissFinding',
    'restoreFinding',
    'switchToHttps',
    'reportSettings',
    'saveReportSettings',
    'decideLeakCheck',
    'checkNow',
    'passwordStrength',
    // The space reports and the change-password requests (space_reports.dart)
    'spaceReportSpaces',
    'spaceReport',
    'setCriticalSite',
    'resetCriticalSites',
    'requestPasswordChange',
  };

  static String _string(List<Object?> args, int at) {
    final value = at < args.length ? args[at] : null;
    if (value is! String) throw CoreFailure(CoreFailure.invalid, 'argument ${at + 1} is not text');
    return value;
  }

  static bool _bool(List<Object?> args, int at) {
    final value = at < args.length ? args[at] : null;
    if (value is! bool) throw CoreFailure(CoreFailure.invalid, 'argument ${at + 1} is not true or false');
    return value;
  }

  static Map<String, Object?> _object(List<Object?> args, int at) {
    final value = at < args.length ? args[at] : null;
    if (value is! Map<String, Object?>) throw CoreFailure(CoreFailure.invalid, 'argument ${at + 1} is not an object');
    return value;
  }

  static List<String> _strings(List<Object?> args, int at) {
    final value = at < args.length ? args[at] : null;
    if (value == null) return const [];
    if (value is! List<Object?> || value.any((item) => item is! String)) {
      throw CoreFailure(CoreFailure.invalid, 'argument ${at + 1} is not a list of text');
    }
    return value.cast<String>();
  }

  /// Answers [method] with [args], the JSON values `ReportsCoreApi`'s method takes in order; the result is JSON.
  Future<Object?> call(String method, List<Object?> args) async {
    if (method == 'passwordStrength') return vault.passwordStrength(_string(args, 0), _strings(args, 1));
    vault.requireSession();
    switch (method) {
      case 'securityReport':
        return vault.securityReportView();
      case 'openFindings':
        return vault.openFindings();
      case 'dismissFinding':
        await vault.dismissFinding(_string(args, 0));
        return null;
      case 'restoreFinding':
        await vault.restoreFinding(_string(args, 0));
        return null;
      case 'switchToHttps':
        return vault.switchToHttps(_string(args, 0));
      case 'reportSettings':
        return vault.reportSettingsView();
      case 'saveReportSettings':
        final patch = _object(args, 0);
        final leakCheck = patch['leakCheck'];
        final listRefresh = patch['listRefresh'];
        final oldPasswordDays = patch['oldPasswordDays'];
        return vault.changeReportSettings(
          leakCheck: leakCheck is bool ? leakCheck : null,
          listRefresh: listRefresh is bool ? listRefresh : null,
          oldPasswordDays: oldPasswordDays is num && oldPasswordDays == oldPasswordDays.toInt() ? oldPasswordDays.toInt() : null,
        );
      case 'decideLeakCheck':
        return vault.decideLeakCheck(_bool(args, 0));
      case 'checkNow':
        return vault.checkNow();
      case 'spaceReportSpaces':
        return spaces.reportSpaces();
      case 'spaceReport':
        return spaces.spaceReport(_string(args, 0));
      case 'setCriticalSite':
        return spaces.setCriticalSite(_string(args, 0), _string(args, 1), _bool(args, 2));
      case 'resetCriticalSites':
        return spaces.resetCriticalSites(_string(args, 0));
      case 'requestPasswordChange':
        return spaces.requestPasswordChange(_string(args, 0), _string(args, 1));
    }
    throw CoreFailure(CoreFailure.invalid, 'no such method: $method');
  }
}
