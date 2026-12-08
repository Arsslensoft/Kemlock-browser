// The owner's list of Sends kept for a server out of reach (core/lib/src/sends_cache.dart): what is kept, what is read back and for whom,
// and which failures count as a server out of reach.
import 'dart:convert';
import 'dart:typed_data';

import 'package:http/http.dart' as http;
import 'package:kemlock_core/features/sync/kemlock/km_api.dart' show KmError, KmProblem;
import 'package:kemlock_extension_core/src/qr.dart';
import 'package:kemlock_extension_core/src/sends_cache.dart';
import 'package:test/test.dart';

const account = '11111111-2222-3333-4444-555555555555';
const day = 24 * 3600 * 1000;
const now = 1800000000000;

Map<String, Object?> view(
  String id, {
  String kind = 'text',
  String? name = 'Wi-Fi',
  String status = 'active',
  int? maxAccess,
  int? expiresAt,
  int deletionAt = now + 7 * day,
}) => {
  'id': id,
  'kind': kind,
  'readable': name != null,
  'name': ?name,
  'status': status,
  'accessCount': 1,
  'maxAccess': ?maxAccess,
  'deletionAt': deletionAt,
  'expiresAt': ?expiresAt,
  'disabled': false,
  'hasPassword': true,
  'hideEmail': false,
};

/// A cache over a value held in memory, as the vault's encrypted storage holds it: through JSON, so only what survives it is kept.
class Held {
  Object? value;

  SendsCache get cache => SendsCache(
    load: () async => value == null ? null : jsonDecode(jsonEncode(value)),
    save: (next) async => value = jsonDecode(jsonEncode(next)),
  );
}

void main() {
  group('the kept list', () {
    test('is read back as it was kept, with when it was read', () async {
      final held = Held();
      final sends = [view('a'), view('b', kind: 'file', name: 'Report', maxAccess: 3, expiresAt: now + day)];
      await held.cache.store(account, now - 5000, sends);
      final kept = await held.cache.read(account, now);
      expect(kept!.at, now - 5000);
      expect(kept.sends, sends);
    });

    test('is written again only when it changed, or when the kept one is old', () async {
      var saved = 0;
      Object? value;
      final cache = SendsCache(
        load: () async => value == null ? null : jsonDecode(jsonEncode(value)),
        save: (next) async {
          saved++;
          value = jsonDecode(jsonEncode(next));
        },
      );
      await cache.store(account, now, [view('a')]);
      await cache.store(account, now + 1000, [view('a')]);
      expect(saved, 1);
      await cache.store(account, now + 2000, [view('a'), view('b')]);
      expect(saved, 2);
      await cache.store(account, now + 2000 + 11 * 60 * 1000, [view('a'), view('b')]);
      expect(saved, 3);
      await cache.store('another-account', now + 2000 + 11 * 60 * 1000, [view('a'), view('b')]);
      expect(saved, 4);
    });

    test('is nothing when nothing was kept, or what was kept is not a list', () async {
      final held = Held();
      expect(await held.cache.read(account, now), isNull);
      held.value = 'text';
      expect(await held.cache.read(account, now), isNull);
      held.value = {'account': account, 'at': 'yesterday', 'sends': <Object?>[]};
      expect(await held.cache.read(account, now), isNull);
      held.value = {'account': account, 'at': 1, 'sends': 'none'};
      expect(await held.cache.read(account, now), isNull);
    });

    test('is read only for the account it was kept for', () async {
      final held = Held();
      await held.cache.store(account, now, [view('a')]);
      expect(await held.cache.read('another-account', now), isNull);
      expect(await held.cache.read(account, now), isNotNull);
    });

    test(
      'keeps no more than the list shows: an extra field, such as a link or a key, is dropped on the way in and on the way out',
      () async {
        final held = Held();
        final risky = {...view('a'), 'link': 'https://kem.example/#/send/x/secretkey', 'key': 'secretkey', 'password': 'hunter2'};
        await held.cache.store(account, now, [risky]);
        expect(jsonEncode(held.value), isNot(contains('secretkey')));
        expect(jsonEncode(held.value), isNot(contains('hunter2')));
        // A stored value some other version wrote with more in it reads without it
        final stored = held.value! as Map<String, Object?>;
        ((stored['sends']! as List<Object?>).first! as Map<String, Object?>)['link'] = 'https://kem.example/#/send/x/secretkey';
        final kept = await held.cache.read(account, now);
        expect(kept!.sends.single.keys, isNot(contains('link')));
      },
    );

    test('leaves out a Send the server has deleted by now, and calls one that expired since expired', () async {
      final held = Held();
      await held.cache.store(account, now - 10 * day, [
        view('gone', deletionAt: now - day),
        view('lapsed', expiresAt: now - day),
        view('live', expiresAt: now + day),
        view('off', status: 'off'),
      ]);
      final kept = await held.cache.read(account, now);
      expect({for (final send in kept!.sends) send['id']: send['status']}, {'lapsed': 'expired', 'live': 'active', 'off': 'off'});
    });

    test('drops an entry that is not a Send’s view, and keeps the others', () async {
      final held = Held();
      held.value = {
        'account': account,
        'at': now,
        'sends': [
          view('a'),
          'text',
          {'id': 'b', 'kind': 'folder', 'status': 'active'},
          {...view('c'), 'status': 'burning'},
          {...view('d'), 'accessCount': '1'},
          {...view('e'), 'deletionAt': null},
        ],
      };
      final kept = await held.cache.read(account, now);
      expect([for (final send in kept!.sends) send['id']], ['a']);
    });

    test('forgets a deleted Send, and no other', () async {
      final held = Held();
      await held.cache.store(account, now, [view('a'), view('b'), view('c')]);
      await held.cache.forget(account, 'b');
      final kept = await held.cache.read(account, now);
      expect([for (final send in kept!.sends) send['id']], ['a', 'c']);
    });

    test('forgets nothing for another account, or when nothing was kept', () async {
      final held = Held();
      await held.cache.forget(account, 'a');
      expect(held.value, isNull);
      await held.cache.store(account, now, [view('a')]);
      await held.cache.forget('another-account', 'a');
      expect((await held.cache.read(account, now))!.sends, hasLength(1));
    });
  });

  group('a server out of reach', () {
    test('is no network, or a server that doesn’t answer', () {
      expect(unreachable(http.ClientException('connection refused')), isTrue);
      expect(unreachable(const KmError(KmProblem.network)), isTrue);
    });

    test('is not a refusal, a session that ended, or an answer that makes no sense', () {
      expect(unreachable(const KmError(KmProblem.sessionEnded)), isFalse);
      expect(unreachable(const KmError(KmProblem.auth)), isFalse);
      expect(unreachable(const KmError(KmProblem.insecure)), isFalse);
      expect(unreachable(const FormatException('bad')), isFalse);
      expect(unreachable(StateError('no')), isFalse);
    });
  });

  group('a Send’s QR code', () {
    test('is the link as modules, and a reader that scans them draws the link back', () {
      const link = 'https://kem.example.com/#/send/Abcdefghijklmnopqrstuv/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
      final code = qrModules(link);
      expect(code.modules, hasLength(code.size * code.size));
      expect(code.modules, matches(RegExp(r'^[01]+$')));
      // Drawn as the popup draws it: black on white, with a quiet zone of four modules, six pixels to a module
      const quiet = 4;
      const module = 6;
      final side = (code.size + 2 * quiet) * module;
      final argb = Int32List(side * side)..fillRange(0, side * side, 0xFFFFFFFF);
      for (var y = 0; y < code.size * module; y++) {
        for (var x = 0; x < code.size * module; x++) {
          if (code.modules[(y ~/ module) * code.size + x ~/ module] == '1') {
            argb[(y + quiet * module) * side + x + quiet * module] = 0xFF000000;
          }
        }
      }
      expect(readQrCode((width: side, height: side, argb: argb)), link);
    });
  });
}
