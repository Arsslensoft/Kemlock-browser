// Import and export through the core, as the transfer page asks for them: a file opened, previewed, planned and merged into an open
// vault, and the vault written as a file or as QR codes. The formats are Klavidor-core's (tested there with the app's fixtures);
// this is the merge into the browser's vault, the password every export asks for, and the QR codes being ones that read.
import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:kemlock_core/crypto/account/encoding.dart' show Owner;
import 'package:kemlock_core/crypto/account/legacy_ids.dart' show itemUuid;
import 'package:kemlock_core/crypto/attachment_core.dart' show kma1Length;
import 'package:kemlock_core/features/import/importers.dart' show parseGoogleMigration;
import 'package:kemlock_core/features/sync/sync_merge.dart' show Lists;
import 'package:kemlock_core/models/backup_service.dart';
import 'package:kemlock_core/models/login.dart';
import 'package:kemlock_core/models/otp_account.dart';
import 'package:kemlock_core/models/passkey.dart';
import 'package:kemlock_core/models/secure_note.dart';
import 'package:kemlock_core/models/trash.dart' show TrashableItem;
import 'package:kemlock_core/models/vault_file.dart';
import 'package:kemlock_core/vault/export_archive.dart' show buildExportArchive, isExportArchive, readExportArchive;
import 'package:kemlock_core/vault/vault_export.dart' show exportVaultPlaintext;
import 'package:kemlock_extension_core/src/browser.dart';
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/platform.dart';
import 'package:kemlock_extension_core/src/qr.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:kemlock_extension_core/src/transfer_service.dart' show maxExportFileBytes;
import 'package:kemlock_extension_core/src/vault_service.dart' show VaultService;
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';
const link = 'otpauth://totp/Orbit:sam@orbit.test?secret=JBSWY3DPEHPK3PXP&issuer=Orbit';
const clock = 1700000000000;

/// A Bitwarden password-protected export written by a separate script (PBKDF2-SHA256 at 5000 rounds, AES-256-CBC, HMAC-SHA256): the
/// same file as Klavidor-core's fixture, which opens with [bitwardenPassword].
const bitwardenPassword = 'correct horse battery staple';
const bitwardenEncrypted =
    '{"encrypted":true,"passwordProtected":true,"salt":"c2FsdHNhbHRzYWx0c2FsdA==","kdfType":0,"kdfIterations":5000,"kdfMemory":null,"kdfParallelism":null,"encKeyValidation_DO_NOT_EDIT":"2.AAECAwQFBgcICQoLDA0ODw==|L4p5cmlm/L6nmIOL0spCKdfIlVbB7tPeF1WJYs5ZDP6xPllOAlrRBNBg/Kt7/z9V|mW7RqnsJafD+H2fYT2WEUiezbpIAJLvMAapWpwtkJbc=","data":"2.EBESExQVFhcYGRobHB0eHw==|+Tsvvi1Wmjp2RVIo9+d9jOj95uG+xQoeC56F+RMaQqSH5y+rFlYPJVkgsY3G8FAJY8v2QHdPqQC1ExZLexIFCNV22eIV8UH7Xr0AoCwfD0juX1j94lMuu44/Na7dNNUXry7wKHchfrMoMp5w5fMtpIjGyW7LjO2s3zRG20y8X52LvO9X8OAUIHL9i/IbQy459OaZ42N1EwmC5ThOyqm+pn7rWLSrMTvLTs5ZVegcNealImuYutVuks4VeokiPoYR/BkXUqdgLyVdC6PE9ihZqsVMGxlSckJ/BzT9SdNxIuJHjvl4lERw/7wtN7mjsJBjtigmYcH8B79Bgbuq1w8C/zyO6yLdsF2LLhRXjsw2HiOndFY6ELM5QHDm4FwPlfpxiK9ODiGiBoNltR8UcrgfzBPKY/XyN6zx6qe2LXDRRLTjdEoz5LAKj+pjqPaLby9yDrtaCDBCLcncfn2ictkldRnpeZ+qxf3/7b+/y14L1VzPa1ymZhFIKPZjmI6Hf+kbQep/+0u6A8j58VX2ogMamzjmeI4kY2SJiAhNTTkUfR7GkV+dAbL+VP1jnpgs03bF1jd5UDk1CxvpTCkaZciHPY+wBsql26UHmXQgNmVGg6IpDpV7xYC53APhAfEf1S28OZqIx7r4fiAKJagBG6L3K56CTz5ZnFYtf2QxfKtgHZq3DDTOQe5KXTTFy6XThaa8uI1BwiERSqIjW9oAGXlA2ZJA6p3C04dmGH4ysia5BigB/5VfB08fQfwX2v2BcezmzGOy+xtndbK6aEerpjqR0iDIA3gcGrXqr/aSg1IGvVDvcaanGG7GilYZ9dA/X0tF8ULemzfzCAD2TOIUfrpQiM3bF99ZYXnEaaCvAGLS2Txnb0UUqFAc/xNZdjSFBJi5WiU5ORzhGlNvUlJir6cMAHa6EPJrsx77Ck9t56pJoVC6/16GEBuFvTg7tuUvb3IOSHpdTB1O9zgZiQy3nS/WbhKj+5YrYJHCu4ZhBjyB99p3BR6QW2hjSIysI3PB3NcBbn+t1FM9m4hSEU1n0Vx4iXzkf62PgiEBR/o20N/OR80UylNJMxj+ctj2a15QGnq6bYKhOFcvegm+ja4EhzA+SUzhmhBfzBnOsRU6uielAgD7hXlMbihRPNZtA6jKZBLvBLQktw81xetBh+HzWHbEdgcY5klYzMBiBRtWHJ2wQp5uEHQGofm7OalrYp0lv7J/fPXX+J14ZVB8Wt6/Kglakx5qiiR89B+UurdxMOMCKgn8P3/gwgO+onk8bMZG3Jumy/xtw1HBj9F0MSpwfECxltbB7QoWrVN2GM6CRLYS0KGpJfr+bqT8UrHrVB92k4R3vx59iN05MHs1kLkiCGD+7vWm18vrYB60J92pTcpGG0yxFOfpYq4wxfi9e+EOHBLDm4bUGA645Lir0vkkY4zvD1e/hq/Sc3mrEK23rhgPkhx0KMAXe1b+QIm1U92gNs43DxMsR+vcnssURi2p180wZcdGlsm/VVw5rQt2plDmLN3TUfWId5OFjhrrgaZk8hIPTg+1+kP2l9qJvpRmrEsCnjkyFxKxckdPFwAaBElmzv8SEMKhye7Z+YzV1QFm0C7W|FA3EJvxQ1I6Tc6F62bEe3k9pJHTsYzVfBSbZCa30IgI="}';

Future<Map<String, Object?>> object(CoreService core, String method, [List<Object?> args = const []]) async =>
    (await core.call(method, args))! as Map<String, Object?>;

Future<List<Map<String, Object?>>> list(CoreService core, String method, [List<Object?> args = const []]) async =>
    ((await core.call(method, args))! as List<Object?>).cast<Map<String, Object?>>();

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

String file(String text) => base64.encode(utf8.encode(text));

/// A vault with a login and a code.
Future<CoreService> vaultWithItems({Future<Pixels?> Function(String)? decode}) async {
  final core = await CoreService.start(
    CorePlatform(
      storage: AreaPreferences(MemoryArea()),
      clientFor: (_) => MockClient((request) async => http.Response('not found', 404)),
      deviceKeys: FakeDeviceKeys(),
      browserAuth: FakeBrowserAuth(),
      browser: Browser.chrome,
      sessionKey: testSessionKey,
      decodeImage: decode,
      clock: () => DateTime.fromMillisecondsSinceEpoch(clock, isUtc: true),
    ),
    const CoreData(publicSuffixList: smallSuffixList),
  );
  await core.call('createVault', [password]);
  return core;
}

Future<void> addItems(CoreService core) async {
  await core.call('saveLogin', [
    null,
    {
      'name': 'Orbit',
      'username': 'sam',
      'password': 'p4ss',
      'websites': ['orbit-cloud.com'],
    },
  ]);
  await core.call('addCode', [link]);
}

/// A page with the QR code of [modules] (a `size` by `size` string of 1 and 0) on it, as a screenshot would hold it.
Pixels pictureOf(Map<String, Object?> code) {
  final size = code['size']! as int;
  final modules = code['modules']! as String;
  const scale = 4;
  const quiet = 4;
  final side = (size + 2 * quiet) * scale;
  final argb = Int32List(side * side)..fillRange(0, side * side, 0xFFFFFFFF);
  for (var y = 0; y < size * scale; y++) {
    for (var x = 0; x < size * scale; x++) {
      if (modules[(y ~/ scale) * size + x ~/ scale] == '1') argb[(y + quiet * scale) * side + x + quiet * scale] = 0xFF000000;
    }
  }
  return (width: side, height: side, argb: argb);
}

void main() {
  group('opening a file', () {
    late CoreService from;
    late CoreService into;

    setUp(() async {
      from = await vaultWithItems();
      await addItems(from);
      into = await vaultWithItems();
    });

    test("tells a Klavidor export's contents, what it adds, and merges it into the vault", () async {
      final exported = await object(from, 'transferExport', [
        {'format': 'plain', 'password': password},
      ]);
      expect(exported['name'], matches(RegExp(r'^klavidor-export-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d\.json$')));
      final opened = await object(into, 'transferOpen', [file(exported['text']! as String)]);
      expect((opened['format'], opened['encrypted']), ('kemlock', false));
      final token = opened['token']! as String;

      final preview = await object(into, 'transferPreview', [token]);
      expect(preview['held'], containsPair('logins', 1));
      expect(preview['held'], containsPair('codes', 1));
      expect((preview['samples']! as List<Object?>).cast<Map<String, Object?>>().map((s) => s['name']), containsAll(['Orbit']));
      final plan = await object(into, 'transferPlan', [token, {}]);
      expect(plan['adding'], containsPair('logins', 1));
      expect(plan['adding'], containsPair('codes', 1));
      expect(plan['duplicates'], containsPair('logins', 0));
      expect(plan['canImport'], true);

      final applied = await object(into, 'transferApply', [token, {}]);
      expect(applied['added'], containsPair('logins', 1));
      expect((await list(into, 'logins')).single['name'], 'Orbit');
      expect((await list(into, 'codes')).single['issuer'], 'Orbit');
    });

    test('stamps what it adds as changed now and counts the change, so that sync carries it', () async {
      final exported = await object(from, 'transferExport', [
        {'format': 'plain', 'password': password},
      ]);
      final token = (await object(into, 'transferOpen', [file(exported['text']! as String)]))['token']! as String;
      await object(into, 'transferPreview', [token]);
      final before = into.vault.revision;

      await object(into, 'transferApply', [token, {}]);

      expect(into.vault.revision, greaterThan(before));
      expect(into.vault.lists.logins.single.updatedAt, clock);
      expect(into.vault.lists.accounts.single.updatedAt, clock);
    });

    test('brings back an item the Trash holds, with the file’s content, and leaves a live one alone (TH-M3)', () async {
      final text =
          (await object(from, 'transferExport', [
                {'format': 'plain', 'password': password},
              ]))['text']!
              as String;
      Future<Map<String, Object?>> importIt() async {
        final token = (await object(into, 'transferOpen', [file(text)]))['token']! as String;
        await object(into, 'transferPreview', [token]);
        return object(into, 'transferApply', [token, {}]);
      }

      await importIt();
      final id = into.vault.lists.logins.single.id;
      await into.call('deleteLogin', [id]);
      expect(await list(into, 'logins'), isEmpty);

      final applied = await importIt();

      expect(applied['added'], containsPair('logins', 1));
      expect(into.vault.lists.logins.single.id, id);
      expect(into.vault.lists.logins.single.isTrashed, isFalse);
      expect(await list(into, 'logins'), hasLength(1));
      expect(await list(into, 'trash'), isEmpty);
    });

    test('brings back a passkey the Trash holds, as it does a login', () async {
      await from.vault.saveChanged(
        (lists) => Lists(
          logins: lists.logins,
          accounts: lists.accounts,
          passkeys: [
            Passkey(
              id: 'p1',
              credentialId: 'Y3JlZGVudGlhbC0x',
              rpId: 'orbit-cloud.com',
              userHandle: 'dXNlcg',
              userName: 'sam',
              privateKey: 'a2V5',
              addedAt: 1,
            ),
          ],
        ),
      );
      final text =
          (await object(from, 'transferExport', [
                {'format': 'plain', 'password': password},
              ]))['text']!
              as String;
      Future<Map<String, Object?>> importIt() async {
        final token = (await object(into, 'transferOpen', [file(text)]))['token']! as String;
        await object(into, 'transferPreview', [token]);
        return object(into, 'transferApply', [token, {}]);
      }

      await importIt();
      await into.call('deletePasskey', [into.vault.lists.passkeys.single.id]);

      await importIt();

      expect(into.vault.lists.passkeys.where((passkey) => !passkey.isTrashed), hasLength(1));
    });

    test('a second import of the same file finds everything held, and has nothing to add', () async {
      final text =
          (await object(from, 'transferExport', [
                {'format': 'plain', 'password': password},
              ]))['text']!
              as String;
      for (var round = 0; round < 2; round++) {
        final token = (await object(into, 'transferOpen', [file(text)]))['token']! as String;
        await object(into, 'transferPreview', [token]);
        final plan = await object(into, 'transferPlan', [token, {}]);
        if (round == 0) {
          await object(into, 'transferApply', [token, {}]);
        } else {
          expect(plan['canImport'], false);
          expect(plan['duplicates'], containsPair('logins', 1));
          expect(plan['duplicates'], containsPair('codes', 1));
          await expectLater(into.call('transferApply', [token, {}]), failure('importNothing'));
        }
      }
      expect(await list(into, 'logins'), hasLength(1));
      expect(await list(into, 'codes'), hasLength(1));
    });

    test('replaces the vault\'s codes with the file\'s when asked, and only then', () async {
      await into.call('addCode', ['otpauth://totp/Other:me?secret=GEZDGNBVGY3TQOJQ&issuer=Other']);
      final text =
          (await object(from, 'transferExport', [
                {'format': 'links', 'password': password},
              ]))['text']!
              as String;
      final token = (await object(into, 'transferOpen', [file(text)]))['token']! as String;
      await object(into, 'transferPreview', [token]);

      await object(into, 'transferApply', [
        token,
        {'mode': 'replace'},
      ]);

      expect((await list(into, 'codes')).map((c) => c['issuer']), ['Orbit']);
    });

    test('opens an encrypted export only with its password', () async {
      final exported = await object(from, 'transferExport', [
        {'format': 'encrypted', 'password': password, 'exportPassword': 'transfer password'},
      ]);
      final opened = await object(into, 'transferOpen', [file(exported['text']! as String)]);
      expect(opened['encrypted'], true);
      final token = opened['token']! as String;

      await expectLater(into.call('transferPreview', [token]), failure('importBadPassword'));
      await expectLater(into.call('transferPreview', [token, 'another password']), failure('importBadPassword'));
      final preview = await object(into, 'transferPreview', [token, 'transfer password']);

      expect(preview['held'], containsPair('logins', 1));
      expect(preview['held'], containsPair('codes', 1));
    });

    test('reads a CSV of logins', () async {
      const csv = 'name,url,username,password\nGitHub,https://github.com,me,hunter2\nMail,https://mail.example.com,me,pw\n';
      final opened = await object(into, 'transferOpen', [file(csv)]);
      expect(opened['format'], 'csv');
      final token = opened['token']! as String;

      await object(into, 'transferPreview', [token]);
      await object(into, 'transferApply', [token, {}]);

      expect((await list(into, 'logins')).map((l) => l['name']), unorderedEquals(['GitHub', 'Mail']));
    });

    test('opens a Bitwarden export protected by a password, only with the password, and merges it', () async {
      final opened = await object(into, 'transferOpen', [file(bitwardenEncrypted)]);
      expect(opened['format'], 'bitwarden');
      expect(opened['encrypted'], isTrue);
      final token = opened['token']! as String;

      await expectLater(into.call('transferPreview', [token, 'not it']), failure('importBadPassword'));
      await expectLater(into.call('transferPreview', [token]), failure('importBadPassword'));
      final preview = await object(into, 'transferPreview', [token, bitwardenPassword]);
      expect((preview['held']! as Map<String, Object?>)['logins'], 1);
      expect((preview['held']! as Map<String, Object?>)['notes'], 1);
      await object(into, 'transferApply', [token, {}]);

      expect((await list(into, 'logins')).map((l) => l['name']), contains('Sealed Harbor'));
    });

    test("reads a LastPass CSV as LastPass's, with its secure notes", () async {
      const csv =
          'url,username,password,totp,extra,name,grouping,fav\n'
          'https://github.com,me,hunter2,,,GitHub,Work,0\n'
          'http://sn,,,,"NoteType:Secure Note\nNotes:the safe code is 1234",Safe,Home,0\n';
      final opened = await object(into, 'transferOpen', [file(csv)]);
      expect(opened['format'], 'lastPass');
      expect(opened.containsKey('columns'), isFalse);
      final token = opened['token']! as String;

      final preview = await object(into, 'transferPreview', [token]);
      final held = preview['held']! as Map<String, Object?>;
      expect(held['logins'], 1);
      expect(held['notes'], 1);
      await object(into, 'transferApply', [token, {}]);

      expect((await list(into, 'logins')).map((l) => l['name']), contains('GitHub'));
    });

    test('asks which column is which for a CSV nobody knows, and reads it by the mapping chosen', () async {
      const csv = 'Site,Who,Secret,Remark\nGitHub,me,hunter2,work\nMail,me,pw,\n';
      final opened = await object(into, 'transferOpen', [file(csv)]);
      expect(opened['format'], 'genericCsv');
      final columns = opened['columns']! as Map<String, Object?>;
      expect(columns['header'], ['Site', 'Who', 'Secret', 'Remark']);
      final suggested = columns['suggested']! as Map<String, Object?>;
      expect(suggested['name'], 0);
      expect(suggested['password'], 2);
      final token = opened['token']! as String;

      // The person says the Site column is the username too (the guess has none): what was chosen is what is read
      final preview = await object(into, 'transferPreview', [
        token,
        null,
        {'name': 0, 'username': 0, 'password': 2},
      ]);
      expect((preview['held']! as Map<String, Object?>)['logins'], 2);
      await object(into, 'transferApply', [token, {}]);

      final logins = await list(into, 'logins');
      expect(logins.map((l) => l['username']), containsAll(['GitHub', 'Mail']));
    });

    test('refuses a column mapping that is not one', () async {
      final token = (await object(into, 'transferOpen', [file('Site,Who,Secret\nGitHub,me,hunter2\n')]))['token']! as String;
      await expectLater(into.call('transferPreview', [token, null, 'name']), failure(CoreFailure.invalid));
      await expectLater(
        into.call('transferPreview', [
          token,
          null,
          {'name': -1},
        ]),
        failure(CoreFailure.invalid),
      );
      await expectLater(
        into.call('transferPreview', [
          token,
          null,
          {'password': 'one'},
        ]),
        failure(CoreFailure.invalid),
      );
    });

    test('a mapping that names no password, user or address reads nothing', () async {
      final token = (await object(into, 'transferOpen', [file('Site,Who,Secret\nGitHub,me,hunter2\n')]))['token']! as String;
      await expectLater(
        into.call('transferPreview', [
          token,
          null,
          {'name': 0},
        ]),
        failure('importUnsupported'),
      );
    });

    test("reads Enpass's JSON, and says Proton Pass's encrypted export needs decrypting there", () async {
      const enpass =
          '{"folders":[],"items":[{"uuid":"a1","title":"GitHub","category":"login","favorite":0,"createdAt":1700000000,'
          '"updated_at":1700000001,"fields":[{"type":"username","label":"Username","value":"me","order":1},'
          '{"type":"password","label":"Password","value":"hunter2","order":2},'
          '{"type":"url","label":"Website","value":"https://github.com","order":3}]}]}';
      final opened = await object(into, 'transferOpen', [file(enpass)]);
      expect(opened['format'], 'enpass');
      final token = opened['token']! as String;
      final preview = await object(into, 'transferPreview', [token]);
      expect((preview['held']! as Map<String, Object?>)['logins'], 1);

      const proton = '{"version":"1.0.0","encrypted":true,"salt":"c2FsdA==","content":"-----BEGIN PGP MESSAGE-----"}';
      final locked = await object(into, 'transferOpen', [file(proton)]);
      expect(locked['format'], 'protonPass');
      await expectLater(into.call('transferPreview', [locked['token']]), failure('importProtonEncrypted'));
    });

    test('says what it cannot read, and refuses a file that is not an export', () async {
      await expectLater(into.call('transferOpen', [file('hello, this is no export')]), failure('importUnsupported'));
      await expectLater(into.call('transferOpen', ['!!! not base64']), failure(CoreFailure.invalid));
      await expectLater(
        into.call('transferOpen', [file('{"encrypted": false, "items": []}')]).then((opened) {
          final token = (opened! as Map<String, Object?>)['token']! as String;
          return into.call('transferPreview', [token]);
        }),
        failure('importEmpty'),
      );
    });

    test('forgets the file once the vault locks, and keeps one file at a time', () async {
      final first = (await object(into, 'transferOpen', [file(link)]))['token']! as String;
      final second = (await object(into, 'transferOpen', [file(link)]))['token']! as String;

      await expectLater(into.call('transferPreview', [first]), failure(CoreFailure.notFound));
      await into.call('lock');
      await into.call('unlock', [password]);
      await expectLater(into.call('transferPreview', [second]), failure(CoreFailure.notFound));
    });

    test('an export counts the File items among the attached files it cannot hold', () async {
      final file = NoteAttachment(id: 'a1', name: 'a.pdf', size: 1, key: 'a2V5', addedAt: 1);
      await into.vault.applySynced(
        Lists(
          notes: [
            SecureNote(id: 'n1', title: 'Papers', text: '', attachments: [file], addedAt: 1),
          ],
          files: [VaultFile(id: 'f1', name: 'Scan', file: file, addedAt: 1)],
        ),
      );
      final info = await object(into, 'transferExportInfo');
      expect(info['attachedFiles'], 2);
    });

    test('needs the vault open', () async {
      await into.call('lock');

      await expectLater(into.call('transferOpen', [file(link)]), failure(CoreFailure.locked));
      await expectLater(into.call('transferExportInfo'), failure(CoreFailure.locked));
    });
  });

  group('what goes in', () {
    Map<String, Object?> item(String title, List<Object?> credentials) => {
      'id': title,
      'title': title,
      'scope': {
        'urls': ['https://$title.example'],
        'androidApps': <Object?>[],
      },
      'credentials': credentials,
      'tags': <Object?>[],
    };
    Map<String, Object?> account(String name, List<Object?> items) => {
      'id': name,
      'username': name,
      'email': '$name@example.com',
      'items': items,
      'collections': <Object?>[],
    };
    final basic = {
      'type': 'basic-auth',
      'username': {'fieldType': 'string', 'value': 'ada'},
      'password': {'fieldType': 'concealed-string', 'value': 'pw-1'},
    };
    final totp = {'type': 'totp', 'secret': 'JBSWY3DPEHPK3PXP', 'period': 30, 'digits': 6, 'algorithm': 'sha1'};

    test('a replace with every place that holds codes left out leaves the vault’s codes alone', () async {
      final into = await vaultWithItems();
      await into.call('addCode', [link]);
      final doc = {
        'version': {'major': 1, 'minor': 0},
        'exporterRpId': 'exporter.example.com',
        'exporterDisplayName': 'Exporter app',
        'timestamp': 1705228800,
        'accounts': [
          account('coded', [
            item('Coded', [basic, totp]),
          ]),
          account('plain', [
            item('Plain', [basic]),
          ]),
        ],
      };
      final opened = await object(into, 'transferOpen', [file(jsonEncode(doc))]);
      final token = opened['token']! as String;
      final preview = await object(into, 'transferPreview', [token]);
      final units = (preview['units']! as List<Object?>).cast<Map<String, Object?>>();
      // The place with the code has two entries (its login and its code), the other one
      final coded = units.firstWhere((unit) => unit['count'] == 2)['id']! as String;
      final options = {
        'mode': 'replace',
        'excluded': [coded],
      };

      final plan = await object(into, 'transferPlan', [token, options]);

      expect(plan['canImport'], false);
      await expectLater(into.call('transferApply', [token, options]), failure('importNothing'));
      expect((await list(into, 'codes')).map((c) => c['issuer']), ['Orbit']);
    });

    test('Klavidor’s own QR transfer replaces the backup codes too, as the app does', () async {
      final from = await vaultWithItems();
      await addItems(from);
      const shared = BackupService(
        id: 'shared',
        serviceName: 'Shared',
        codes: [BackupCode(code: 'aaaa-1111')],
        addedAt: 1,
      );
      await from.vault.saveImported((held) => Lists(accounts: held.accounts, backupServices: const [shared]));
      final out = await object(from, 'transferExportQr', [
        {'format': 'kemlockPlain', 'password': password},
      ]);
      final codes = (out['codes']! as List<Object?>).cast<Map<String, Object?>>();
      final pictures = {for (final (index, code) in codes.indexed) 'data:image/png;base64,$index': pictureOf(code)};
      final into = await vaultWithItems(decode: (url) async => pictures[url]);
      const held = BackupService(
        id: 'held',
        serviceName: 'Held',
        codes: [BackupCode(code: 'bbbb-2222')],
        addedAt: 1,
      );
      await into.vault.saveImported((_) => const Lists(backupServices: [held]));

      final opened = await object(into, 'transferOpenQr', [pictures.keys.toList()]);
      final token = opened['token']! as String;
      await object(into, 'transferPreview', [token]);
      await object(into, 'transferApply', [
        token,
        {'mode': 'replace'},
      ]);

      expect(into.vault.lists.backupServices.map((s) => s.serviceName), ['Shared']);
    });

    test('items of a shared space come in as the person’s own, and notes without their files, and the preview says so', () async {
      const note = SecureNote(
        id: 'n1',
        title: 'Passport',
        spaceId: 'family',
        addedAt: 1,
        attachments: [NoteAttachment(id: 'f1', name: 'scan.pdf', size: 3, key: 'a2V5', addedAt: 1)],
      );
      final text = exportVaultPlaintext(
        const [],
        const [],
        logins: const [Login(id: 'l1', name: 'Shared login', username: 'me', password: 'pw', spaceId: 'family', addedAt: 1)],
        notes: const [note],
      );
      final into = await vaultWithItems();
      final token = (await object(into, 'transferOpen', [file(text)]))['token']! as String;

      final preview = await object(into, 'transferPreview', [token]);
      await object(into, 'transferApply', [token, {}]);

      expect(preview['spaceItems'], 2);
      expect(preview['attachedFiles'], 1);
      expect(into.vault.lists.logins.single.spaceId, isNull);
      expect(into.vault.lists.notes.single.spaceId, isNull);
      expect(into.vault.lists.notes.single.files, isEmpty);
    });
  });

  group('files in an export', () {
    final plain = Uint8List.fromList(List.generate(70000, (i) => (i * 17) % 251));

    Future<CoreService> vaultWithFiles() async {
      final core = await vaultWithItems();
      await core.vault.applySynced(
        Lists(
          notes: [const SecureNote(id: 'n1', title: 'Papers', text: 't', addedAt: 1)],
        ),
      );
      final staged = await object(core, 'stageItemFile', [base64Encode(plain), null]);
      await core.call('addAttachments', [
        'n1',
        [
          {'handle': staged['handle'], 'name': 'scan.pdf', 'type': 'application/pdf'},
        ],
      ]);
      final second = await object(core, 'stageItemFile', [
        base64Encode([1, 2, 3]),
        null,
      ]);
      await core.call('saveFile', [
        null,
        {
          'name': 'Tiny',
          'staged': {'handle': second['handle'], 'name': 'tiny.bin'},
        },
      ]);
      return core;
    }

    Future<Map<String, Object?>> exportOf(CoreService core, {bool include = true, String format = 'encrypted'}) =>
        object(core, 'transferExport', [
          {'format': format, 'password': password, 'exportPassword': 'transfer password', 'includeFiles': include},
        ]);

    test('says how many files an export could carry and how big they are', () async {
      final core = await vaultWithFiles();

      final info = await object(core, 'transferExportInfo');

      expect(info['attachedFiles'], 2);
      expect(info['fileBytes'], kma1Length(plain.length) + kma1Length(3));
      expect(info['filesLimit'], maxExportFileBytes);
    });

    test('files an import stores are not swept before the merge that names them is written', () async {
      final from = await vaultWithFiles();
      final exported = await exportOf(from);
      final into = await vaultWithItems();
      final opened = await object(into, 'transferOpen', [exported['data']]);
      final token = opened['token']! as String;
      await object(into, 'transferPreview', [token, 'transfer password']);
      var importing = true;
      Future<void> sweeping() async {
        while (importing) {
          await into.itemFiles.sweep();
          // A sweep of a memory store finishes in microtasks alone: without a turn of the event loop, the import (which waits for
          // timers and isolates) would never be given one, and the test would hang
          await Future<void>.delayed(Duration.zero);
        }
      }

      final sweeper = sweeping();
      final applied = await object(into, 'transferApply', [token, {}]).whenComplete(() => importing = false);
      await sweeper;

      expect(applied['files'], {'stored': 2, 'missing': 0});
      for (final note in into.vault.lists.notes.where((n) => n.files.isNotEmpty)) {
        for (final file in note.files) {
          expect(await into.sync.fileBlobs.exists(into.vault.registry.active, file.id), isTrue);
        }
      }
      expect(await into.sync.fileBlobs.exists(into.vault.registry.active, into.vault.lists.files.single.file.id), isTrue);
    });

    test('an encrypted export that includes them is a zip, and imports into another vault with its files, which open', () async {
      final from = await vaultWithFiles();
      final exported = await exportOf(from);
      expect(exported['name'], endsWith('.zip'));
      expect((exported['mime'], exported['filesMissing']), ('application/zip', 0));
      final bytes = base64Decode(exported['data']! as String);
      expect(isExportArchive(bytes), isTrue);
      expect(readExportArchive(bytes).files, hasLength(2));

      final into = await vaultWithItems();
      final opened = await object(into, 'transferOpen', [exported['data']]);
      expect((opened['format'], opened['encrypted'], opened['archiveFiles']), ('kemlock', true, 2));
      final token = opened['token']! as String;
      final preview = await object(into, 'transferPreview', [token, 'transfer password']);
      expect(preview['attachedFiles'], 0);
      final plan = await object(into, 'transferPlan', [token, {}]);
      expect(plan['canImport'], true);
      final applied = await object(into, 'transferApply', [token, {}]);

      expect(applied['files'], {'stored': 2, 'missing': 0});
      expect(into.vault.lists.notes.where((n) => n.id == 'n1').single.files.single.name, 'scan.pdf');
      expect(into.vault.lists.files.single.name, 'Tiny');
      final note = into.vault.lists.notes.firstWhere((n) => n.id == 'n1');
      final handle =
          (await object(into, 'openItemFile', [
                {'kind': 'note', 'id': 'n1'},
                note.files.single.id,
              ]))['handle']!
              as String;
      final out = BytesBuilder();
      for (var index = 0; ; index++) {
        final piece = (await into.call('readOpened', [handle, index]))! as String;
        if (piece.isEmpty) break;
        out.add(base64Decode(piece));
      }
      expect(out.takeBytes(), plain);
    });

    test('without the choice, an encrypted export is the plain json file, and a plain export never carries files', () async {
      final core = await vaultWithFiles();

      final without = await exportOf(core, include: false);
      final plainWith = await exportOf(core, format: 'plain');

      expect(without['name'], endsWith('.json'));
      expect(without['data'], isNull);
      expect(plainWith['name'], endsWith('.json'));
      expect(plainWith['data'], isNull);
      expect(plainWith['text'], contains('"scheme": "plaintext"'));
    });

    test('an export without the files imports with the notes as before, and says the files are missing', () async {
      final from = await vaultWithFiles();
      final exported = await exportOf(from, include: false);
      final into = await vaultWithItems();
      final token = (await object(into, 'transferOpen', [file(exported['text']! as String)]))['token']! as String;

      final preview = await object(into, 'transferPreview', [token, 'transfer password']);
      await object(into, 'transferApply', [token, {}]);

      expect(preview['attachedFiles'], 2);
      expect(into.vault.lists.files, isEmpty);
      expect(into.vault.lists.notes.firstWhere((n) => n.id == 'n1').files, isEmpty);
    });

    test('a file the vault no longer holds is left out of the archive and counted', () async {
      final from = await vaultWithFiles();
      final id = from.vault.lists.files.single.file.id;
      await from.sync.fileBlobs.delete(from.vault.registry.active, id);

      final exported = await exportOf(from);

      expect(exported['filesMissing'], 1);
      expect(readExportArchive(base64Decode(exported['data']! as String)).files, hasLength(1));
    });

    test('more files than an export holds are refused, and the export can be made without them', () async {
      final core = await vaultWithItems();
      final big = NoteAttachment(id: 'big', name: 'big.bin', size: 40 * 1024 * 1024, key: 'a2V5', addedAt: 1);
      await core.vault.applySynced(
        Lists(
          notes: [
            SecureNote(id: 'n1', title: 'Big', text: '', attachments: [big], addedAt: 1),
          ],
        ),
      );

      await expectLater(exportOf(core), failure('exportFilesTooLarge'));
      expect((await exportOf(core, include: false))['name'], endsWith('.json'));
    });

    test('a file in an archive that its key does not open is left out and counted missing', () async {
      final from = await vaultWithFiles();
      final exported = await exportOf(from);
      final archive = readExportArchive(base64Decode(exported['data']! as String));
      final id = archive.files.keys.first;
      final damaged = Uint8List.fromList(archive.files[id]!())..[20] ^= 1;
      final zip = await buildExportArchive(
        exportJson: archive.exportJson,
        files: [
          for (final entry in archive.files.entries)
            (id: entry.key, name: null, bytes: () async => entry.key == id ? damaged : entry.value()),
        ],
      );
      final into = await vaultWithItems();
      final token = (await object(into, 'transferOpen', [base64Encode(zip)]))['token']! as String;
      await object(into, 'transferPreview', [token, 'transfer password']);

      final applied = await object(into, 'transferApply', [token, {}]);

      expect((applied['files']! as Map<String, Object?>)['missing'], 1);
      expect((applied['files']! as Map<String, Object?>)['stored'], 1);
    });
  });

  group('exporting', () {
    test('puts a code tied by the account’s item id into its login’s entry', () async {
      final core = await vaultWithItems();
      final owner = Owner.user('11111111-2222-4333-8444-555555555555');
      core.vault.accountOwner = () => owner;
      await core.vault.applySynced(
        Lists(
          logins: const [Login(id: 'acc-1', name: 'GitHub', username: 'octocat', password: 'pw', addedAt: 1)],
          accounts: [
            OtpAccount(
              id: 'code-1',
              issuer: 'GitHub',
              label: 'octocat',
              secret: 'JBSWY3DPEHPK3PXP',
              linkedLoginId: itemUuid('acc-1', owner),
              addedAt: 1,
            ),
          ],
        ),
      );
      final cxf = await object(core, 'transferExport', [
        {
          'format': 'cxf',
          'password': password,
          'kinds': ['logins', 'codes'],
        },
      ]);
      final written = jsonDecode(cxf['text']! as String) as Map<String, Object?>;
      final accounts = (written['accounts']! as List<Object?>).cast<Map<String, Object?>>();
      expect(accounts.single['items'], hasLength(1));
    });

    late CoreService core;

    setUp(() async {
      core = await vaultWithItems();
      await addItems(core);
    });

    test('asks for the vault password, counts a wrong one like the lock screen does, and clears the count when it is right', () async {
      await expectLater(
        core.call('transferExport', [
          {'format': 'plain', 'password': 'wrong'},
        ]),
        failure('badPassword'),
      );
      expect(await object(core, 'state'), containsPair('wrongPasswords', 1));

      final exported = await object(core, 'transferExport', [
        {'format': 'plain', 'password': password},
      ]);

      expect(exported['text'], contains('"scheme": "plaintext"'));
      expect(await object(core, 'state'), containsPair('wrongPasswords', 0));
      // A wrong one makes the next try wait
      expect(VaultService.confirmDelay(0), Duration.zero);
      expect([for (var failures = 1; failures <= 7; failures++) VaultService.confirmDelay(failures).inSeconds], [1, 2, 4, 8, 16, 30, 30]);
      expect(core.vault.session, isNotNull);
    });

    test('says what the vault holds before anything leaves', () async {
      final info = await object(core, 'transferExportInfo');

      expect(info['counts'], containsPair('logins', 1));
      expect(info['counts'], containsPair('codes', 1));
      expect(info['spaceItems'], 0);
      expect(info['cxf'], containsPair('sendable', containsPair('logins', 1)));
    });

    test('writes an encrypted export that opens with its password and holds what the vault does', () async {
      final exported = await object(core, 'transferExport', [
        {'format': 'encrypted', 'password': password, 'exportPassword': 'transfer password'},
      ]);

      expect(exported['text'], isNot(contains('p4ss')));
      expect(exported['text'], isNot(contains('JBSWY3DPEHPK3PXP')));
      expect(exported['counts'], containsPair('logins', 1));
    });

    test('wants an export password of eight characters', () async {
      await expectLater(
        core.call('transferExport', [
          {'format': 'encrypted', 'password': password, 'exportPassword': 'short'},
        ]),
        failure('exportTooShort'),
      );
    });

    test('writes the logins as a CSV, the codes as links, and the items as Credential Exchange', () async {
      final csv = await object(core, 'transferExport', [
        {'format': 'csv', 'password': password},
      ]);
      final links = await object(core, 'transferExport', [
        {'format': 'links', 'password': password},
      ]);
      final cxf = await object(core, 'transferExport', [
        {
          'format': 'cxf',
          'password': password,
          'kinds': ['logins', 'codes'],
        },
      ]);

      expect(csv['text'], startsWith('folder,favorite,type,name'));
      expect(csv['text'], contains('Orbit'));
      expect(links['text'], startsWith('otpauth://totp/Orbit'));
      expect((jsonDecode(cxf['text']! as String) as Map<String, Object?>)['exporterDisplayName'], 'Kemlock');
      await expectLater(
        core.call('transferExport', [
          {'format': 'cxf', 'password': password, 'kinds': <String>[]},
        ]),
        failure(CoreFailure.invalid),
      );
    });

    test('writes no item’s history in the clear, and none from the Trash (TH-H3)', () async {
      final id = core.vault.lists.logins.single.id;
      await core.call('saveLogin', [
        id,
        {
          'name': 'Orbit',
          'username': 'changed',
          'password': 'p4ss',
          'websites': ['orbit-cloud.com'],
        },
      ]);
      await core.call('saveLogin', [
        null,
        {
          'name': 'Harbor',
          'username': 'sam',
          'password': 'harbor-pw',
          'websites': ['harbor.example'],
        },
      ]);
      expect(core.vault.lists.logins.first.extra, contains('history'));
      await core.call('deleteLogin', [core.vault.lists.logins.last.id]);

      for (final format in ['plain', 'csv', 'bitwarden']) {
        final exported = await object(core, 'transferExport', [
          {'format': format, 'password': password},
        ]);
        expect(exported['text'], isNot(contains('"history"')), reason: format);
        expect(exported['text'], isNot(contains('harbor-pw')), reason: format);
        expect(exported['text'], contains('changed'), reason: format);
      }
      // The encrypted export is the owner's own backup, which keeps what the items were
      final encrypted = await object(core, 'transferExport', [
        {'format': 'encrypted', 'password': password, 'exportPassword': 'transfer password'},
      ]);
      expect(encrypted['counts'], containsPair('logins', 1));
    });

    test('writes Bitwarden’s JSON: the login with its code, and what it left out', () async {
      final exported = await object(core, 'transferExport', [
        {'format': 'bitwarden', 'password': password},
      ]);

      final items = (jsonDecode(exported['text']! as String) as Map<String, Object?>)['items']! as List<Object?>;
      expect(items.single, containsPair('name', 'Orbit'));
      expect(exported['name'], matches(RegExp(r'^klavidor-bitwarden-.*\.json$')));
      expect(exported['counts'], containsPair('logins', 1));
      // The code of the vault is no login's, so it has no Bitwarden item
      expect(exported['leftOut'], [
        {'title': '', 'reason': 'noBitwardenItem', 'count': 1},
      ]);
      await expectLater(
        core.call('transferExport', [
          {'format': 'bitwarden', 'password': 'wrong'},
        ]),
        failure('badPassword'),
      );
    });

    test('leaves the items of shared spaces out, and says how many', () async {
      await core.vault.saveImported(
        (lists) => Lists(
          accounts: lists.accounts,
          logins: [
            ...lists.logins,
            lists.logins.single.copyWith(id: 'in-a-space', spaceId: 'family'),
          ],
        ),
      );

      final exported = await object(core, 'transferExport', [
        {'format': 'plain', 'password': password},
      ]);

      expect(exported['spaceItems'], 1);
      expect(exported['text'], isNot(contains('in-a-space')));
    });
  });

  group('QR codes', () {
    test('the transfer codes of Google Authenticator are ones that read, and read back as the vault\'s codes', () async {
      final core = await vaultWithItems();
      await addItems(core);

      final out = await object(core, 'transferExportQr', [
        {'format': 'google', 'password': password},
      ]);

      final codes = (out['codes']! as List<Object?>).cast<Map<String, Object?>>();
      expect(codes, hasLength(1));
      final size = codes.single['size']! as int;
      expect((codes.single['modules']! as String).length, size * size);
      final read = readQrCode(pictureOf(codes.single));
      expect(read, startsWith('otpauth-migration://offline?data='));
      expect(parseGoogleMigration(read!)!.accounts.single.issuer, 'Orbit');
    });

    test('Klavidor\'s own transfer opens with its password, from images of the codes', () async {
      final from = await vaultWithItems();
      await addItems(from);
      final out = await object(from, 'transferExportQr', [
        {'format': 'kemlock', 'password': password, 'transferPassword': 'transfer password'},
      ]);
      final codes = (out['codes']! as List<Object?>).cast<Map<String, Object?>>();
      final pictures = {for (final (index, code) in codes.indexed) 'data:image/png;base64,$index': pictureOf(code)};
      final into = await vaultWithItems(decode: (url) async => pictures[url]);

      final opened = await object(into, 'transferOpenQr', [pictures.keys.toList()]);
      expect((opened['format'], opened['encrypted']), ('kemlockQr', true));
      final token = opened['token']! as String;
      await expectLater(into.call('transferPreview', [token, 'wrong password']), failure('importBadPassword'));
      final preview = await object(into, 'transferPreview', [token, 'transfer password']);
      await object(into, 'transferApply', [token, {}]);

      expect(preview['held'], containsPair('codes', 1));
      expect((await list(into, 'codes')).single['issuer'], 'Orbit');
    });

    test('an image with no code is counted, and images of nothing Klavidor reads are refused', () async {
      final blank = (width: 100, height: 100, argb: Int32List(100 * 100)..fillRange(0, 100 * 100, 0xFFFFFFFF));
      final core = await vaultWithItems(decode: (url) async => blank);

      await expectLater(
        core.call('transferOpenQr', [
          ['data:image/png;base64,x'],
        ]),
        failure('importUnsupported'),
      );
    });

    test('wants a transfer password of eight characters', () async {
      final core = await vaultWithItems();
      await addItems(core);

      await expectLater(
        core.call('transferExportQr', [
          {'format': 'kemlock', 'password': password, 'transferPassword': 'short'},
        ]),
        failure('exportTooShort'),
      );
    });
  });
}
