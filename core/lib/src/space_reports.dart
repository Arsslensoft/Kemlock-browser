// The space reports of a person who manages a space (docs/security-reports.md in Kemlock-core, section 12): which spaces they may run
// the report for, the report of one, the sites its managers mark critical, and the requests to change a password. A part of the spaces
// service, so it reads the chains this session verified (`_holds`) and uses the same connection to the server. Who manages what is the
// verified chain's (`space_report_access.dart`), never the server's word or a page's; the server only checks the same rule again.
//
// Nothing here is stored but the sealed critical-sites blob on the server (under the space key) and, in memory, the requests the last
// sync read. A locked core forgets the requests, and the report is worked out again at each call.
part of 'spaces_service.dart';

/// The report data a space's other managers wrote with a format this version doesn't know, or that doesn't open: shown as a problem,
/// never written over.
const _criticalUnreadable = 'unreadable';

/// The keys this device holds don't open the blob (the space's keys were replaced and not fetched yet).
const _criticalKeyMissing = 'keyMissing';

/// The blob could not be read for another reason (the server can't be reached): the report goes on without the critical sites.
const _criticalUnavailable = 'unavailable';

/// The blob is under a key that was replaced and that no device holds: only a reset can bring the list back.
const _criticalReplaced = 'replaced';

/// The space is a replica, and its report data is kept at its home server.
const _criticalHomeOnly = 'homeOnly';

extension SpaceReports on SpacesService {
  // ─── Who may run it ─────────────────────────────────────────────────

  /// The hold of [space], when this account is confirmed in it and compared its fingerprint: the chain the report's rules read.
  SpaceHold _verifiedHold(String space) {
    final hold = _holds[space];
    if (hold == null) throw const CoreFailure('space_notChecked', 'the space has not been checked yet');
    final me = hold.chain.member(hold.account);
    if (!hold.compared || me == null || !me.isConfirmed) throw const CoreFailure('space_notChecked', 'the space has not been checked yet');
    return hold;
  }

  /// The hold of [space] for a person who runs its report, or `space_notManager`.
  SpaceHold _managerHold(String space) {
    final hold = _verifiedHold(space);
    if (!canRunSpaceReport(hold.chain, hold.account)) throw const CoreFailure('space_notManager', 'not a manager of the space');
    return hold;
  }

  /// The spaces on Kemlock Server whose report this account may run, as the chains this session verified say: a confirmed Owner or
  /// Admin, or a member with `manage` on a collection. A person who manages none of a space never sees its report. Needs no
  /// network, so it is as current as the last sync.
  List<Object?> reportSpaces() {
    _vault.requireSession();
    final rows = <({String id, String name, Object? row})>[];
    for (final MapEntry(key: id, value: hold) in _holds.entries) {
      final me = hold.chain.member(hold.account);
      if (!hold.compared || me == null || !me.isConfirmed || !canRunSpaceReport(hold.chain, hold.account)) continue;
      final name = _spaceName(id);
      rows.add((
        id: id,
        name: name,
        row: {'id': id, 'name': name, 'role': me.role.wire, 'canMarkCritical': isSpaceAdmin(hold.chain, hold.account)},
      ));
    }
    rows.sort((a, b) => a.name.toLowerCase().compareTo(b.name.toLowerCase()));
    return [for (final row in rows) row.row];
  }

  // ─── The report ─────────────────────────────────────────────────────

  /// The space key of the version the keyring holds, for [readSpaceReportMeta] and [editSpaceReportMeta].
  SpaceKeyAt _keyAt(SpaceKeyring keyring) =>
      (version) => version == keyring.spaceKeyVersion ? keyring.spaceKey : null;

  /// The critical sites of [space] as its sealed report data names them. A blob this device can't open, or can't read now, leaves the
  /// list empty with the reason in `problem`: the report is still worth showing. `replaced` is a blob sealed under a key that has
  /// since been replaced and that no device holds any more, which only a reset brings back (`resetCriticalSites`); `homeOnly` is a
  /// replica, which keeps none of it ([homeServer] names the home when the server said).
  Future<({List<String> sites, String? problem, String? homeServer})> _criticalSites(String space, SpaceHold hold) async {
    const none = <String>[];
    try {
      return await _run((connection, account) async {
        final keyring = await _sync(space, connection, account).actions().openKeyring(hold.chain);
        try {
          final read = await readSpaceReportMeta(
            connection: connection,
            space: space,
            spaceKeyAt: _keyAt(keyring),
            currentKeyVersion: hold.chain.spaceKeyVersion,
          );
          return (sites: read.meta.criticalSites, problem: null, homeServer: null);
        } finally {
          keyring.dispose();
        }
      });
    } on SpaceReportKeyMissing catch (e) {
      return (sites: none, problem: e.canReset ? _criticalReplaced : _criticalKeyMissing, homeServer: null);
    } on MalformedException {
      return (sites: none, problem: _criticalUnreadable, homeServer: null);
    } on CorruptedException {
      return (sites: none, problem: _criticalUnreadable, homeServer: null);
    } on KmError catch (e) {
      final home = KmSpaceHomeOnly.of(e);
      if (home != null) return (sites: none, problem: _criticalHomeOnly, homeServer: home.homeServer);
      return (sites: none, problem: _criticalUnavailable, homeServer: null);
    } catch (_) {
      return (sites: none, problem: _criticalUnavailable, homeServer: null);
    }
  }

  /// The report of [space] for this account: the engine over the items of the collections they manage (all of them for an Owner or
  /// Admin), the findings grouped by site, the critical sites first. `items` names what each finding's item is, and carries the
  /// request to change its password when there is one (`requested`, the server's Unix seconds); a login whose password the person's
  /// grants hide says `passwordHidden`. `hiddenItems` counts the items in the report with a hidden password.
  Future<Map<String, Object?>> spaceReport(String space) async {
    _vault.requireSession();
    final hold = _managerHold(space);
    final scope = spaceReportScope(
      state: hold.chain,
      member: hold.account,
      itemCollections: hold.collections,
      itemIds: [for (final item in _itemsOf(space)) item.id],
    );
    final critical = await _criticalSites(space, hold);
    final run = await VaultReports(_vault)
        .spaceReportOf(space: space, itemIds: scope.itemIds, hiddenPasswordIds: scope.hiddenPasswordIds, criticalSites: critical.sites);
    final requests = requestsByEntryId(requests: _requests[space] ?? const [], entryIds: scope.itemIds, space: space);
    final items = <String, Object?>{
      for (final MapEntry(:key, :value) in run.items.entries)
        key: {...(value! as Map<String, Object?>), if (requests[key] case final request?) 'requested': request.requestedAt},
    };
    return {
      'id': space,
      'name': _spaceName(space),
      'score': run.report.score,
      'counts': run.report.counts,
      'bySite': [for (final site in run.report.bySite) site.toJson()],
      'items': items,
      'links': run.links,
      'criticalSites': critical.sites,
      'criticalProblem': ?critical.problem,
      'homeServer': ?critical.homeServer,
      'canResetCritical': critical.problem == _criticalReplaced && isSpaceAdmin(hold.chain, hold.account),
      'canMarkCritical': isSpaceAdmin(hold.chain, hold.account),
      'hiddenItems': run.hiddenLogins,
    };
  }

  // ─── Critical sites ─────────────────────────────────────────────────

  /// Marks the site [domain] critical in [space]'s report data, or takes the mark off, and says how it went: `saved`, `unchanged` (it
  /// was so already), `forbidden` (only an Owner or Admin writes it), `keysMoved` and `keysPending` (the space's keys are being
  /// replaced: fetch them and try again), `contended` (other managers kept writing: try again), `homeOnly` (the space is a replica, and
  /// its report data is kept at its home server, named in `homeServer` when the server said), `keyMissing` or `unreadable` (the blob can't be opened here, so nothing is written over it). It also gives the list as
  /// it stands when it is known.
  ///
  /// The change is a function of the settings as they stand, so two managers' changes both land: on `stale-revision` the settings are
  /// read again and the same change is applied to what is found, up to four times.
  Future<Map<String, Object?>> setCriticalSite(String space, String domain, bool critical) async {
    _vault.requireSession();
    final site = domain.trim().toLowerCase();
    if (site.isEmpty || site.length > 253) throw const CoreFailure(CoreFailure.invalid, 'a site is a registrable domain');
    final hold = _verifiedHold(space);
    if (!isSpaceAdmin(hold.chain, hold.account)) return const {'status': 'forbidden'};
    final now = _millis;
    return _criticalWrite(
      () => _run((connection, account) async {
        final keyring = await _sync(space, connection, account).actions().openKeyring(hold.chain);
        try {
          return await editSpaceReportMeta(
            connection: connection,
            space: space,
            keyVersion: hold.chain.spaceKeyVersion,
            spaceKeyAt: _keyAt(keyring),
            change: (current) => critical ? current.withSite(site, now: now) : current.withoutSite(site, now: now),
          );
        } finally {
          keyring.dispose();
        }
      }),
    );
  }

  /// Replaces the critical sites of [space] with an empty list, for a list sealed under a key that was replaced and that no device
  /// holds (the report says `canResetCritical`): the managers mark the sites again afterwards. Only an Owner or Admin may. Ends as
  /// [setCriticalSite] does, and `notResettable` when the list can still be opened or there is none: nothing is written then, so a
  /// list that can be read is never wiped.
  Future<Map<String, Object?>> resetCriticalSites(String space) async {
    _vault.requireSession();
    final hold = _verifiedHold(space);
    if (!isSpaceAdmin(hold.chain, hold.account)) return const {'status': 'forbidden'};
    final now = _millis;
    return _criticalWrite(
      () => _run((connection, account) async {
        final keyring = await _sync(space, connection, account).actions().openKeyring(hold.chain);
        try {
          final key = keyring.spaceKey;
          if (key == null) throw SpaceReportKeyMissing(hold.chain.spaceKeyVersion);
          return await resetSpaceReportMeta(
            connection: connection,
            space: space,
            key: key,
            keyVersion: hold.chain.spaceKeyVersion,
            spaceKeyAt: _keyAt(keyring),
            now: now,
          );
        } finally {
          keyring.dispose();
        }
      }),
    );
  }

  /// Runs a write of the critical sites and says how it ended, in the words of [setCriticalSite].
  Future<Map<String, Object?>> _criticalWrite(Future<SpaceReportMetaOutcome> Function() write) async {
    try {
      switch (await write()) {
        case SpaceReportMetaWritten(:final meta):
          return {'status': 'saved', 'criticalSites': meta.criticalSites};
        case SpaceReportMetaUnchanged(:final meta):
          return {'status': 'unchanged', 'criticalSites': meta.criticalSites};
        case SpaceReportMetaKeysMoved():
          return const {'status': 'keysMoved'};
        case SpaceReportMetaKeysPending():
          return const {'status': 'keysPending'};
        case SpaceReportMetaContended():
          return const {'status': 'contended'};
        case SpaceReportMetaNotResettable():
          return const {'status': 'notResettable'};
      }
    } on SpaceReportKeyMissing {
      return const {'status': _criticalKeyMissing};
    } on MalformedException {
      return const {'status': _criticalUnreadable};
    } on CorruptedException {
      return const {'status': _criticalUnreadable};
    } on KmError catch (e) {
      if (e.status == 403) return const {'status': 'forbidden'};
      final home = KmSpaceHomeOnly.of(e);
      if (home != null) return {'status': _criticalHomeOnly, 'homeServer': ?home.homeServer};
      rethrow;
    }
  }

  // ─── Change-password requests ───────────────────────────────────────

  /// Asks the editors of the login [loginId] of [space] to change its password. Needs `manage` on the login's collection (or an Owner
  /// or Admin), as the chain says; the server checks it again. A second request keeps the first, so the answer is the one standing.
  /// The request is kept for the banners, and the server pushes the editors a notice with no content in it.
  Future<Map<String, Object?>> requestPasswordChange(String space, String loginId) async {
    _vault.requireSession();
    final hold = _verifiedHold(space);
    if (!_vault.lists.logins.any((login) => login.id == loginId && login.spaceId == space)) {
      throw const CoreFailure(CoreFailure.notFound, 'no such login in the space');
    }
    if (!canManageCollection(hold.chain, hold.account, hold.collections[loginId])) {
      throw const CoreFailure('space_notManager', 'not a manager of the login');
    }
    final item = requestItemId(loginId, space);
    final session = _vault.session;
    final KmChangePasswordRequest request;
    try {
      request = await _run((connection, account) {
        final api = KmSpaceReportsApi(connection.api);
        return connection.call((token) => api.requestPasswordChange(connection.server, token, space, item));
      });
    } on KmError catch (e) {
      // A replica keeps no requests: the page says where they are kept, and nothing failed
      final home = KmSpaceHomeOnly.of(e);
      if (home != null) return {'homeOnly': true, 'homeServer': ?home.homeServer};
      if (e.status == 403) throw const CoreFailure('space_notManager', 'the server says not a manager');
      rethrow;
    }
    // A lock while the server answered: the vault forgot its requests, and this one is not put back
    if (identical(session, _vault.session)) {
      _requests[space] = [
        for (final held in _requests[space] ?? const <KmChangePasswordRequest>[])
          if (held.itemId.toLowerCase() != item) held,
        request,
      ];
    }
    return {'itemId': loginId, 'requestedAt': request.requestedAt};
  }

  /// The request on the login [entryId] of [space] that the last sync read, or null.
  KmChangePasswordRequest? passwordRequestOn(String space, String entryId) {
    final held = _requests[space];
    if (held == null || held.isEmpty) return null;
    return requestsByEntryId(requests: held, entryIds: [entryId], space: space)[entryId];
  }

  /// Keeps [found], the requests the server holds for [space], for the banners: what was known of the space is replaced. With
  /// [session], the requests are dropped when the vault is no longer open on it (a lock while they were being read).
  void takePasswordRequests(String space, List<KmChangePasswordRequest> found, {VaultSession? session}) {
    if (session != null && !identical(session, _vault.session)) return;
    if (found.isEmpty) {
      _requests.remove(space);
    } else {
      _requests[space] = List.unmodifiable(found);
    }
  }

  /// Reads the requests the server holds for [space], after a sync of it. The sync keeps them once its run is known to be current
  /// (`takePasswordRequests`). A server that can't be asked gives null and leaves what was known: a request is never something to
  /// fail a sync for.
  Future<List<KmChangePasswordRequest>?> _readPasswordRequests(String space, KmConnection connection) async {
    try {
      final api = KmSpaceReportsApi(connection.api);
      return await connection.call((token) => api.changePasswordRequests(connection.server, token, space));
    } catch (_) {
      return null;
    }
  }

  /// Takes [requests] back from the server, one `DELETE` each, and says which are settled: taken back, or refused with a `403` (this
  /// account may not clear it, so asking again would only be refused again). Any other failure, and a server that can't be reached,
  /// leave a request standing for the date rule to try again after the next sync; nothing here fails the save or the sync that asked.
  Future<Set<KmChangePasswordRequest>> _sendClears(String space, List<KmChangePasswordRequest> requests) async {
    if (requests.isEmpty) return const {};
    final clearer = requestClearer;
    if (clearer != null) return clearer(space, requests);
    final settled = <KmChangePasswordRequest>{};
    try {
      await _host.withAccount((connection, account) async {
        final api = KmSpaceReportsApi(connection.api);
        for (final request in requests) {
          try {
            await connection.call((token) => api.clearPasswordChangeRequest(connection.server, token, space, request.itemId));
            settled.add(request);
          } on KmError catch (e) {
            if (e.status == 403) settled.add(request);
          }
        }
      });
    } catch (_) {
      // Left standing
    }
    return settled;
  }

  /// Whether this account may clear the request on [login]: it may edit it, or manage its collection (the server allows the same).
  bool _mayClear(SpaceHold hold, Login login) =>
      (_access(login.spaceId!, login.id)?.edit ?? false) || canManageCollection(hold.chain, hold.account, hold.collections[login.id]);

  /// A login of [space] was edited: when the edit changed its password, its request is taken back (shown no more at once, and the
  /// `DELETE` follows). Called by the vault after a save.
  Future<void> afterLoginEdit(Login before, Login after) async {
    final space = after.spaceId;
    final held = space == null ? null : _requests[space];
    if (space == null || held == null || held.isEmpty) return;
    final cleared = requestsClearedByEdit(requests: held, before: before, after: after, space: space);
    if (cleared.isEmpty) return;
    _forgetRequests(space, cleared);
    await _sendClears(space, cleared);
  }

  /// After a sync: the requests whose login's password was changed after they were made (`passwordChangedAt` against the server's
  /// `requestedAt`) are taken back, which catches a `DELETE` this or another device missed. A request on a login this device doesn't
  /// hold, or one this account may neither edit nor manage, stays (the server would refuse the `DELETE`). A request is forgotten
  /// here only once the `DELETE` is settled, so one that failed is tried again after the next sync.
  Future<void> clearRequestsByDate() async {
    for (final MapEntry(key: space, value: held) in _requests.entries.toList()) {
      final hold = _holds[space];
      if (hold == null || !hold.compared) continue;
      final cleared = requestsClearedByDate(
        requests: held,
        logins: [
          for (final login in _vault.lists.logins)
            if (login.spaceId == space && _mayClear(hold, login)) login,
        ],
        space: space,
      );
      if (cleared.isEmpty) continue;
      _forgetRequests(space, (await _sendClears(space, cleared)).toList());
    }
  }

  void _forgetRequests(String space, List<KmChangePasswordRequest> cleared) {
    final rest = [
      for (final request in _requests[space] ?? const <KmChangePasswordRequest>[])
        if (!cleared.contains(request)) request,
    ];
    if (rest.isEmpty) {
      _requests.remove(space);
    } else {
      _requests[space] = rest;
    }
  }
}
