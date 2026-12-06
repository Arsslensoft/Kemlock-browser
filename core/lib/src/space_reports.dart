// The space reports of a person who manages a space (docs/security-reports.md in Kemlock-core, section 12): which spaces they may run
// the report for, the report of one, the sites its managers mark critical. A part of the spaces
// service, so it reads the chains this session verified (`_holds`) and uses the same connection to the server. Who manages what is the
// verified chain's (`space_report_access.dart`), never the server's word or a page's; the server only checks the same rule again.
//
// Nothing here is stored but the sealed critical-sites blob on the server (under the space key); the report is worked out again at each call.
part of 'spaces_service.dart';

/// The report data a space's other managers wrote with a format this version doesn't know, or that doesn't open: shown as a problem,
/// never written over.
const _criticalUnreadable = 'unreadable';

/// The keys this device holds don't open the blob (the space's keys were replaced and not fetched yet).
const _criticalKeyMissing = 'keyMissing';

/// The blob could not be read for another reason (the server can't be reached): the report goes on without the critical sites.
const _criticalUnavailable = 'unavailable';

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
  /// list empty with the reason in `problem`: the report is still worth showing.
  Future<({List<String> sites, String? problem})> _criticalSites(String space, SpaceHold hold) async {
    try {
      return await _run((connection, account) async {
        final keyring = await _sync(space, connection, account).actions().openKeyring(hold.chain);
        try {
          final read = await readSpaceReportMeta(connection: connection, space: space, spaceKeyAt: _keyAt(keyring));
          return (sites: read.meta.criticalSites, problem: null);
        } finally {
          keyring.dispose();
        }
      });
    } on SpaceReportKeyMissing {
      return (sites: const <String>[], problem: _criticalKeyMissing);
    } on MalformedException {
      return (sites: const <String>[], problem: _criticalUnreadable);
    } on CorruptedException {
      return (sites: const <String>[], problem: _criticalUnreadable);
    } catch (_) {
      return (sites: const <String>[], problem: _criticalUnavailable);
    }
  }

  /// The report of [space] for this account: the engine over the items of the collections they manage (all of them for an Owner or
  /// Admin), the findings grouped by site, the critical sites first. `items` names what each finding's item is; a login whose password the person's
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
    final run = await VaultReports(_vault).spaceReportOf(
      space: space,
      itemIds: scope.itemIds,
      hiddenPasswordIds: scope.hiddenPasswordIds,
      criticalSites: critical.sites,
    );
    return {
      'id': space,
      'name': _spaceName(space),
      'score': run.report.score,
      'counts': run.report.counts,
      'bySite': [for (final site in run.report.bySite) site.toJson()],
      'items': run.items,
      'links': run.links,
      'criticalSites': critical.sites,
      'criticalProblem': ?critical.problem,
      'canMarkCritical': isSpaceAdmin(hold.chain, hold.account),
      'hiddenItems': scope.hiddenPasswordIds.length,
    };
  }

  // ─── Critical sites ─────────────────────────────────────────────────

  /// Marks the site [domain] critical in [space]'s report data, or takes the mark off, and says how it went: `saved`, `unchanged` (it
  /// was so already), `forbidden` (only an Owner or Admin writes it), `keysMoved` and `keysPending` (the space's keys are being
  /// replaced: fetch them and try again), `contended` (other managers kept writing: try again), `homeOnly` (the space's home server
  /// is away), `keyMissing` or `unreadable` (the blob can't be opened here, so nothing is written over it). It also gives the list as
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
    try {
      final outcome = await _run((connection, account) async {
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
      });
      switch (outcome) {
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
      }
    } on SpaceReportKeyMissing {
      return const {'status': _criticalKeyMissing};
    } on MalformedException {
      return const {'status': _criticalUnreadable};
    } on CorruptedException {
      return const {'status': _criticalUnreadable};
    } on KmError catch (e) {
      if (e.status == 403) return const {'status': 'forbidden'};
      if (e.status == 409 && e.slug == 'home-only') return const {'status': 'homeOnly'};
      rethrow;
    }
  }
}
