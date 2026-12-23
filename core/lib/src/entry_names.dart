// What entries are called, for a list that names them: the removal guard's and a key replacement's.
import 'package:kemlock_core/features/sync/sync_merge.dart';

/// What each entry of [lists] is called and what it is, by id.
Map<String, ({String name, String kind})> entryNames(Lists lists) => {
  for (final account in lists.accounts) account.id: (name: account.issuer.isEmpty ? account.label : account.issuer, kind: 'code'),
  for (final account in lists.keyAccounts) account.id: (name: account.issuer.isEmpty ? account.name : account.issuer, kind: 'code'),
  for (final service in lists.backupServices) service.id: (name: service.serviceName, kind: 'backupCodes'),
  for (final login in lists.logins) login.id: (name: login.name, kind: 'login'),
  for (final note in lists.notes) note.id: (name: note.title, kind: 'note'),
  for (final card in lists.cards) card.id: (name: card.name, kind: 'card'),
  for (final identity in lists.identities) identity.id: (name: identity.name, kind: 'identity'),
  for (final key in lists.keys) key.id: (name: key.name, kind: 'key'),
  for (final passkey in lists.passkeys) passkey.id: (name: passkey.rpName ?? passkey.rpId, kind: 'passkey'),
  for (final contact in lists.contacts) contact.id: (name: contact.name, kind: 'contact'),
  for (final file in lists.files) file.id: (name: file.name, kind: 'file'),
};
