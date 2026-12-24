// What the security report found about each login, for the rows and pages of the popup: the engine is Klavidor-core's
// (`features/reports/report_engine.dart`, docs/security-reports.md), which this only reads. The report is worked out from the open
// vault's logins, and never stored; the dismissals it honours are the items' own (`healthIgnore`) and this device's.
import 'package:kemlock_core/features/reports/report_types.dart';

/// The findings each login is in, by login id, as the kinds of `FindingKind`.
class LoginHealth {
  const LoginHealth(this._kinds);

  /// The login-by-login view of [result]: a finding that names several logins (a reused password) is in each of them.
  factory LoginHealth.of(ReportResult result) {
    final kinds = <String, Set<String>>{};
    for (final finding in result.findings) {
      for (final id in finding.itemIds) {
        (kinds[id] ??= {}).add(finding.kind);
      }
    }
    return LoginHealth(kinds);
  }

  static const empty = LoginHealth({});

  final Map<String, Set<String>> _kinds;

  /// The kinds of finding [id] is in, none for a login with no finding.
  Set<String> of(String id) => _kinds[id] ?? const {};
}
