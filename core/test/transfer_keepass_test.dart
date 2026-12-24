// KeePass databases opened in the browser's core (docs/plans/add-transfer.md, "KeePass"): the file is told from the others when it is
// opened, its password and key file open it at the preview, and what it holds merges in as logins and codes. The fixtures are Klavidor-core's
// (written by its tool/fixtures/keepass_fixtures.py; the database password is "fixture password").
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:kemlock_core/crypto/argon2.dart' show Argon2Type;
import 'package:kemlock_core/features/import/formats/keepass/kdbx_container.dart' show Argon2Kdf, AesKdf;
import 'package:kemlock_core/features/import/formats/keepass/keepass_import.dart' show KdbxException, KdbxProblem;
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:kemlock_extension_core/src/transfer_service.dart' show runBoundedKdf;
import 'package:test/test.dart';

import 'support.dart';

const password = 'correct horse battery staple';
const databasePassword = 'fixture password';

Future<Map<String, Object?>> object(CoreService core, String method, [List<Object?> args = const []]) async =>
    (await core.call(method, args))! as Map<String, Object?>;

Matcher failure(String code) => throwsA(isA<CoreFailure>().having((e) => e.code, 'code', code));

List<int> fixture(String name) => File('test/fixtures/keepass/$name').readAsBytesSync();

String base64Of(String name) => base64.encode(fixture(name));

const xml =
    '<?xml version="1.0" encoding="utf-8"?><KeePassFile><Meta><RecycleBinEnabled>False</RecycleBinEnabled></Meta><Root><Group>'
    '<UUID>AgICAgICAgICAgICAgICAg==</UUID><Name>Root</Name>'
    '<Entry><UUID>AAAAAAAAAAAAAAAAAAAAAQ==</UUID><String><Key>Title</Key><Value>Plain</Value></String>'
    '<String><Key>UserName</Key><Value>me</Value></String><String><Key>Password</Key><Value ProtectInMemory="True">pw</Value></String>'
    '</Entry></Group></Root></KeePassFile>';

void main() {
  late CoreService core;

  setUp(() async {
    core = await startCore(MemoryArea());
    await core.call('createVault', [password]);
  });

  Future<Map<String, Object?>> open(String data) => object(core, 'transferOpen', [data]);

  for (final name in ['kdbx3-aes-salsa20.kdbx', 'kdbx4-aeskdf-aes-chacha20.kdbx']) {
    test('opens $name with its password, and merges its logins and its code', () async {
      final opened = await open(base64Of(name));
      expect(opened, containsPair('format', 'keepass'));
      expect(opened, containsPair('encrypted', true));
      final token = opened['token']! as String;

      final preview = await object(core, 'transferPreview', [token, databasePassword]);
      expect(preview['format'], 'keepass');
      expect(preview['held'], allOf(containsPair('logins', 2), containsPair('codes', 1)));
      final names = [for (final sample in (preview['samples']! as List<Object?>).cast<Map<String, Object?>>()) sample['name']];
      expect(names, containsAll(['Fixture login', 'In folder']));

      final applied = await object(core, 'transferApply', [token, <String, Object?>{}]);
      expect(applied['added'], allOf(containsPair('logins', 2), containsPair('codes', 1)));
      final logins = core.vault.lists.logins;
      expect(logins.map((login) => login.name), ['Fixture login', 'In folder']);
      expect(logins.first.password, 'fixture-pass-1');
      expect(core.vault.lists.accounts.single.secret, 'JBSWY3DPEHPK3PXP');
      expect(logins.first.accountId, core.vault.lists.accounts.single.id);
    });
  }

  test('says a wrong password is wrong, keeps the file open, and opens with the right one', () async {
    final token = (await open(base64Of('kdbx4-aeskdf-aes-chacha20.kdbx')))['token']! as String;
    await expectLater(core.call('transferPreview', [token, 'not it']), failure('importKdbxWrongCredentials'));
    await expectLater(core.call('transferPreview', [token]), failure('importKdbxCredentialsMissing'));
    final preview = await object(core, 'transferPreview', [token, databasePassword]);
    expect(preview['held'], containsPair('logins', 2));
  });

  test('takes "the password is empty" as a credential of its own, which a database with a password does not open with', () async {
    final token = (await open(base64Of('kdbx4-aeskdf-aes-chacha20.kdbx')))['token']! as String;
    // Nothing typed and no key file: nothing to open it with
    await expectLater(core.call('transferPreview', [token, null, null, null, false]), failure('importKdbxCredentialsMissing'));
    // The empty password is then the key (so this database, which has a password, is not opened), and a typed one still opens it
    await expectLater(core.call('transferPreview', [token, null, null, null, true]), failure('importKdbxWrongCredentials'));
    final preview = await object(core, 'transferPreview', [token, databasePassword, null, null, false]);
    expect(preview['held'], containsPair('logins', 2));
  });

  test('opens an Argon2id database under a password and a key file, and refuses one without the key file', () async {
    final token = (await open(base64Of('kdbx4-argon2id-chacha20-keyfile.kdbx')))['token']! as String;
    await expectLater(core.call('transferPreview', [token, databasePassword]), failure('importKdbxWrongCredentials'));
    final preview = await object(core, 'transferPreview', [token, databasePassword, null, base64Of('fixture.keyx')]);
    expect(preview['held'], containsPair('logins', 2));
  });

  test('leaves the attachments out, and a file with a bad key file says so', () async {
    final token = (await open(base64Of('kdbx3-aes-salsa20.kdbx')))['token']! as String;
    await expectLater(core.call('transferPreview', [token, databasePassword, null, '!!!']), failure(CoreFailure.invalid));
    final preview = await object(core, 'transferPreview', [token, databasePassword]);
    expect(preview['attachedFiles'], 0);
  });

  test('reads the unencrypted XML export without a password, and only ever adds', () async {
    final opened = await open(base64.encode(utf8.encode(xml)));
    expect(opened, containsPair('format', 'keepass'));
    expect(opened, containsPair('encrypted', false));
    final token = opened['token']! as String;
    final preview = await object(core, 'transferPreview', [token]);
    expect(preview['held'], containsPair('logins', 1));
    // Replace is for a backup of the codes: a KeePass file adds, whatever is asked
    final plan = await object(core, 'transferPlan', [
      token,
      <String, Object?>{'mode': 'replace'},
    ]);
    expect(plan['canImport'], true);
    await core.call('transferApply', [
      token,
      <String, Object?>{'mode': 'replace'},
    ]);
    expect(core.vault.lists.logins.single.name, 'Plain');
  });

  test('refuses a key derivation that asks for more than the browser can do on one thread, before it runs', () async {
    Argon2Kdf argon({required int memoryKiB, required int iterations}) => Argon2Kdf(
      type: Argon2Type.id,
      salt: Uint8List(16),
      parallelism: 1,
      memoryKiB: memoryKiB,
      iterations: iterations,
      version: 0x13,
      secret: Uint8List(0),
      associatedData: Uint8List(0),
    );
    final key = Uint8List(32);
    Matcher tooHeavy() => throwsA(isA<KdbxException>().having((e) => e.problem, 'problem', KdbxProblem.tooHeavy));
    // 300 MiB of memory is over 256 MiB, and 512 MiB for two passes is over a million KiB-passes
    await expectLater(runBoundedKdf(key, argon(memoryKiB: 300 * 1024, iterations: 1)), tooHeavy());
    await expectLater(runBoundedKdf(key, argon(memoryKiB: 200 * 1024, iterations: 6)), tooHeavy());
    // Overflowing 64-bit multiplication (memoryKiB * iterations) and non-positive parameters are refused too
    await expectLater(runBoundedKdf(key, argon(memoryKiB: 1024, iterations: 1 << 54)), tooHeavy());
    await expectLater(runBoundedKdf(key, argon(memoryKiB: 0, iterations: 1)), tooHeavy());
    await expectLater(runBoundedKdf(key, argon(memoryKiB: -64, iterations: 1)), tooHeavy());
    await expectLater(runBoundedKdf(key, argon(memoryKiB: 64, iterations: 0)), tooHeavy());
    await expectLater(runBoundedKdf(key, argon(memoryKiB: 64, iterations: -1)), tooHeavy());
    // AES-KDF rounds must be positive and within the browser's single-thread cap
    await expectLater(runBoundedKdf(key, AesKdf(Uint8List(32), 0)), tooHeavy());
    await expectLater(runBoundedKdf(key, AesKdf(Uint8List(32), -1)), tooHeavy());
    await expectLater(runBoundedKdf(key, AesKdf(Uint8List(32), 10 * 1000 * 1000 + 1)), tooHeavy());
    // A derivation within the limits runs (a small one here, to keep the test quick), and so does an AES-KDF
    final small = await runBoundedKdf(key, argon(memoryKiB: 64, iterations: 1));
    expect(small, hasLength(32));
    expect(await runBoundedKdf(key, AesKdf(Uint8List(32), 10)), hasLength(32));
  });

  test('says a file that is not KeePass is not supported', () async {
    await expectLater(core.call('transferOpen', [base64.encode(utf8.encode('just some text'))]), failure('importUnsupported'));
  });
}
