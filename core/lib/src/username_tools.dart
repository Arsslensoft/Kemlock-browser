// The username generator in the browser (docs/username-generator.md in Kemlock-core): the kind of username, the person's address and
// catch-all domain, and each forwarding service's token, base URL and domain, kept encrypted inside the vault on this device; and the
// generator itself, whose aliases are made by the service the person chose over the extension's own `fetch` client.
//
// A token goes in and never comes out: `usernameSettings` answers `hasToken` and nothing of the token, so no page, popup or menu frame
// ever holds one. A failure carries a code a page reads: `username_<problem>` for an address or domain that is missing or wrong, and
// `forwarder_<problem>` for a service that could not make the alias (`ForwarderProblem` and `UsernameProblem` name them), with what the
// service said, token left out, as the message.
import 'package:kemlock_core/features/generator/forwarders/forwarder.dart';
import 'package:kemlock_core/features/generator/generator.dart' show SecureByteSource;
import 'package:kemlock_core/features/generator/username_generator.dart';
import 'package:kemlock_core/features/generator/username_service.dart';
import 'package:kemlock_core/features/generator/username_settings.dart';

import 'failure.dart';
import 'sync_service.dart' show CoreDataAccess;
import 'vault_service.dart';

/// The methods this answers, by name (each is a method of `CoreApi` in src/shared/api.ts).
const usernameMethods = {'usernameSettings', 'saveUsernameSettings', 'generateUsername'};

/// The longest each setting may be, which holds the JSON a page can send to something a field could hold.
const _maxAddress = 320;
const _maxDomain = 253;
const _maxUrl = 2048;
const _maxToken = 4096;

/// [settings] as a page may see them: the same, but a service's token is `hasToken` only.
Map<String, Object?> maskedUsernameSettings(UsernameSettings settings) => {
  'type': settings.type.id,
  'capitalise': settings.capitalise,
  'includeNumber': settings.includeNumber,
  'baseEmail': settings.baseEmail,
  'catchAllDomain': settings.catchAllDomain,
  'forwarder': settings.forwarder?.id,
  'forwarders': {
    for (final id in ForwarderId.values)
      id.id: {
        'hasToken': settings.forwarderSettings(id).token.isNotEmpty,
        'baseUrl': settings.forwarderSettings(id).baseUrl,
        'domain': settings.forwarderSettings(id).domain,
      },
  },
};

String? _text(Map<String, Object?> object, String name, int max) {
  final value = object[name];
  if (value == null) return null;
  if (value is! String) throw CoreFailure(CoreFailure.invalid, '$name is not text');
  final text = value.trim();
  if (text.length > max) throw CoreFailure(CoreFailure.invalid, '$name is too long');
  return text;
}

bool? _flag(Map<String, Object?> object, String name) {
  final value = object[name];
  if (value == null) return null;
  if (value is! bool) throw CoreFailure(CoreFailure.invalid, '$name is not true or false');
  return value;
}

/// [held] with the change [patch] asks for: every member is optional, and the ones missing stay. In `forwarders.<id>`, `token` is kept
/// when missing and removed when empty.
UsernameSettings applyUsernamePatch(UsernameSettings held, Map<String, Object?> patch) {
  var next = held;
  final type = patch['type'];
  if (type != null) {
    final known = UsernameType.values.where((value) => value.id == type);
    if (known.isEmpty) throw const CoreFailure(CoreFailure.invalid, 'type is not one of the kinds');
    next = next.copyWith(type: known.first);
  }
  next = next.copyWith(
    capitalise: _flag(patch, 'capitalise'),
    includeNumber: _flag(patch, 'includeNumber'),
    baseEmail: _text(patch, 'baseEmail', _maxAddress),
    catchAllDomain: _text(patch, 'catchAllDomain', _maxDomain),
  );
  if (patch.containsKey('forwarder')) {
    final id = patch['forwarder'];
    if (id == null) {
      next = next.copyWith(forwarder: null);
    } else {
      final service = ForwarderId.fromId(id);
      if (service == null) throw const CoreFailure(CoreFailure.invalid, 'forwarder is not one of the services');
      next = next.copyWith(forwarder: service);
    }
  }
  final changes = patch['forwarders'];
  if (changes != null) {
    if (changes is! Map<String, Object?>) throw const CoreFailure(CoreFailure.invalid, 'forwarders is not an object');
    for (final MapEntry(:key, :value) in changes.entries) {
      final service = ForwarderId.fromId(key);
      if (service == null) throw const CoreFailure(CoreFailure.invalid, 'forwarders names a service that is not one');
      if (value is! Map<String, Object?>) throw const CoreFailure(CoreFailure.invalid, 'a service\'s settings are not an object');
      final current = next.forwarderSettings(service);
      next = next.withForwarder(
        service,
        current.copyWith(
          token: _text(value, 'token', _maxToken),
          baseUrl: _text(value, 'baseUrl', _maxUrl),
          domain: _text(value, 'domain', _maxDomain),
        ),
      );
    }
  }
  return next;
}

class UsernameTools {
  UsernameTools(this.vault);

  final VaultService vault;

  Future<Object?> call(String method, List<Object?> args) async {
    vault.requireSession();
    switch (method) {
      case 'usernameSettings':
        return maskedUsernameSettings(await vault.usernameSettings());
      case 'saveUsernameSettings':
        return saveSettings(_object(args, 0));
      case 'generateUsername':
        return generate(args.isEmpty ? const {} : _object(args, 0));
    }
    throw CoreFailure(CoreFailure.invalid, 'no such method: $method');
  }

  static Map<String, Object?> _object(List<Object?> args, int at) {
    final value = at < args.length ? args[at] : null;
    if (value is! Map<String, Object?>) throw CoreFailure(CoreFailure.invalid, 'argument ${at + 1} is not an object');
    return value;
  }

  /// Applies [patch] to the stored settings and answers them masked.
  Future<Map<String, Object?>> saveSettings(Map<String, Object?> patch) async {
    final next = applyUsernamePatch(await vault.usernameSettings(), patch);
    await vault.saveUsernameSettings(next);
    return maskedUsernameSettings(next);
  }

  /// A username by the stored settings: `{value, via?}`. `website` (an address or a host) is the site an alias is for. A forwarded
  /// alias is kept under Recently generated as soon as the service has made it; the other kinds are kept when the page copies or uses
  /// them (`addRecentPassword`).
  Future<Map<String, Object?>> generate(Map<String, Object?> args) async {
    final settings = await vault.usernameSettings();
    final website = _text(args, 'website', _maxUrl);
    final forwarded = settings.type == UsernameType.forwarded;
    final client = forwarded ? vault.platform.clientFor(null) : null;
    try {
      final made = await UsernameService(source: SecureByteSource(), client: client).generate(
        settings,
        words: CoreDataAccess(vault).wordList ?? const [],
        website: website,
      );
      if (forwarded) {
        await vault.addRecentPassword({
          'value': made.value,
          'at': vault.nowMs,
          'site': ?hostOfWebsite(website),
          'kind': 'username',
          'via': ?made.via,
        });
      }
      return {'value': made.value, 'via': ?made.via};
    } on UsernameError catch (error) {
      throw CoreFailure('username_${error.reason.name}', error.message);
    } on ForwarderException catch (error) {
      throw CoreFailure('forwarder_${error.problem.name}', error.detail ?? '');
    } finally {
      client?.close();
    }
  }
}
