// Data breach by email (docs/security-reports.md of Klavidor-server, section 9; the web vault's `features/reports/BreachByEmail.tsx`):
// which known breaches an email address was in. The server asks Have I Been Pwned on the operator's key, so it and Have I Been Pwned
// see the addresses checked, and the page says so before anything is sent. The account's address is always offered; the addresses of
// the vault's logins only when the operator allows them (`vaultEmails`). A server that can mail wants the account's address proven first.
import 'package:kemlock_core/features/sync/kemlock/km_api.dart';

import '../failure.dart';
import 'account_context.dart';

const _reports = '/reports';
final _email = RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$');

/// The most addresses offered from the vault.
const maxVaultEmails = 50;

/// The usernames of the logins that look like email addresses, lower case, each once, sorted (the web vault's `emailsOf`).
List<String> emailsOf(Iterable<String?> usernames) {
  final found = <String>{};
  for (final username in usernames) {
    final email = username?.trim().toLowerCase();
    if (email != null && _email.hasMatch(email)) found.add(email);
  }
  return (found.toList()..sort()).take(maxVaultEmails).toList();
}

/// What the operator turned on and what this account has proven, with the addresses the page may offer.
Future<Object?> breachConfig(AccountContext c, String accountEmail, Iterable<String?> usernames) async {
  final config = objectOf(await c.call('GET', '$_reports/config'), 'a config');
  final settings = config['breachedAccount'];
  final map = settings is Map<String, Object?> ? settings : const <String, Object?>{};
  final vaultEmails = map['vaultEmails'] == true;
  final own = accountEmail.trim().toLowerCase();
  return {
    'enabled': map['enabled'] == true,
    'vaultEmails': vaultEmails,
    'proofRequired': map['proofRequired'] == true,
    'proven': map['proven'] == true,
    'accountEmail': accountEmail,
    'emails': vaultEmails ? emailsOf(usernames).where((email) => email != own).toList() : const <String>[],
  };
}

/// The breaches of one address, each as the server cut them down to (six fields). Refusals come as codes the page words:
/// `breachOff` (503), `emailNotAllowed` (403), `emailProofRequired` (409), `rateLimited` (429, from the engine), `breachUnavailable` (502).
Future<Object?> breachCheck(AccountContext c, String email) async {
  final Map<String, Object?>? answer;
  try {
    answer = await c.call('POST', '$_reports/breached-account', body: {'email': email.trim()});
  } catch (error) {
    // By the HTTP status itself: the engine files a 403 under `auth` and a 409 under `stale`, which say nothing of this route
    switch (error is KmError ? error.status : null) {
      case 503:
        throw const CoreFailure('breachOff');
      case 502:
        throw const CoreFailure('breachUnavailable');
      case 403:
        throw const CoreFailure('emailNotAllowed');
      case 409:
        throw const CoreFailure('emailProofRequired');
      case 429:
        throw accountFailure(error);
    }
    rethrow;
  }
  final list = answer?['breaches'];
  return {
    'breaches': [
      if (list is List<Object?>)
        for (final breach in list)
          if (breach is Map<String, Object?>)
            {
              'name': textOf(breach['name']) ?? '',
              'title': textOf(breach['title']) ?? '',
              'domain': textOf(breach['domain']) ?? '',
              'breachDate': textOf(breach['breachDate']) ?? '',
              'dataClasses': [
                if (breach['dataClasses'] case final List<Object?> classes)
                  for (final one in classes)
                    if (one is String) one,
              ],
              'isVerified': breach['isVerified'] == true,
            },
    ],
  };
}

/// Mails a code to the account's address (204, or 409 `no-mail` when the server can't).
Future<Object?> breachProofStart(AccountContext c) async {
  try {
    await c.call('POST', '$_reports/email-proof/start');
  } catch (error) {
    // 409 `no-mail`: the server has no way to send mail
    if (error is KmError && error.status == 409) throw const CoreFailure('noMail');
    rethrow;
  }
  return const <String, Object?>{};
}

/// Takes the code: the account's address is proven.
Future<Object?> breachProofFinish(AccountContext c, String code) async {
  await c.call('POST', '$_reports/email-proof/finish', body: {'code': code.trim()});
  return const <String, Object?>{};
}
