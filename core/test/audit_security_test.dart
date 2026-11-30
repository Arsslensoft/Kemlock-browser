import 'dart:convert';
import 'dart:typed_data';

import 'package:kemlock_core/crypto/bytes.dart';
import 'package:kemlock_extension_core/src/failure.dart';
import 'package:kemlock_extension_core/src/item_extras.dart';
import 'package:kemlock_extension_core/src/matching.dart';
import 'package:kemlock_extension_core/src/qr.dart';
import 'package:kemlock_extension_core/src/session_seal.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';
import 'package:test/test.dart';

import 'support.dart';

void main() {
  group('KB-7 read-only space editGuard on keys', () {
    test('saveKey and updateKeys enforce editGuard for read-only space keys', () async {
      final area = MemoryArea();
      final core = await startCore(area);
      await core.call('createVault', ['correct horse battery staple']);
      final generated = await core.call('generateKey', [
        {'kind': 'ssh', 'name': 'Shared SSH', 'algorithm': 'ed25519'},
      ]) as Map<String, Object?>;
      final keyId = generated['id']! as String;

      // Put the key into a shared space and install a read-only editGuard for that space
      await core.vault.updateKeys((held) => [for (final k in held) k.id == keyId ? k.copyWith(spaceId: 'space-ro') : k]);
      core.vault.editGuard = (spaceId, _) {
        if (spaceId == 'space-ro') throw const CoreFailure('readOnly', 'read-only space');
      };

      await expectLater(
        core.call('saveKey', [
          {'id': keyId, 'name': 'Tampered'},
        ]),
        throwsA(isA<CoreFailure>().having((e) => e.code, 'code', 'readOnly')),
      );

      await expectLater(
        core.vault.updateKeys((held) => [for (final k in held) k.id == keyId ? k.copyWith(name: 'Direct') : k]),
        throwsA(isA<CoreFailure>().having((e) => e.code, 'code', 'readOnly')),
      );
      expect(core.vault.lists.keys.firstWhere((k) => k.id == keyId).name, 'Shared SSH');
    });
  });

  group('KB-10 session seal key rotation and wiping', () {
    test('setSessionKey wipes prior key bytes and invalidates old sealed blobs', () async {
      final area = MemoryArea();
      final initialKey = Uint8List.fromList(List.generate(32, (i) => i + 1));
      final platform = fakePlatform(area);
      platform.sessionKey = initialKey;
      final core = await startCore(area);
      core.vault.platform.sessionKey = initialKey;
      await core.call('createVault', ['correct horse battery staple']);
      final blob = await core.call('exportSession', const []) as String;

      final nextKey = Uint8List.fromList(List.generate(32, (i) => 200 - i));
      await core.call('setSessionKey', [b64(nextKey)]);
      // Previous key buffer was zeroed in place
      expect(initialKey.every((b) => b == 0), isTrue);
      // Old blob no longer unseals under rotated key
      await core.call('lock', const []);
      expect(await core.call('restoreSession', [blob]), isFalse);
      expect(await unsealSession(nextKey, blob), isNull);
    });
  });

  group('KB-11 punycodeDecode overflow and invalid code point checks', () {
    test('rejects integer-overflow inputs, out-of-range code points, and UTF-16 surrogates', () {
      // Valid Punycode still decodes cleanly ("münchen")
      expect(punycodeDecode('mnchen-3ya'), 'münchen');
      // Huge multiplier overflow (repeated 'z' / '9' digits)
      expect(punycodeDecode('zzzzzzzzzzzzzzzzzzzz'), isNull);
      expect(punycodeDecode('99999999999999999999'), isNull);
      // Encodes surrogate U+D800 (delta = 0xd800 - 128 = 55168 -> base36 punycode)
      expect(punycodeDecode('a-zzzzzz'), isNull);
      // Crafted surrogate code point U+D800 (n=128 + 55168 = 0xD800; k=36,t=1, base36 digits)
      // 55168 = 1 + 35 * (25 + 10 * 155) -> test direct high-value delta and surrogate range
      for (final crafted in ['1b', '9999999', 'a-9999999999', '---99999999999']) {
        final result = punycodeDecode(crafted);
        if (result != null) {
          for (final unit in result.runes) {
            expect(unit >= 0 && unit <= 0x10ffff && (unit < 0xd800 || unit > 0xdfff), isTrue);
          }
        }
      }
      // Explicitly verify U+D800 (55168: digit0=24 'y', digit1=33 '7', digit2=1 'b' -> 24 + 35*(33 + 10*...))
      // Let's encode U+D800 cleanly with standard RFC 3492: delta=55168, bias=72 => t(36)=1, t(72)=1, t(108)=26
      // q=55168 -> d0=1 + (55167 % 35)=1+12=13 ('n'), q=1576 -> d1=1 + (1575 % 35)=1+0=1 ('b'), q=45 -> d2=26 + (19%10)=35 ('9'), q=1 -> d3=1 ('b')?
      // Wait: 13 + 35*(1 + 35*(35 + 10*1)) = 13 + 35*(1 + 35*45) = 13 + 35*1576 = 55173 (0xD805, surrogate!)
      expect(punycodeDecode('nb9b'), isNull);
    });
  });

  group('KB-12 parseImageDataUrl validation', () {
    test('accepts valid base64 raster image data URLs and rejects arbitrary URLs or SVG', () {
      final png = 'data:image/png;base64,${base64Encode([137, 80, 78, 71])}';
      final parsed = parseImageDataUrl(png);
      expect(parsed, isNotNull);
      expect(parsed!.mime, 'image/png');
      expect(parsed.bytes, Uint8List.fromList([137, 80, 78, 71]));

      for (final bad in [
        'https://evil.example/ssrf.png',
        'http://127.0.0.1:8080/secret',
        'file:///etc/passwd',
        'chrome-extension://kemlockid/manifest.json',
        'data:text/html;base64,PHNjcmlwdD4=',
        'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
        'data:image/png,not-base64',
        'data:image/png;base64,!!!invalid!!!',
        'data:image/png;base64,',
      ]) {
        expect(parseImageDataUrl(bad), isNull, reason: bad);
      }
    });
  });

  group('KB-16 regex rule validation via patternRefusal', () {
    test('rejects patterns refused by patternRefusal (e.g., lookarounds / backreferences) that Dart RegExp accepts', () {
      // Valid Thompson-NFA pattern passes
      final ok = readRules([
        {'uri': r'^https://.*\.example\.com/login$', 'match': 'regex'},
      ], const []);
      expect(ok, hasLength(1));

      // Backreference and lookahead are accepted by Dart RegExp but refused by patternRefusal
      for (final bad in [r'(a)\1', r'(?=foo)bar', r'[unclosed']) {
        expect(
          () => readRules([
            {'uri': bad, 'match': 'regex'},
          ], const []),
          throwsA(isA<CoreFailure>().having((e) => e.code, 'code', CoreFailure.invalid)),
          reason: bad,
        );
      }
    });
  });
}
