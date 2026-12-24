// The space reports over a fake browser (docs/security-reports.md in Klavidor-core, section 12): which spaces a person may run a report
// for, the report of one (the items of the collections they manage, grouped by site, the passwords their grants hide left out of the
// password checks), the critical sites, and the change-password requests (the banner, taking one back by an edit and by date).
//
// The spaces' chains are built with Klavidor-core's own helper (chain_kit.dart) and handed to the spaces service as a sync would. No
// Klavidor Server is behind them: what the server answers (the sealed critical sites, the requests, the `DELETE`) is the fake core's
// and Klavidor-core's tests', so a read of the critical sites here ends as "unavailable" and a write is refused before it is sent.
import 'dart:async';

import 'package:kemlock_core/features/reports/change_password_requests.dart' show requestItemId;
import 'package:kemlock_core/features/spaces/space_state.dart';
import 'package:kemlock_core/features/sync/kemlock/km_space_reports_api.dart' show KmChangePasswordRequest;
import 'package:kemlock_core/features/sync/sync_merge.dart' show Lists;
import 'package:kemlock_core/models/login.dart';
import 'package:kemlock_core/models/secure_note.dart';
import 'package:kemlock_core/models/website_rule.dart';
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/spaces_service.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:test/test.dart';

import 'chain_kit.dart';
import 'support.dart';

const password = 'correct horse battery staple';

Future<Map<String, Object?>> object(CoreService core, String method, [List<Object?> args = const []]) async =>
    (await core.call(method, args))! as Map<String, Object?>;

Future<List<Map<String, Object?>>> list(CoreService core, String method, [List<Object?> args = const []]) async =>
    ((await core.call(method, args))! as List<Object?>).cast<Map<String, Object?>>();

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

void main() {
  final space = uuid(0x5a);
  final alice = Person(1); // Owner, no grant of any collection
  final bob = Person(2); // Member: edit on everyone, manage on finance
  final carol = Person(3); // Admin, and a grant on finance that hides passwords
  final dan = Person(4); // Member: edit on everyone only
  final erin = Person(5); // Member: view on everyone, view-hide-passwords on finance
  final everyone = uuid(0xe0);
  final finance = uuid(0xf1);
  const spaceKey = KeyRef.space();
  final everyoneKey = KeyRef.collection(everyone);

  late SpaceState chain;
  late CoreService core;
  late SpacesService spaces;

  /// 'l-fin' is in finance, on an http:// site with a weak password; 'l-all' is in everyone, with the same weak password elsewhere.
  Login financeLogin({int? changedAt}) {
    final sites = websitesOf([const WebsiteRule('http://bank.com/login')]);
    return Login(
      id: 'l-fin',
      name: 'Bank',
      username: 'sam',
      password: 'abc',
      websites: sites.websites,
      uris: sites.uris,
      spaceId: space,
      passwordChangedAt: changedAt,
      addedAt: 1,
    );
  }

  Login everyoneLogin({int? changedAt}) => Login(
    id: 'l-all',
    name: 'Docs',
    username: 'sam',
    password: 'abc',
    websites: const ['other.com'],
    spaceId: space,
    passwordChangedAt: changedAt,
    addedAt: 1,
  );

  Future<void> hold(Login first, Login second) => core.vault.applySynced(Lists(logins: [first, second]));

  /// The chain as [person]'s browser verified it in a sync, with the collection of each item known.
  void verifiedFor(Person person, {bool compared = true}) =>
      spaces.report(space, person.id, chain, collections: compared ? {'l-fin': finance, 'l-all': everyone, 'n-fin': finance} : null);

  setUp(() async {
    chain =
        (ChainBuilder(space)
              ..create(alice)
              ..invite(alice, bob, grants: {everyone: CollectionPermission.edit})
              ..confirm(alice, bob)
              ..seal(alice, [spaceKey, everyoneKey])
              ..invite(alice, carol, role: SpaceRole.admin)
              ..confirm(alice, carol)
              ..seal(alice, [spaceKey])
              ..invite(alice, dan, grants: {everyone: CollectionPermission.edit})
              ..confirm(alice, dan)
              ..seal(alice, [spaceKey, everyoneKey])
              ..invite(alice, erin, grants: {everyone: CollectionPermission.view})
              ..confirm(alice, erin)
              ..seal(alice, [spaceKey, everyoneKey])
              ..collection(
                alice,
                finance,
                grants: {
                  'user:${bob.id}': CollectionPermission.manage,
                  'user:${carol.id}': CollectionPermission.viewHidePasswords,
                  'user:${erin.id}': CollectionPermission.viewHidePasswords,
                },
              ))
            .state;
    core = await CoreService.start(fakePlatform(MemoryArea()), reportData());
    await core.call('createVault', [password]);
    spaces = core.sync.spaces;
    await hold(financeLogin(), everyoneLogin());
  });

  test('the methods are listed for the bridge', () {
    expect(
      CoreService.methods,
      containsAll(['spaceReportSpaces', 'spaceReport', 'setCriticalSite', 'resetCriticalSites', 'requestPasswordChange']),
    );
  });

  group('who may run a space report', () {
    test('lists no space for a vault that syncs nowhere, or one not verified yet', () async {
      expect(await list(core, 'spaceReportSpaces'), isEmpty);
      verifiedFor(alice, compared: false);
      expect(await list(core, 'spaceReportSpaces'), isEmpty, reason: 'its fingerprint was not compared');
    });

    test('lists a space for an Owner or Admin, who may mark critical sites', () async {
      for (final admin in [alice, carol]) {
        verifiedFor(admin);
        final rows = await list(core, 'spaceReportSpaces');
        expect(rows.single, containsPair('id', space), reason: admin.id);
        expect(rows.single, containsPair('canMarkCritical', true), reason: admin.id);
      }
    });

    test('lists a space for a member who manages a collection of it, who may not mark critical sites', () async {
      verifiedFor(bob);
      final rows = await list(core, 'spaceReportSpaces');
      expect(rows.single, containsPair('role', 'member'));
      expect(rows.single, containsPair('canMarkCritical', false));
    });

    test('lists none for a member who may only edit or view, and refuses them the report', () async {
      for (final member in [dan, erin]) {
        verifiedFor(member);
        expect(await list(core, 'spaceReportSpaces'), isEmpty, reason: member.id);
        await expectLater(core.call('spaceReport', [space]), failure('space_notManager'), reason: member.id);
      }
    });

    test('refuses a space this session has not verified', () async {
      await expectLater(core.call('spaceReport', [space]), failure('space_notChecked'));
    });
  });

  group('the report of a space', () {
    Set<String> kindsOf(Object? site) => {
      for (final finding in (site! as Map<String, Object?>)['findings']! as List<Object?>)
        (finding! as Map<String, Object?>)['kind']! as String,
    };

    Map<String, Object?> siteOf(Map<String, Object?> report, String domain) =>
        ((report['bySite']! as List<Object?>).cast<Map<String, Object?>>()).singleWhere((site) => site['domain'] == domain);

    test('covers every item for an Owner, grouped by site, a finding in the group of each site it names', () async {
      verifiedFor(alice);
      final report = await object(core, 'spaceReport', [space]);
      final sites = (report['bySite']! as List<Object?>).cast<Map<String, Object?>>();
      expect({for (final site in sites) site['domain']}, {'bank.com', 'other.com'});
      expect(kindsOf(siteOf(report, 'bank.com')), containsAll(['weak', 'reused', 'unsecured']));
      expect(kindsOf(siteOf(report, 'other.com')), containsAll(['weak', 'reused']));
      expect(siteOf(report, 'bank.com')['itemIds'], ['l-fin']);
      expect(siteOf(report, 'other.com')['itemIds'], ['l-all']);
      expect(siteOf(report, 'bank.com')['critical'], false);
      expect(report['canMarkCritical'], true);
      expect(report['hiddenItems'], 0);
      expect(report['score'], isA<int>());
      final items = report['items']! as Map<String, Object?>;
      expect(items['l-fin'], containsPair('name', 'Bank'));
      expect((report['links']! as Map<String, Object?>).keys, contains('l-fin'));
    });

    test('covers only the collections a member manages, so another collection’s logins and reused groups stay out', () async {
      verifiedFor(bob);
      final report = await object(core, 'spaceReport', [space]);
      final sites = (report['bySite']! as List<Object?>).cast<Map<String, Object?>>();
      expect({for (final site in sites) site['domain']}, {'bank.com'});
      expect(report['items'], isNot(contains('l-all')));
      // The login that shares the weak password is out of the report, so nothing is reused in it
      expect(kindsOf(siteOf(report, 'bank.com')), isNot(contains('reused')));
      expect(kindsOf(siteOf(report, 'bank.com')), containsAll(['weak', 'unsecured']));
      expect(report['canMarkCritical'], false);
    });

    test('skips the password checks of a login whose password the grants hide, and still checks its site', () async {
      verifiedFor(carol);
      final report = await object(core, 'spaceReport', [space]);
      final bank = siteOf(report, 'bank.com');
      expect(kindsOf(bank), contains('unsecured'));
      expect(kindsOf(bank), isNot(contains('weak')));
      expect(kindsOf(bank), isNot(contains('reused')));
      // Grants decide, and the role never exempts (contract §13.1): this Admin holds no grant of `everyone`, so its login is
      // hidden too, as finance's is
      expect(report['hiddenItems'], 2);
      expect((report['items']! as Map<String, Object?>)['l-fin'], containsPair('passwordHidden', true));
      final sites = (report['bySite']! as List<Object?>).cast<Map<String, Object?>>();
      expect(sites.where((site) => site['domain'] == 'other.com').expand(kindsOf), isNot(contains('weak')));
    });

    test('counts only the logins of the report as hidden, not the notes of the space', () async {
      await core.vault.applySynced(
        Lists(
          logins: [financeLogin(), everyoneLogin()],
          notes: [SecureNote(id: 'n-fin', title: 'Wire codes', spaceId: space, addedAt: 1)],
        ),
      );
      verifiedFor(carol);
      final report = await object(core, 'spaceReport', [space]);
      // Both logins are hidden from this Admin (finance hides, and `everyone` grants nothing); finance's note is hidden too, but it
      // is no part of the report
      expect(report['hiddenItems'], 2);
    });

    test('goes on without the critical sites when the server can’t be asked, and says why', () async {
      verifiedFor(alice);
      final report = await object(core, 'spaceReport', [space]);
      expect(report['criticalSites'], isEmpty);
      expect(report['criticalProblem'], 'unavailable');
      expect((report['bySite']! as List<Object?>), isNotEmpty);
    });

    test('keeps what the person dismissed out of it', () async {
      verifiedFor(alice);
      final before = await object(core, 'spaceReport', [space]);
      expect(kindsOf(siteOf(before, 'bank.com')), contains('unsecured'));
      final unsecured = [
        for (final site in (before['bySite']! as List<Object?>).cast<Map<String, Object?>>())
          for (final finding in (site['findings']! as List<Object?>).cast<Map<String, Object?>>())
            if (finding['kind'] == 'unsecured') finding['id']! as String,
      ].first;
      await core.call('dismissFinding', [unsecured]);
      final after = await object(core, 'spaceReport', [space]);
      expect(kindsOf(siteOf(after, 'bank.com')), isNot(contains('unsecured')));
    });
  });

  group('the critical sites', () {
    test('may only be changed by an Owner or Admin', () async {
      verifiedFor(bob);
      expect(await object(core, 'setCriticalSite', [space, 'bank.com', true]), {'status': 'forbidden'});
    });

    test('are a registrable domain, and need the server to be written', () async {
      verifiedFor(alice);
      await expectLater(core.call('setCriticalSite', [space, '  ', true]), failure(CoreFailure.invalid));
      // No Klavidor Server account behind this vault: nothing is sent, and the page is told so
      await expectLater(core.call('setCriticalSite', [space, 'bank.com', true]), failure(CoreFailure.invalid));
    });

    test('refuse a space that was not verified', () async {
      await expectLater(core.call('setCriticalSite', [space, 'bank.com', true]), failure('space_notChecked'));
    });

    test('are reset only by an Owner or Admin, for a space this session verified, and need the server', () async {
      await expectLater(core.call('resetCriticalSites', [space]), failure('space_notChecked'));
      verifiedFor(bob);
      expect(await object(core, 'resetCriticalSites', [space]), {'status': 'forbidden'});
      verifiedFor(erin);
      expect(await object(core, 'resetCriticalSites', [space]), {'status': 'forbidden'});
      // No Klavidor Server account behind this vault: nothing is sent
      verifiedFor(alice);
      await expectLater(core.call('resetCriticalSites', [space]), failure(CoreFailure.invalid));
    });
  });

  group('change-password requests', () {
    KmChangePasswordRequest request(String entry, {int at = 1699999000}) =>
        KmChangePasswordRequest(itemId: requestItemId(entry, space), requestedAt: at, requestedBy: bob.id);

    Future<Map<String, Object?>> noteOf(String id) async =>
        (await list(core, 'logins')).singleWhere((login) => login['id'] == id)['space']! as Map<String, Object?>;

    test('can be asked for by a manager of the login’s collection only', () async {
      verifiedFor(bob);
      expect((await noteOf('l-fin')), containsPair('canRequestChange', true));
      expect((await noteOf('l-all')).containsKey('canRequestChange'), isFalse, reason: 'bob only edits everyone');
      verifiedFor(alice);
      expect((await noteOf('l-all')), containsPair('canRequestChange', true));
      verifiedFor(dan);
      expect((await noteOf('l-all')).containsKey('canRequestChange'), isFalse);
    });

    test('are refused for a login outside the person’s management, an unknown one, and with no server', () async {
      verifiedFor(dan);
      await expectLater(core.call('requestPasswordChange', [space, 'l-all']), failure('space_notManager'));
      verifiedFor(bob);
      await expectLater(core.call('requestPasswordChange', [space, 'l-all']), failure('space_notManager'));
      await expectLater(core.call('requestPasswordChange', [space, 'nobody']), failure(CoreFailure.notFound));
      await expectLater(core.call('requestPasswordChange', [space, 'l-fin']), failure(CoreFailure.invalid));
    });

    test('show an editor a banner while one stands, and a manager the date', () async {
      verifiedFor(dan);
      expect((await noteOf('l-all')).containsKey('passwordRequest'), isFalse);
      spaces.takePasswordRequests(space, [request('l-all')]);
      expect(await noteOf('l-all'), allOf(containsPair('canEdit', true), containsPair('passwordRequest', {'at': 1699999000})));
      // A viewer is told of it too; whether to show it is the page's, by canEdit
      verifiedFor(erin);
      expect(await noteOf('l-all'), allOf(containsPair('canEdit', false), containsPair('passwordRequest', {'at': 1699999000})));
      verifiedFor(alice);
      expect(await noteOf('l-all'), containsPair('passwordRequest', {'at': 1699999000}));
      // The report says it too, on the login's item
      final report = await object(core, 'spaceReport', [space]);
      expect((report['items']! as Map<String, Object?>)['l-all'], containsPair('requested', 1699999000));
    });

    test('are forgotten by a lock', () async {
      verifiedFor(dan);
      spaces.takePasswordRequests(space, [request('l-all')]);
      spaces.unload();
      verifiedFor(dan);
      expect((await noteOf('l-all')).containsKey('passwordRequest'), isFalse);
    });

    test('are taken back when an edit saves a new password, and kept by an edit that doesn’t', () async {
      verifiedFor(dan);
      spaces.takePasswordRequests(space, [request('l-all')]);
      Map<String, Object?> input(String name, String secret) => {
        'name': name,
        'username': 'sam',
        'password': secret,
        'websites': ['other.com'],
      };
      final renamed = await object(core, 'saveLogin', ['l-all', input('Docs 2', 'abc')]);
      expect((renamed['space']! as Map<String, Object?>), contains('passwordRequest'));
      expect(spaces.passwordRequestOn(space, 'l-all'), isNotNull);
      final changed = await object(core, 'saveLogin', ['l-all', input('Docs 2', 'Correct-Horse-9!x')]);
      expect((changed['space']! as Map<String, Object?>).containsKey('passwordRequest'), isFalse);
      expect(spaces.passwordRequestOn(space, 'l-all'), isNull);
    });

    test('are taken back by date after a sync when the login’s password changed since, and not otherwise', () async {
      verifiedFor(alice);
      final sent = <String>[];
      spaces.requestClearer = (space, requests) async {
        sent.addAll([for (final request in requests) request.itemId]);
        return requests.toSet();
      };
      // 1699999000 s is 1699999000000 ms: a password set after it clears the request, one set before it, or never, doesn't
      await hold(financeLogin(changedAt: 1699998000000), everyoneLogin(changedAt: 1699999500000));
      spaces.takePasswordRequests(space, [request('l-fin'), request('l-all'), request('l-gone')]);
      await spaces.clearRequestsByDate();
      expect(sent, [requestItemId('l-all', space)]);
      expect(spaces.passwordRequestOn(space, 'l-all'), isNull);
      expect(spaces.passwordRequestOn(space, 'l-fin'), isNotNull, reason: 'set before the request');
      // A request on an item this browser doesn't hold stays
      await hold(financeLogin(), everyoneLogin());
      spaces.takePasswordRequests(space, [request('l-fin'), request('l-gone')]);
      await spaces.clearRequestsByDate();
      expect(spaces.passwordRequestOn(space, 'l-fin'), isNotNull, reason: 'no passwordChangedAt never clears');
      expect(spaces.passwordRequestOn(space, 'l-gone'), isNotNull, reason: 'a login this browser does not hold');
    });

    test('are not sent for a login the person may neither edit nor manage', () async {
      verifiedFor(dan);
      final sent = <String>[];
      spaces.requestClearer = (space, requests) async {
        sent.addAll([for (final request in requests) request.itemId]);
        return requests.toSet();
      };
      // dan edits everyone and holds nothing of finance: both passwords changed after the requests
      await hold(financeLogin(changedAt: 1699999500000), everyoneLogin(changedAt: 1699999500000));
      spaces.takePasswordRequests(space, [request('l-fin'), request('l-all')]);
      await spaces.clearRequestsByDate();
      expect(sent, [requestItemId('l-all', space)]);
      expect(spaces.passwordRequestOn(space, 'l-fin'), isNotNull, reason: 'the server would refuse the DELETE');
      expect(spaces.passwordRequestOn(space, 'l-all'), isNull);
    });

    test('stay until the DELETE is settled, and are given up on a refusal', () async {
      verifiedFor(alice);
      var answer = <KmChangePasswordRequest>{};
      spaces.requestClearer = (space, requests) async => answer;
      await hold(financeLogin(), everyoneLogin(changedAt: 1699999500000));
      spaces.takePasswordRequests(space, [request('l-all')]);
      // The server could not be reached: the request is kept, and tried again after the next sync
      await spaces.clearRequestsByDate();
      expect(spaces.passwordRequestOn(space, 'l-all'), isNotNull);
      // A 403 settles it as well (asking again would only be refused again)
      answer = {request('l-all')};
      await spaces.clearRequestsByDate();
      expect(spaces.passwordRequestOn(space, 'l-all'), isNull);
    });

    test('read while the vault locks are not put back', () async {
      verifiedFor(dan);
      final session = core.vault.session;
      await core.call('lock');
      spaces.takePasswordRequests(space, [request('l-all')], session: session);
      await core.call('unlock', [password]);
      verifiedFor(dan);
      expect(spaces.passwordRequestOn(space, 'l-all'), isNull);
      // Read on the open session they are kept
      spaces.takePasswordRequests(space, [request('l-all')], session: core.vault.session);
      expect(spaces.passwordRequestOn(space, 'l-all'), isNotNull);
    });

    test('are taken back without the save waiting for the server', () async {
      verifiedFor(dan);
      final never = Completer<void>();
      core.vault.loginEdited = (before, after) => never.future;
      final input = {
        'name': 'Docs',
        'username': 'sam',
        'password': 'Correct-Horse-9!x',
        'websites': ['other.com'],
      };
      final saved = await object(core, 'saveLogin', ['l-all', input]).timeout(const Duration(seconds: 10));
      expect(saved['id'], 'l-all');
    });
  });
}
