// The breach alerts of the services of the vault's codes and backup-code lists (docs/plans/add-vault-tools.md, and the app's
// breach-alerts), from the list of breaches the extension ships and, while the synced list refresh is on, the list Have I Been Pwned
// keeps now. The same list is the one the security report matches logins against (vault_reports.dart). Nothing from the vault goes out:
// the list is asked for the same way from everyone. "Check now" and the report settings are the security reports' (reports_service.dart).
import 'package:kemlock_core/features/breaches/breach_scan.dart';
import 'package:kemlock_core/models/backup_service.dart';
import 'package:kemlock_core/models/otp_account.dart';

import 'failure.dart';
import 'tools_service.dart' show listsWith;
import 'vault_service.dart';

class BreachTools {
  BreachTools(this.vault);

  final VaultService vault;

  /// The alerts of the vault's services: each breach listed after an entry of that service was added and not marked dealt with, with
  /// the entries it concerns. Asks the lists' sources for newer ones first, at most once a day, while the synced refresh is on.
  Future<Map<String, Object?>> view() async {
    final on = vault.reportSettings.listRefresh.value;
    if (on) {
      final stored = await vault.withListsRefresh((refresh) => refresh.run(vault.listsInUse, listRefresh: true, offline: false));
      if (stored.isNotEmpty) vault.listsChanged();
    }
    final list = vault.listsInUse.breaches.toBreachList();
    final lists = vault.lists;
    final findings = scanBreaches(lists.accounts, lists.backupServices, list);
    return {
      'alerts': [
        for (final alert in findings.alerts)
          {
            'name': alert.breach.name,
            'title': alert.breach.title,
            'domain': alert.breach.domain,
            'breachDate': alert.breach.breachDate,
            'addedDate': alert.breach.addedDate,
            'pwnCount': alert.breach.pwnCount,
            'passwords': alert.breach.passwords,
            'entries': [
              for (final account in alert.accounts) {'kind': 'code', 'id': account.id, 'name': _accountName(account)},
              for (final service in alert.services) {'kind': 'backup', 'id': service.id, 'name': service.serviceName},
            ],
          },
      ],
      'serviceCount': findings.serviceCount,
      'listUpdated': list.updated,
      'source': list.source,
      'license': list.license,
      'refreshOn': on,
      'checkedAt': ?vault.listsCheckedAt,
    };
  }
}

  static String _accountName(OtpAccount account) => account.label.isEmpty ? account.issuer : '${account.issuer} · ${account.label}';

  /// Marks the breach [name] dealt with for the codes and backup-code lists named, as the app does (`breachesDismissed` on each entry,
  /// which sync carries).
  Future<void> dismiss(String name, {required List<String> accountIds, required List<String> serviceIds}) async {
    final lists = vault.lists;
    final accounts = accountIds.toSet();
    final services = serviceIds.toSet();
    if (!lists.accounts.any((a) => accounts.contains(a.id)) && !lists.backupServices.any((s) => services.contains(s.id))) {
      throw const CoreFailure(CoreFailure.notFound, 'no such entry');
    }
    await vault.saveChanged(
      (lists) => listsWith(
        lists,
        accounts: [
          for (final a in lists.accounts)
            if (accounts.contains(a.id) && !(a.breachesDismissed?.contains(name) ?? false))
              a.copyWith(breachesDismissed: [...?a.breachesDismissed, name])
            else
              a,
        ],
        backupServices: [
          for (final BackupService s in lists.backupServices)
            if (services.contains(s.id) && !(s.breachesDismissed?.contains(name) ?? false))
              s.copyWith(breachesDismissed: [...?s.breachesDismissed, name])
            else
              s,
        ],
      ),
    );
  }
}
