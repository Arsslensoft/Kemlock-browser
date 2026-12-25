// The security reports of the open vault (docs/security-reports.md in Klavidor-core): the engine is Klavidor-core's
// (`features/reports/`); this builds its input from the vault, asks Pwned Passwords while the person's check is on and this device
// has agreed to it, keeps the lists current, and writes what the person does with a finding (a dismissal, switching a login to https).
// A part of the vault service, so it reads the open vault's lists and counts a change as the logins do. Nothing here is stored but the
// synced settings item and this device's dismissals of items it may only read: the report is worked out again after a change.
part of 'vault_service.dart';

/// After this many requests in a row that got no answer, the lookups stop (the app's `giveUpAfter`): the service is out of reach.
const _leakGiveUpAfter = 3;

/// An hour in ms: how long a report is kept while nothing in the vault changes, since it reads the clock.
const _reportHourMs = 3600000;

/// The kinds of finding whose logins offer "Change on site" and "Open site".
const _siteLinkKinds = {FindingKind.exposed, FindingKind.reused, FindingKind.weak, FindingKind.old, FindingKind.compromisedSite};

/// Whether [kind] is about a card, an identity or a key (`expired`, `expiring`) rather than a login.
bool _isDated(String kind) => kind == FindingKind.expired || kind == FindingKind.expiring;

/// [held] with each card, identity and key of [done] in place of the one with its id.
Lists _withDated(Lists held, dismissals.DatedItems done) {
  var next = held;
  for (final item in <VaultEntry<Object?>>[...done.cards, ...done.identities, ...done.keys]) {
    next = listsWithEntry(next, item);
  }
  return next;
}

/// The day a list that is not there is said to be made.
const _noDay = '1970-01-01';

/// The estimator's data when the background gave none: two tiny keyboards and no word lists. Every password then looks as strong as
/// its length and kinds of character make it, which only the tests that give no data see.
StrengthData _bareStrengthData() => StrengthData(
  frequencyLists: const {},
  adjacencyGraphs: const {
    'qwerty': {
      'q': ['w'],
    },
    'keypad': {
      '5': ['6'],
    },
  },
);

extension VaultReports on VaultService {
  // ─── The data ─────────────────────────────────────────────────────────

  /// The estimator's data (`data/reports/strength_data.json`), read once.
  StrengthData get strengthData {
    final held = _strengthData;
    if (held != null) return held;
    final text = data.strengthData;
    if (text != null && text.isNotEmpty) {
      try {
        final json = jsonDecode(text);
        if (json is Map<Object?, Object?>) return _strengthData = StrengthData.fromJson(json);
      } catch (_) {
        // A file that isn't the data: the estimator goes without it
      }
    }
    return _strengthData = _bareStrengthData();
  }

  T _readList<T>(String? text, T Function(Object? json) read, T Function() none) {
    if (text == null || text.isEmpty) return none();
    try {
      return read(jsonDecode(text));
    } catch (_) {
      return none();
    }
  }

  /// The lists the extension ships (`data/reports/`): a list that is missing, or isn't one, is empty.
  ReportLists get bundledLists => _bundledLists ??= ReportLists(
    breaches: _readList(data.breachList, BreachesFile.fromJson, () => const BreachesFile(generated: _noDay, rows: [])),
    twoFactor: _readList(
      data.twoFactorList,
      SitesFile.fromJson,
      () => const SitesFile(generated: _noDay, source: twoFactorSource, licence: twoFactorLicence, sites: {}),
    ),
    passkeys: _readList(
      data.passkeyList,
      SitesFile.fromJson,
      () => const SitesFile(generated: _noDay, source: passkeysSource, licence: passkeysLicence, sites: {}),
    ),
  );

  /// Runs [action] over a refresh of the lists through a client of the browser, which is closed after.
  Future<T> withListsRefresh<T>(Future<T> Function(ReportListsRefresh refresh) action) async {
    final client = platform.clientFor(null);
    try {
      return await action(ReportListsRefresh(client: client, store: store, now: platform.clock));
    } finally {
      client.close();
    }
  }

  /// The lists in use: for each, the later of the shipped one and the one a refresh stored.
  ReportLists get listsInUse {
    final held = _inUseLists;
    if (held != null) return held;
    final client = platform.clientFor(null);
    try {
      return _inUseLists = ReportListsRefresh(client: client, store: store, now: platform.clock).inUse(bundledLists);
    } finally {
      client.close();
    }
  }

  /// A refresh stored newer lists: the ones in use and the report are worked out again.
  void listsChanged() {
    _inUseLists = null;
    _healthKey = '';
  }

  /// When the lists were last asked for newer ones (epoch ms), or null.
  int? get listsCheckedAt {
    try {
      final json = jsonDecode(store.getItem(keyReportListsCheck) ?? '');
      if (json is Map<String, Object?> && json['at'] is int) return json['at']! as int;
    } catch (_) {
      // Nothing recorded
    }
    return null;
  }

  /// How many alerts the services of the vault's codes and backup-code lists have (the vault tools' breach alerts).
  int get serviceBreachCount => scanBreaches(live.accounts, live.backupServices, listsInUse.breaches.toBreachList()).alerts.length;

  // ─── The settings ─────────────────────────────────────────────────────

  /// The id of this account's settings item: the Klavidor Server user's, else the vault's own.
  String get _settingsId {
    final owner = accountOwner?.call();
    return owner == null ? localSettingsItemId(registry.active) : settingsItemId(uuidText(owner.id));
  }

  Future<List<ReportSettings>> _loadReportSettings(VaultSession session) async {
    final stored = await vault.loadEncryptedValue(keyExtensionReportSettings, session);
    if (stored is! List<Object?>) return const [];
    return [
      for (final item in stored)
        if (item is Map<String, Object?>) ReportSettings.fromJson(item),
    ];
  }

  Future<Map<String, Map<String, HealthIgnoreEntry>>> _loadDeviceIgnores(VaultSession session) async {
    final stored = await vault.loadEncryptedValue(keyExtensionReportIgnores, session);
    if (stored is! Map<String, Object?>) return {};
    return {
      for (final MapEntry(:key, :value) in stored.entries)
        if (value is Map<String, Object?>)
          key: {for (final MapEntry(key: kind, value: entry) in value.entries) kind: ?HealthIgnoreEntry.fromJson(entry)},
    };
  }

  /// The account's report settings: its item, or one made of another settings item's values when this account's has none yet (a vault
  /// that signed in to a server holds the id it had before), or the defaults.
  ReportSettings get reportSettings {
    final id = _settingsId;
    for (final item in _lists.settings) {
      if (item.id == id) return item;
    }
    final other = _lists.settings.firstOrNull;
    if (other == null) return ReportSettings.defaults(id);
    return ReportSettings(
      id: id,
      leakCheck: other.leakCheck,
      listRefresh: other.listRefresh,
      oldPasswordDays: other.oldPasswordDays,
      extra: other.extra,
    );
  }

  /// This device's answer about the password check, in the browser's own storage (never synced).
  LeakCheckConfirmation get leakConfirmation => LeakCheckConfirmation(store);

  /// The password check runs on this device: on in the synced settings, and agreed to here.
  bool get leakCheckRuns => leakConfirmation.mayLookUp(reportSettings);

  /// The settings as the popup shows them: the synced values, and this device's answer.
  Map<String, Object?> reportSettingsView() {
    final settings = reportSettings;
    final confirmation = leakConfirmation..clearWhenOff(settings);
    return {
      'leakCheck': settings.leakCheck.value,
      'listRefresh': settings.listRefresh.value,
      'oldPasswordDays': settings.oldPasswordDays.value,
      'leakDevice': settings.leakCheck.value ? (confirmation.choiceFor(settings)?.name ?? 'unasked') : 'unasked',
    };
  }

  Future<void> _storeSettings(ReportSettings next, VaultSession session) async {
    final held = [
      for (final item in _lists.settings)
        if (item.id != next.id) item,
      next,
    ];
    await vault.saveEncryptedValue(keyExtensionReportSettings, [for (final item in held) item.toJson()], session);
    if (identical(_session, session)) _changed(_with(settings: held));
    await store.flush();
  }

  /// Changes the synced settings (each one that differs is stamped now, so it wins a merge). Turning the password check on is the
  /// person's own word on this device, so it is confirmed here; turning it off forgets every confirmation here and what was learned.
  /// [oldPasswordDays] is the age in days at which a password is old; 0 turns the old-password check off.
  Future<Map<String, Object?>> changeReportSettings({bool? leakCheck, bool? listRefresh, int? oldPasswordDays}) async {
    await _locked(() async {
      final session = requireSession();
      final next = reportSettings.copyWith(leakCheck: leakCheck, listRefresh: listRefresh, oldPasswordDays: oldPasswordDays, now: nowMs);
      if (next != reportSettings) await _storeSettings(next, session);
      if (leakCheck == true) leakConfirmation.confirm(next);
      if (leakCheck == false) {
        leakConfirmation.clear();
        _leaked.clear();
        leakFailures = 0;
      }
      _healthKey = '';
      await store.flush();
    });
    return reportSettingsView();
  }

  /// This device's answer when the synced check is on and was not agreed to here. A refusal is for this device alone. The answer is
  /// written before this returns, in the write lock like the other changes of the settings.
  Future<Map<String, Object?>> decideLeakCheck(bool confirmed) async {
    requireSession();
    await _locked(() async {
      requireSession();
      final settings = reportSettings;
      if (!settings.leakCheck.value) throw const CoreFailure(CoreFailure.invalid, 'the password check is off');
      if (confirmed) {
        leakConfirmation.confirm(settings);
      } else {
        leakConfirmation.decline(settings);
        _leaked.clear();
      }
      _healthKey = '';
      await store.flush();
    });
    return reportSettingsView();
  }

  /// Moves the settings the extension kept locally before the synced item existed (the breached-passwords switch and the tools'
  /// breach refresh) to the synced item, once: a setting nobody has changed in the account takes the old value, and a password check
  /// that was on here is confirmed on this device, since the person turned it on here. The old keys are removed. A failure leaves them,
  /// and the move is tried again at the next unlock.
  Future<void> migrateReportSettings() async {
    try {
      final session = requireSession();
      final old = await vault.loadEncryptedValue(keyExtensionSettings, session);
      final tools = await vault.loadEncryptedValue(keyExtensionTools, session);
      final leakWas = old is Map<String, Object?> && old['breachedPasswords'] == true;
      final refreshWas = tools is Map<String, Object?> && tools['breachRefresh'] == true;
      final oldKey = old is Map<String, Object?> && old.containsKey('breachedPasswords');
      if (!oldKey && tools == null) return;
      await _locked(() async {
        var settings = reportSettings;
        final before = settings;
        if (leakWas && settings.leakCheck.changedAt == 0) settings = settings.copyWith(leakCheck: true, now: nowMs);
        if (refreshWas && settings.listRefresh.changedAt == 0) settings = settings.copyWith(listRefresh: true, now: nowMs);
        if (settings != before) await _storeSettings(settings, session);
        if (leakWas && settings.leakCheck.value) leakConfirmation.confirm(settings);
        if (old is Map<String, Object?> && oldKey) {
          await vault.saveEncryptedValue(keyExtensionSettings, {...old}..remove('breachedPasswords'), session);
        }
        if (tools != null) vault.removeEncryptedValue(keyExtensionTools);
        _healthKey = '';
        await store.flush();
      });
    } catch (_) {
      // The old values stay where they are, and the next unlock tries again
    }
  }

  // ─── The report ───────────────────────────────────────────────────────

  /// Whether lookups begun on [session] may go on: the vault is still open on it, and the password check still runs on this device.
  bool _leakAllowed(VaultSession session) => identical(_session, session) && leakConfirmation.mayLookUp(reportSettings);

  /// Asks Pwned Passwords for the passwords not asked about yet: one request for each five-character prefix of a SHA-1, in a shuffled
  /// order, each padded. A hidden password is never asked, not even as the five characters of its hash.
  ///
  /// The lookups are not in the write lock (they take the network's time, and a lock waits for the writes before it), so they ask
  /// whether they may go on before each request and after each answer: a lock, or the check turned off, ends them and what they
  /// were told is dropped, never written into what the lock or the switch just cleared.
  ///
  /// One run goes at a time: a caller that finds one in flight waits for it and takes its answers (what a vault change added since is
  /// asked at the next report), except [again], which waits for the run to end, forgets the answers and asks for every password anew.
  Future<void> _askLeaks(VaultSession session, {bool again = false}) async {
    var running = _leakRun;
    while (running != null) {
      await running;
      if (!again) return;
      running = _leakRun;
    }
    final run = _askLeaksNow(session, again: again);
    _leakRun = run;
    try {
      await run;
    } finally {
      if (identical(_leakRun, run)) _leakRun = null;
    }
  }

  /// One run of the lookups. Its count of the passwords it couldn't get an answer for is put in [leakFailures] when it ends, not zeroed
  /// when it begins, so a report that reads it just after the run it waited for ended never sees a later run's start. With [again],
  /// the answers are gathered apart and replace the held ones at the end: until then the report goes on with what it knew.
  Future<void> _askLeaksNow(VaultSession session, {bool again = false}) async {
    if (!_leakAllowed(session)) return;
    final answers = again ? <String, int>{} : _leaked;
    final byPrefix = <String, Set<String>>{};
    for (final login in live.logins) {
      if (_hidden(login)) continue;
      final password = login.password;
      if (password == null || password.isEmpty) continue;
      final hash = PwnedPasswords.hashOf(password);
      if (answers.containsKey(hash)) continue;
      (byPrefix[hash.substring(0, 5)] ??= {}).add(hash.substring(5));
    }
    var failed = 0;
    var misses = 0;
    final prefixes = byPrefix.keys.toList()..shuffle(Random.secure());
    if (prefixes.isNotEmpty) {
      final client = platform.clientFor(null);
      try {
        final pwned = PwnedPasswords(client);
        for (final prefix in prefixes) {
          if (!_leakAllowed(session)) return;
          final suffixes = byPrefix[prefix]!;
          if (misses >= _leakGiveUpAfter) {
            // The service is probably out of reach: nothing more is asked, and the rest count as not answered
            failed += suffixes.length;
            continue;
          }
          try {
            final counts = await pwned.range(prefix);
            if (!_leakAllowed(session)) return;
            misses = 0;
            for (final suffix in suffixes) {
              answers['$prefix$suffix'] = counts[suffix] ?? 0;
            }
          } on LeakCheckError {
            if (!_leakAllowed(session)) return;
            // A prefix the service couldn't tell of is asked again next time
            misses++;
            failed += suffixes.length;
          }
        }
      } finally {
        client.close();
      }
    }
    if (again) {
      _leaked
        ..clear()
        ..addAll(answers);
    }
    leakFailures = failed;
    _healthKey = '';
  }

  reports.SiteMatcher get _reportSites => reports.SiteMatcher(suffixes: _readSuffixes());

  /// The report of the open vault's logins, worked out again after a change. While the password check runs on this device, [ask] asks
  /// Pwned Passwords for the passwords it has no answer for, and [again] forgets the answers first ("Check now").
  Future<ReportResult> securityReportResult({bool ask = false, bool again = false}) async {
    final session = requireSession();
    final settings = reportSettings;
    leakConfirmation.clearWhenOff(settings);
    var runs = leakConfirmation.mayLookUp(settings);
    if (!runs || (again && !ask)) _leaked.clear();
    if (runs && ask) {
      await _askLeaks(session, again: again);
      // A lock during the lookups ends the report with them; the check turned off during them leaves nothing of what they learned
      if (!identical(_session, session)) throw const CoreFailure(CoreFailure.locked);
      runs = leakConfirmation.mayLookUp(reportSettings);
    }
    // The report reads the clock (an old password, a card about to expire), so it is worked out again each hour
    final key = '$_revision:$runs:${identityHashCode(session)}:${nowMs ~/ _reportHourMs}';
    if (key == _healthKey) return _report;
    final sites = _reportSites;
    final pwned = <String, int>{
      if (runs)
        for (final login in live.logins)
          if (!_hidden(login))
            if (login.password case final password? when password.isNotEmpty)
              if ((_leaked[PwnedPasswords.hashOf(password)] ?? 0) > 0) password: _leaked[PwnedPasswords.hashOf(password)]!,
    };
    final input = reports.reportInputFromVault(
      logins: live.logins,
      passkeys: live.passkeys,
      accounts: live.accounts,
      cards: live.cards,
      identities: live.identities,
      keys: live.keys,
      sites: sites,
      now: nowMs,
      oldPasswordDays: settings.oldPasswordDays.value,
      hiddenPasswordIds: hiddenPasswordIds,
      pwned: pwned,
      data: listsInUse.toData(sites),
      deviceIgnores: _deviceIgnores,
      account: accountOwner?.call(),
    );
    _report = report(input, strength: strengthData, known: _known);
    _health = LoginHealth.of(_report);
    _healthKey = key;
    return _report;
  }

  /// What the engine found about each login, for the rows and pages (without asking Pwned Passwords: only what it said already).
  Future<LoginHealth> health() async {
    await securityReportResult();
    return _health;
  }

  /// How many findings ask for something: every severity but info. From what is known already, as [health]: the popup's home asks each
  /// time it opens, so nothing is looked up, and a login newly on a breached site still counts as new to [securityReportView].
  Future<int> openFindings() async {
    final result = await securityReportResult();
    return result.findings.where((finding) => finding.severity != Severity.info).length;
  }

  /// The report as the Security page shows it: with the lists asked for newer ones first (at most once a day, while the refresh is on),
  /// and the passwords asked of Pwned Passwords while the check runs on this device.
  Future<Map<String, Object?>> securityReportView() async {
    final session = requireSession();
    if (reportSettings.listRefresh.value) {
      final stored = await withListsRefresh((refresh) => refresh.run(listsInUse, listRefresh: true, offline: false));
      if (stored.isNotEmpty) listsChanged();
    }
    final result = await securityReportResult(ask: true);
    final hits = await _trackHits(session, result);
    final lists = listsInUse;
    return {
      'findings': [for (final finding in result.findings) finding.toJson()],
      'counts': result.counts,
      'score': result.score,
      'items': _datedItems(result),
      'links': _siteLinks(result),
      'newHits': hits,
      'dismissed': result.dismissed.length,
      'settings': reportSettingsView(),
      'leakFailed': leakCheckRuns ? leakFailures : 0,
      'serviceBreaches': serviceBreachCount,
      'lists': {
        'breachesUpdated': lists.breaches.generated,
        'twoFactorUpdated': lists.twoFactor.generated,
        'passkeysUpdated': lists.passkeys.generated,
        'checkedAt': ?listsCheckedAt,
      },
    };
  }

  /// A finding named by its id (`compromisedSite:l1@2026-02-01`), or null for text that names none.
  Finding? _findingOrNull(String findingId) {
    try {
      return _findingNamed(findingId);
    } on CoreFailure {
      return null;
    }
  }

  /// A marker of the lists in use that tells a newer breach list from the one before: its day and how many breaches it holds (a list made
  /// the same day can still have grown).
  String get _listsMarker => '${listsInUse.breaches.generated}:${listsInUse.breaches.rows.length}';

  /// How many logins [result] puts on a breached site that the report before it did not, for the notification after a list refresh
  /// (core's `newCompromisedSites`), as the app does: only the first report made with newer lists counts. The ids of the report before
  /// are kept sealed in the vault with a marker of the lists they were made with, so the answer survives the worker stopping; they are
  /// those of [result] now, and of the findings the person dismissed, so Undo is not news. A login that is synced, imported or edited
  /// onto a breached site with the lists unchanged is no list hit: its ids are kept silently, as they are when the first report, or a
  /// value kept before the marker existed, is all there is to compare with. Nothing is counted while the list refresh is off, and no
  /// name leaves this: a count is all anyone is told.
  Future<int> _trackHits(VaultSession session, ReportResult result) async {
    const kind = FindingKind.compromisedSite;
    final known = <String>{
      for (final finding in result.findings)
        if (finding.kind == kind) finding.id,
      for (final id in result.dismissed)
        if (id.startsWith('$kind:')) id,
    };
    final marker = _listsMarker;
    final stored = await vault.loadEncryptedValue(keyExtensionReportHits, session);
    final ids = stored is Map<String, Object?> ? stored['ids'] : null;
    final before = ids is List<Object?> ? <String>{...ids.whereType<String>()} : null;
    final storedMarker = stored is Map<String, Object?> && stored['lists'] is String ? stored['lists']! as String : null;
    var count = 0;
    if (before != null && storedMarker != null && storedMarker != marker && reportSettings.listRefresh.value) {
      final earlier = [for (final id in before) ?_findingOrNull(id)];
      count = newCompromisedSites(earlier, result.findings).length;
    }
    final same = before != null && before.length == known.length && before.containsAll(known) && storedMarker == marker;
    if (!same && identical(_session, session)) {
      await _locked(() async {
        await vault.saveEncryptedValue(keyExtensionReportHits, {'ids': known.toList()..sort(), 'lists': marker}, session);
        await store.flush();
      });
    }
    return count;
  }

  /// The cards, identities and keys that the `expired` and `expiring` findings of [result] name, by id: `{kind: card | identity | key,
  /// name}`, which is what the rows of the Security page show (a finding names an item by its id alone).
  Map<String, Object?> _datedItems(ReportResult result) {
    final ids = <String>{
      for (final finding in result.findings)
        if (finding.kind == FindingKind.expired || finding.kind == FindingKind.expiring) ...finding.itemIds,
    };
    if (ids.isEmpty) return const {};
    return {
      for (final card in live.cards)
        if (ids.contains(card.id)) card.id: {'kind': 'card', 'name': card.name},
      for (final identity in live.identities)
        if (ids.contains(identity.id)) identity.id: {'kind': 'identity', 'name': identity.name},
      for (final key in live.keys)
        if (ids.contains(key.id)) key.id: {'kind': 'key', 'name': key.name},
    };
  }

  /// The addresses of "Change on site" (`/.well-known/change-password`) and "Open site" for each login that a password finding of
  /// [result] names, `{loginId: {change, site}}`, from the first website of the login that is a public hostname (the contract's
  /// `publicHostname`: no IP address, port, path, local name or non-ASCII host). A login with no such website has no entry, and the
  /// page shows no action. The addresses are worked out here from the rules and are never asked: nothing is fetched to make them.
  Map<String, Object?> _siteLinks(ReportResult result) {
    final ids = <String>{
      for (final finding in result.findings)
        if (_siteLinkKinds.contains(finding.kind)) ...finding.itemIds,
    };
    final links = <String, Object?>{};
    if (ids.isEmpty) return links;
    for (final login in live.logins) {
      if (!ids.contains(login.id)) continue;
      for (final rule in login.rules) {
        final host = rule.host;
        if (host == null) continue;
        final change = changePasswordUrl(host);
        final site = siteUrl(host);
        if (change == null || site == null) continue;
        links[login.id] = {'change': change, 'site': site};
        break;
      }
    }
    return links;
  }

  /// "Check now": asks the lists for newer ones (while the refresh is on) and Pwned Passwords again for every password (while the
  /// check runs here), whatever the last check was. How each went.
  Future<Map<String, Object?>> checkNow() async {
    requireSession();
    final refreshOn = reportSettings.listRefresh.value;
    var listChecked = false;
    var listUpdated = false;
    if (refreshOn) {
      await withListsRefresh((refresh) async {
        final before = refresh.lastCheckAt;
        listUpdated = (await refresh.run(listsInUse, listRefresh: true, offline: false, force: true)).isNotEmpty;
        final after = refresh.lastCheckAt;
        listChecked = after != null && (before == null || after > before || listUpdated);
      });
      listsChanged();
    }
    final passwordsOn = leakCheckRuns;
    final result = await securityReportResult(ask: true, again: true);
    final breached = passwordsOn ? result.counts[FindingKind.exposed] ?? 0 : 0;
    return {
      'at': nowMs,
      'passwords': {'on': passwordsOn, 'breached': breached, 'failed': passwordsOn ? leakFailures : 0},
      'lists': {'on': refreshOn, 'checked': listChecked, 'updated': listUpdated},
    };
  }

  // ─── Dismissals and fixes ─────────────────────────────────────────────

  /// Dismisses the finding [findingId] names. A login the person may edit takes the dismissal in its own sealed body (`healthIgnore`,
  /// and for `noTwoStep` the legacy `codeWarning: false`), so it syncs and every member sees it; a login of a shared space they may only
  /// read takes it on this device alone, kept in the vault's sealed storage and never synced.
  Future<void> dismissFinding(String findingId) async {
    final session = requireSession();
    final result = await securityReportResult();
    final finding = result.findings.where((found) => found.id == findingId).firstOrNull;
    if (finding == null) throw const CoreFailure(CoreFailure.notFound, 'no such finding');
    final now = nowMs;
    if (_isDated(finding.kind)) return _dismissDated(session, finding, now);
    final editable = <Login>[];
    final readOnly = <String>[];
    for (final login in live.logins) {
      if (!finding.itemIds.contains(login.id)) continue;
      try {
        editGuard?.call(login.spaceId, login.id);
        editable.add(login);
      } on CoreFailure {
        readOnly.add(login.id);
      }
    }
    if (editable.isNotEmpty) {
      // Worked out on the logins the write holds once it has the lock: the report's copy would put back a password a sync is
      // writing. One whose password is no longer the one the finding saw has another finding, if any, and takes nothing
      final seen = {for (final login in editable) login.id: login.password};
      await _saveLogins((held) {
        final current = [
          for (final login in held)
            if (seen.containsKey(login.id) && seen[login.id] == login.password) login,
        ];
        final dismissed = {for (final login in dismissals.dismiss(finding, current, now: now)) login.id: login};
        return [for (final login in held) dismissed[login.id] ?? login];
      });
    }
    if (readOnly.isNotEmpty) {
      final entry = dismissals.dismissalOf(finding, now: now);
      await _locked(() async {
        for (final id in readOnly) {
          _deviceIgnores[id] = {...?_deviceIgnores[id], finding.kind: entry};
        }
        await _storeDeviceIgnores(session);
      });
    }
  }

  /// Whether this account may change the item [id] of [space]: a card, identity or key of a shared space it may only read can't.
  bool _mayEdit(String? space, String id) {
    try {
      editGuard?.call(space, id);
      return true;
    } on CoreFailure {
      return false;
    }
  }

  /// The ids of the cards, identities and keys [finding] names that this account may edit, and of those it may only read.
  ({Set<String> editable, Set<String> readOnly}) _datedAccess(Finding finding) {
    final editable = <String>{};
    final readOnly = <String>{};
    void sort(String? space, String id) => (_mayEdit(space, id) ? editable : readOnly).add(id);
    for (final card in live.cards) {
      if (finding.itemIds.contains(card.id)) sort(card.spaceId, card.id);
    }
    for (final identity in live.identities) {
      if (finding.itemIds.contains(identity.id)) sort(identity.spaceId, identity.id);
    }
    for (final key in live.keys) {
      if (finding.itemIds.contains(key.id)) sort(key.spaceId, key.id);
    }
    return (editable: editable, readOnly: readOnly);
  }

  /// [dismissFinding] for an `expired` or `expiring` finding: the cards, identities and keys it names take the dismissal in their own
  /// body (`healthIgnore`, with the expiry date as its context, so a renewed item alerts again), in one write; those of a shared space
  /// this account may only read take it on this device alone.
  Future<void> _dismissDated(VaultSession session, Finding finding, int now) async {
    final (:editable, :readOnly) = _datedAccess(finding);
    if (editable.isNotEmpty) {
      await saveChanged((held) {
        final done = dismissals.dismissDated(
          finding,
          cards: held.cards.where((card) => editable.contains(card.id)),
          identities: held.identities.where((identity) => editable.contains(identity.id)),
          keys: held.keys.where((key) => editable.contains(key.id)),
          now: now,
        );
        return _withDated(held, done);
      }, at: now);
    }
    if (readOnly.isNotEmpty) {
      final entry = dismissals.dismissalOf(finding, now: now);
      await _locked(() async {
        for (final id in readOnly) {
          _deviceIgnores[id] = {...?_deviceIgnores[id], finding.kind: entry};
        }
        await _storeDeviceIgnores(session);
      });
    }
  }

  /// [restoreFinding] for the cards, identities and keys [finding] names: the dismissal goes from each that holds one, in one write.
  Future<void> _restoreDated(Finding finding, int now) async {
    final (:editable, readOnly: _) = _datedAccess(finding);
    if (editable.isEmpty) return;
    await saveChanged((held) {
      final done = dismissals.restoreDated(
        finding,
        cards: held.cards.where((card) => editable.contains(card.id)),
        identities: held.identities.where((identity) => editable.contains(identity.id)),
        keys: held.keys.where((key) => editable.contains(key.id)),
        now: now,
      );
      return _withDated(held, done);
    }, at: now);
  }

  /// Writes this device's dismissals, sealed with the vault.
  Future<void> _storeDeviceIgnores(VaultSession session) async {
    final stored = {
      for (final MapEntry(:key, :value) in _deviceIgnores.entries)
        if (value.isNotEmpty) key: {for (final MapEntry(key: kind, value: ignore) in value.entries) kind: ignore.toJson()},
    };
    await vault.saveEncryptedValue(keyExtensionReportIgnores, stored, session);
    _healthKey = '';
    await store.flush();
  }

  /// The finding that [findingId] names, as far as a restore needs it: its kind and the ids of its logins (`kind:id,id` and, for a
  /// finding with a context, `@context`). A dismissed finding is no longer in the report, so its id is all the person's page holds.
  Finding _findingNamed(String findingId) {
    final colon = findingId.indexOf(':');
    final kind = colon < 0 ? '' : findingId.substring(0, colon);
    final rest = colon < 0 ? '' : findingId.substring(colon + 1);
    final at = rest.indexOf('@');
    final ids = (at < 0 ? rest : rest.substring(0, at)).split(',').where((id) => id.isNotEmpty).toList();
    if (!FindingKind.all.contains(kind) || ids.isEmpty) throw const CoreFailure(CoreFailure.notFound, 'no such finding');
    return Finding(kind: kind, itemIds: ids, context: at < 0 ? '' : rest.substring(at + 1));
  }

  /// Brings a dismissed finding back (the Undo of [dismissFinding]): its `healthIgnore` goes from the logins the person may edit
  /// (and for `noTwoStep` the legacy `codeWarning: false`), so it syncs, and its dismissal goes from this device. Device-local and
  /// synced dismissals both count, so both go, whichever of them holds it.
  Future<void> restoreFinding(String findingId) async {
    final session = requireSession();
    final finding = _findingNamed(findingId);
    final now = nowMs;
    if (_isDated(finding.kind)) await _restoreDated(finding, now);
    final editable = <String>{};
    for (final login in live.logins) {
      if (!finding.itemIds.contains(login.id)) continue;
      try {
        editGuard?.call(login.spaceId, login.id);
        editable.add(login.id);
      } on CoreFailure {
        // Only this device's dismissal of it can go
      }
    }
    if (editable.isNotEmpty) {
      await _saveLogins((held) {
        final named = held.where((login) => editable.contains(login.id));
        final restored = {for (final login in dismissals.restore(finding, named, now: now)) login.id: login};
        return [for (final login in held) restored[login.id] ?? login];
      });
    }
    await _locked(() async {
      var changed = false;
      for (final id in finding.itemIds) {
        final held = _deviceIgnores[id];
        if (held == null || !held.containsKey(finding.kind)) continue;
        _deviceIgnores[id] = {...held}..remove(finding.kind);
        if (_deviceIgnores[id]!.isEmpty) _deviceIgnores.remove(id);
        changed = true;
      }
      if (changed) await _storeDeviceIgnores(session);
    });
    _healthKey = '';
  }

  /// Switches the `http://` addresses of the login [id] that the report names to `https://`, keeping their rules, and how many changed.
  Future<Map<String, Object?>> switchToHttps(String id) async {
    requireSession();
    final login = _login(id);
    editGuard?.call(login.spaceId, id);
    // The engine is asked about this login alone, with its dismissals and its password left out, so it names every address it would
    final probe = ReportLogin(
      id: login.id,
      hiddenPassword: true,
      uris: [for (final rule in login.rules) ReportUri(rule.uri, match: rule.match)],
    );
    final found = report(
      ReportInput(now: nowMs, logins: [probe]),
      strength: strengthData,
    );
    final targets = <String>{
      for (final finding in found.findings)
        if (finding.kind == FindingKind.unsecured && finding.detail['uris'] is List<Object?>)
          ...(finding.detail['uris']! as List<Object?>).whereType<String>(),
    };
    if (targets.isEmpty) return {'changed': 0};
    Login switched(Login held) {
      final rules = [
        for (final rule in held.rules)
          if (targets.contains(rule.uri)) rule.withMatch(rule.match, uri: _https(rule.uri)) else rule,
      ];
      final sites = websitesOf(rules);
      return held.copyWith(websites: sites.websites ?? unset, uris: sites.uris ?? unset);
    }

    await _saveLogins((held) {
      if (!held.any((l) => l.id == id)) throw const CoreFailure(CoreFailure.notFound, 'no such login');
      return [for (final l in held) l.id == id ? switched(l) : l];
    });
    return {'changed': targets.length};
  }

  /// [uri] with its `http://` scheme (whatever its case) made `https://`.
  String _https(String uri) => 'https://${uri.trim().substring('http://'.length)}';

  // ─── The space report ─────────────────────────────────────────────────

  /// The report of the items of [space] that [itemIds] name, for a person who manages them (`spaceReportScope`), with the findings
  /// grouped by site and the sites of [criticalSites] put first (docs/security-reports.md in Klavidor-core, section 12). The items of
  /// [hiddenPasswordIds] go in with their password hidden: the password checks skip them and the site checks still apply.
  ///
  /// It is the engine over the lists of the open vault, as the personal report is, with this person's own dismissals and the answers
  /// Pwned Passwords already gave (the lookups run while the check is on and confirmed here, as for the personal report, and never ask
  /// for a hidden password). Nothing is stored. [hiddenLogins] counts the logins of the report whose password is hidden. [items] says what each finding's item is, by id (a login, card, identity or key, with
  /// its name), and [links] gives the logins whose password findings offer "Change on site" and "Open site".
  Future<({space_report.SpaceReport report, Map<String, Object?> items, Map<String, Object?> links, int hiddenLogins})> spaceReportOf({
    required String space,
    required Set<String> itemIds,
    required Set<String> hiddenPasswordIds,
    required Iterable<String> criticalSites,
  }) async {
    requireSession();
    final settings = reportSettings;
    // The personal report asks Pwned Passwords for what it has no answer for, so the answers are here to be read
    await securityReportResult(ask: true);
    final runs = leakConfirmation.mayLookUp(settings);
    bool covered(String? entrySpace, String id) => entrySpace == space && itemIds.contains(id);
    final logins = [
      for (final login in live.logins)
        if (covered(login.spaceId, login.id)) login,
    ];
    final sites = _reportSites;
    final pwned = <String, int>{
      if (runs)
        for (final login in logins)
          if (!hiddenPasswordIds.contains(login.id))
            if (login.password case final password? when password.isNotEmpty)
              if ((_leaked[PwnedPasswords.hashOf(password)] ?? 0) > 0) password: _leaked[PwnedPasswords.hashOf(password)]!,
    };
    final input = reports.reportInputFromVault(
      logins: logins,
      // A passkey of the space, as for the personal report: it makes "a passkey is available" findings for the space's logins
      passkeys: [
        for (final passkey in _lists.passkeys)
          if (covered(passkey.spaceId, passkey.id)) passkey,
      ],
      accounts: [
        for (final account in live.accounts)
          if (covered(account.spaceId, account.id)) account,
      ],
      cards: [
        for (final card in live.cards)
          if (covered(card.spaceId, card.id)) card,
      ],
      identities: [
        for (final identity in live.identities)
          if (covered(identity.spaceId, identity.id)) identity,
      ],
      keys: [
        for (final key in live.keys)
          if (covered(key.spaceId, key.id)) key,
      ],
      sites: sites,
      now: nowMs,
      oldPasswordDays: settings.oldPasswordDays.value,
      hiddenPasswordIds: hiddenPasswordIds,
      pwned: pwned,
      data: listsInUse.toData(sites),
      deviceIgnores: _deviceIgnores,
      account: accountOwner?.call(),
    );
    final result = report(input, strength: strengthData, known: _known);
    final grouped = space_report.groupSpaceReport(input: input, result: result, criticalSites: criticalSites);
    final named = <String>{for (final finding in result.findings) ...finding.itemIds};
    final items = <String, Object?>{
      for (final login in logins)
        if (named.contains(login.id))
          login.id: {'kind': 'login', 'name': login.name, if (hiddenPasswordIds.contains(login.id)) 'passwordHidden': true},
      ..._datedItems(result),
    };
    final hiddenLogins = logins.where((login) => hiddenPasswordIds.contains(login.id)).length;
    return (report: grouped, items: items, links: _siteLinks(result), hiddenLogins: hiddenLogins);
  }

  // ─── Strength ─────────────────────────────────────────────────────────

  /// The estimator's score of [login]'s password, 0 to 4, with what the report knows of the login as its user inputs (its name,
  /// username and sites). Worked out once for the same password and inputs. 0 for no password.
  int strengthOf(Login login) {
    final password = login.password;
    if (password == null || password.isEmpty) return 0;
    final inputs = reportUserInputs(
      ReportLogin(id: login.id, name: login.name, username: login.username ?? '', domains: _reportSites.domainsOf(login.rules)),
    );
    return _estimate(login.id, password, inputs).score;
  }

  StrengthResult _estimate(String id, String password, List<String> inputs) {
    final key = sha256.convert(utf8.encode('$password\u0000${inputs.join('\u0000')}')).toString();
    final held = _strengths[id];
    if (held != null && held.key == key) return held.result;
    final result = estimateStrength(password, userInputs: inputs, data: strengthData);
    _strengths[id] = (key: key, result: result);
    return result;
  }

  /// The estimate of [login] for the report, from the same cache the rows use: estimating is by far its slowest part.
  StrengthResult? _known(ReportLogin login) {
    final password = login.password;
    return password == null || password.isEmpty ? null : _estimate(login.id, password, reportUserInputs(login));
  }

  /// The estimator's answer for any [password], for the meters of the generator and of a master password; needs no open vault.
  Map<String, Object?> passwordStrength(String password, List<String> userInputs) {
    final result = estimateStrength(password, userInputs: userInputs, data: strengthData);
    return {'score': result.score, 'guessesLog10': result.guessesLog10};
  }
}
