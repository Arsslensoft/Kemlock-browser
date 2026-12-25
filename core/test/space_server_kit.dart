// What a whole space run from the extension needs: a fake space server, a space on it and the service over it. The server, the
// manifest crypto and the rig are kemlock_core's (test/features/spaces/server_spaces_staging_test.dart), which a package can't
// import from another's tests.
import 'dart:convert';
import 'dart:typed_data';

import 'package:crypto/crypto.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:kemlock_core/crypto/account/encoding.dart';
import 'package:kemlock_core/crypto/account/kem1.dart';
import 'package:kemlock_core/crypto/account/kx1.dart';
import 'package:kemlock_core/crypto/account/manifest.dart';
import 'package:kemlock_core/crypto/account/manifest_compare.dart';
import 'package:kemlock_core/crypto/account/sig1.dart';
import 'package:kemlock_core/crypto/bytes.dart' show constantTimeEquals;
import 'package:kemlock_core/features/spaces/server_spaces.dart';
import 'package:kemlock_core/features/spaces/space_chain.dart';
import 'package:kemlock_core/features/spaces/space_head_store.dart';
import 'package:kemlock_core/features/spaces/space_keys.dart';
import 'package:kemlock_core/features/spaces/space_manifest.dart';
import 'package:kemlock_core/features/spaces/space_restore.dart';
import 'package:kemlock_core/features/spaces/space_seals.dart';
import 'package:kemlock_core/features/spaces/space_state.dart';
import 'package:kemlock_core/features/spaces/space_verify.dart';
import 'package:kemlock_core/features/sync/kemlock/km_account.dart';
import 'package:kemlock_core/features/sync/kemlock/km_api.dart';
import 'package:kemlock_core/features/sync/kemlock/km_cache.dart';
import 'package:kemlock_core/features/sync/kemlock/km_files.dart';
import 'package:kemlock_core/features/sync/kemlock/km_kinds.dart';
import 'package:kemlock_core/features/sync/kemlock/km_models.dart';
import 'package:kemlock_core/features/sync/kemlock/km_move.dart' show kmCopyKey;
import 'package:kemlock_core/features/sync/kemlock/km_session.dart';
import 'package:kemlock_core/features/sync/sync.dart';
import 'package:kemlock_core/features/sync/sync_merge.dart';
import 'package:kemlock_core/models/login.dart';
import 'package:kemlock_extension_core/src/core_service.dart';
import 'package:kemlock_extension_core/src/platform.dart' show CoreData;
import 'package:kemlock_extension_core/src/spaces_service.dart';
import 'package:kemlock_extension_core/src/storage_area.dart';

import 'space_chain_kit.dart';
import 'support.dart';

Uint8List seq(int n, int start) => Uint8List.fromList(List.generate(n, (i) => (start + i) & 0xff));

class FakeSpaceManifestCrypto implements SpaceManifestCrypto {
  FakeSpaceManifestCrypto(this.publicKeyByPrivate);

  final Map<String, Uint8List> publicKeyByPrivate;

  @override
  Future<Uint8List> sign(Manifest manifest, Uint8List sig1PrivateKey) async {
    final publicKey = publicKeyByPrivate[b64urlEncode(sig1PrivateKey)] ?? sig1PrivateKey;
    return fakeSignature(publicKey, 'manifest', manifest.bytes);
  }

  @override
  Future<Manifest> verify(Uint8List bytes, Uint8List signature, Uint8List signerPublicKey) async {
    if (!constantTimeEquals(signature, fakeSignature(signerPublicKey, 'manifest', bytes))) {
      throw const CorruptedException('bad manifest signature');
    }
    return Manifest.parse(bytes);
  }
}

class StoredSpaceItem {
  StoredSpaceItem({
    required this.id,
    required this.owner,
    required this.kind,
    required this.collectionId,
    required this.revision,
    required this.keyVersion,
    required this.seq,
    this.ciphertext,
    this.itemKey,
    this.held = false,
  });

  final String id;
  final String owner;
  final String kind;
  final String collectionId;
  int revision;
  int keyVersion;
  int seq;
  Uint8List? ciphertext;
  Uint8List? itemKey;
  bool held;

  /// The write signature's three members, as the writer sent them.
  Map<String, Object?> signature = const {};

  bool get deleted => ciphertext == null;

  String get ciphertextHashB64 => deleted ? '' : b64urlEncode(sha256.convert(ciphertext!).bytes);

  Map<String, Object?> toJson() => {
    'id': id,
    'owner': owner,
    'kind': kind,
    'format': 'kem1',
    'revision': revision,
    'keyVersion': keyVersion,
    'deleted': deleted,
    if (ciphertext != null) 'ciphertext': b64urlEncode(ciphertext!),
    if (itemKey != null) 'itemKey': b64urlEncode(itemKey!),
    'collectionId': collectionId,
    'held': held,
    ...signature,
  };
}

class FakeSpaceServer {
  FakeSpaceServer({required this.space, required this.chain, required this.seals, required this.caller});

  static final url = Uri.parse('https://kem.example.com');

  final String space;
  final ChainBuilder chain;
  final SealRegistry seals;
  final Person caller;

  final items = <String, StoredSpaceItem>{};
  final batchWrites = <Map<String, Object?>>[];

  /// Whether another owner holds an id: a batch that writes it is refused whole, naming it while [namesTaken].
  bool Function(String id)? heldElsewhere;
  var namesTaken = true;
  Manifest? manifest;
  Uint8List? manifestSignature;
  String? manifestSigner;
  int _seqCounter = 0;

  Owner get owner => Owner.space(space);

  /// Set while the server has no copy of any collection key for the caller.
  bool withholdCollectionKeys = false;

  /// How many times the whole delta was asked for.
  int fullReads = 0;

  /// The files uploaded, by the server's id for them.
  final files = <String, Uint8List>{};

  /// The status the server refuses a new file with, or null while it takes them.
  int? fileRefusal;

  /// Set while the server fails every manifest sent to it.
  bool failManifests = false;

  /// Set while the server says after every page of changes that more follow.
  bool endlessSync = false;

  /// How many times the report data was asked for, which this server fails unless [reportMeta] is set.
  int reportReads = 0;

  /// The report data's answer, or null while the server fails to give it.
  Map<String, Object?>? reportMeta;

  /// The `from` of each read of the chain.
  final chainReads = <String?>[];

  /// Whether the list of spaces names the last record of the chain, as servers do from 0.5.1 on.
  var namesHeads = true;

  /// Set while the chain can't be read.
  var failsChain = false;

  /// The most records this server puts in one page of the chain, or null for a server without pages.
  int? chainPage;

  /// Another member's write, done once between a read of the items and the read of the manifest.
  Future<void> Function()? beforeManifest;

  int nextSeq() => ++_seqCounter;

  /// The bodies of the records appended to the chain.
  final appended = <Map<String, Object?>>[];

  StoredSpaceItem putSealed({
    required String id,
    required String kind,
    required String collectionId,
    required int revision,
    required SpaceSealedItem sealed,
    bool held = false,
  }) => items[id] = StoredSpaceItem(
    id: id,
    owner: owner.toWire(),
    kind: kind,
    collectionId: collectionId,
    revision: revision,
    keyVersion: sealed.keyVersion,
    seq: nextSeq(),
    ciphertext: sealed.ciphertext,
    itemKey: sealed.itemKey,
    held: held,
  );

  void setManifest(Person signer, int counter, List<ServerItemState> entries) {
    final built = buildSpaceManifest(owner: owner, counter: counter, items: entries);
    manifest = built;
    manifestSignature = fakeSignature(signer.bundle.sig1PublicKey, 'manifest', built.bytes);
    manifestSigner = signer.id;
  }

  MockClient get client => MockClient(_handle);

  Future<http.Response> _handle(http.Request request) async {
    final path = request.url.path;
    final spacePrefix = '/kem/v1/spaces/$space';
    final file = RegExp(r'^/kem/v1/items/([^/]+)/files(?:/([^/]+))?$').firstMatch(path);
    if (file != null && request.method == 'POST') {
      final refusal = fileRefusal;
      if (refusal != null) {
        return http.Response('{}', refusal);
      }
      final size = (jsonDecode(request.body) as Map<String, Object?>)['size']! as int;
      final id = uuid(0x600 + files.length);
      return _json({'fileId': id, 'size': size, 'maxSize': 1 << 20, 'uploadUrl': '${url.origin}$path/$id'});
    }
    if (file != null && request.method == 'PUT') {
      files[file[2]!] = request.bodyBytes;
      return _json({'fileId': file[2]});
    }
    if (request.method == 'GET' && path == '$spacePrefix/chain') {
      chainReads.add(request.url.queryParameters['from']);
      if (failsChain) return http.Response('', 503);
      final from = int.parse(request.url.queryParameters['from'] ?? '0');
      final records = [
        for (final entry in chain.entries)
          if (entry.entry.seq >= from) entry.toJson(),
      ];
      final size = chainPage;
      return _json(size == null ? records : {'records': records.take(size).toList(), 'more': records.length > size});
    }
    if (request.method == 'POST' && path == '$spacePrefix/chain') {
      final body = jsonDecode(request.body) as Map<String, Object?>;
      appended.add(body);
      final signed = SignedChainEntry.fromJson((body['records']! as List<Object?>).single);
      chain.append(signed);
      return _json({'link': b64urlEncode(signed.entry.hashed), 'seq': signed.entry.seq});
    }
    if (request.method == 'GET' && path.startsWith('$spacePrefix/chain/') && path.endsWith('/seals')) {
      final parts = path.split('/');
      final seq = int.parse(parts[parts.length - 2]);
      final hashes = chain.sealLog[seq] ?? const <ChainSealHash>[];
      return _json([
        for (final item in hashes)
          {
            'bundleVersion': item.bundleVersion,
            'key': item.key.wire,
            'member': item.member,
            'sealHash': b64urlEncode(item.sealHash),
            'version': item.version,
          },
      ]);
    }
    if (request.method == 'GET' && path == spacePrefix) {
      final state = chain.state;
      return _json({
        'me': {'sealedSpaceKey': b64urlEncode(seals.box(const KeyRef.space(), state.spaceKeyVersion, caller.id))},
        'collectionKeys': [
          for (final collection in withholdCollectionKeys ? const <CollectionInfo>[] : state.collections.values)
            {
              'collection': collection.id,
              'keyVersion': collection.keyVersion,
              'sealed': b64urlEncode(seals.box(KeyRef.collection(collection.id), collection.keyVersion, caller.id)),
            },
        ],
      });
    }
    if (request.method == 'GET' && path == '$spacePrefix/report-meta') {
      reportReads++;
      final meta = reportMeta;
      return meta == null ? http.Response('{}', 500) : _json(meta);
    }
    if (request.method == 'GET' && path == '/kem/v1/sync') {
      final since = int.tryParse(request.url.queryParameters['since'] ?? '');
      if (since == null) {
        fullReads++;
      }
      return _json({
        'items': [
          for (final item in items.values)
            if (since == null || item.seq > since) item.toJson(),
        ],
        'cursor': '$_seqCounter',
        'more': endlessSync,
      });
    }
    if (request.method == 'POST' && path == '/kem/v1/items:batch') {
      final body = jsonDecode(request.body) as Map<String, Object?>;
      final writes = (body['writes']! as List<Object?>).cast<Map<String, Object?>>();
      for (final write in writes) {
        final id = (write['item']! as Map<String, Object?>)['id']! as String;
        if (heldElsewhere?.call(id) ?? false) {
          return http.Response(
            jsonEncode({'type': 'urn:kemlock:problem:already-exists', if (namesTaken) 'itemId': id}),
            409,
            headers: {'content-type': 'application/json'},
          );
        }
      }
      final stored = <StoredSpaceItem>[];
      for (final write in writes) {
        final expected = write['expectedRevision'] as int?;
        final raw = write['item']! as Map<String, Object?>;
        final id = raw['id']! as String;
        final existing = items[id];
        if (existing?.revision != expected) {
          return http.Response(
            jsonEncode({'type': 'urn:kemlock:problem:stale-revision', 'itemId': id, 'currentRevision': existing?.revision}),
            409,
            headers: {'content-type': 'application/json'},
          );
        }
        final deleted = raw['deleted'] == true;
        final next =
            StoredSpaceItem(
                id: id,
                owner: raw['owner']! as String,
                kind: raw['kind']! as String,
                collectionId: raw['collectionId']! as String,
                revision: raw['revision']! as int,
                keyVersion: raw['keyVersion']! as int,
                seq: nextSeq(),
                ciphertext: deleted ? null : b64urlDecode(raw['ciphertext']! as String),
                itemKey: deleted ? null : b64urlDecode(raw['itemKey']! as String),
                held: false,
              )
              ..signature = {
                for (final name in const ['writer', 'writerKeyVersion', 'writeSignature']) name: ?raw[name],
              };
        items[id] = next;
        stored.add(next);
        batchWrites.add(write);
      }
      return _json({
        'items': [for (final item in stored) item.toJson()],
      });
    }
    if (request.method == 'GET' && path == '/kem/v1/manifests/${owner.toWire()}') {
      final write = beforeManifest;
      beforeManifest = null;
      await write?.call();
      final current = manifest;
      if (current == null) {
        return http.Response('', 404);
      }
      return _json({'manifest': b64urlEncode(current.bytes), 'signature': b64urlEncode(manifestSignature!), 'signer': manifestSigner!});
    }
    if (request.method == 'PUT' && path == '/kem/v1/manifests/${owner.toWire()}') {
      if (failManifests) {
        return http.Response('', 500);
      }
      final body = jsonDecode(request.body) as Map<String, Object?>;
      manifest = Manifest.parse(b64urlDecode(body['manifest']! as String));
      manifestSignature = b64urlDecode(body['signature']! as String);
      manifestSigner = caller.id;
      return _json({});
    }
    return http.Response('unexpected ${request.method} $path', 404);
  }

  http.Response _json(Object body) => http.Response(jsonEncode(body), 200, headers: {'content-type': 'application/json'});
}

class SpaceRig {
  SpaceRig({
    required this.space,
    required this.collection,
    required this.alice,
    required this.bob,
    required this.aliceKx1Private,
    required this.aliceSig1Private,
    required this.seals,
    required this.spaceKey,
    required this.collectionKey,
    KmFileStore? fileStore,
    bool aliceInvited = false,
  }) : chain = ChainBuilder(space, seals: seals) {
    if (aliceInvited) {
      chain
        ..create(bob, collection: collection)
        ..invite(bob, alice, grants: {collection: CollectionPermission.view});
    } else {
      chain
        ..create(alice, collection: collection)
        ..invite(alice, bob, grants: {collection: CollectionPermission.view})
        ..confirm(alice, bob)
        ..seal(alice, [const KeyRef.space(), KeyRef.collection(collection)]);
    }
    server = FakeSpaceServer(space: space, chain: chain, seals: seals, caller: alice);
    final account = KmAccount(
      accountId: alice.id,
      keyVersion: alice.keyVersion,
      rootKey: Uint8List(64),
      kx1PrivateKey: Uint8List.fromList(aliceKx1Private),
      sig1PrivateKey: Uint8List.fromList(aliceSig1Private),
      kx1PublicKey: alice.bundle.kx1PublicKey,
      sig1PublicKey: alice.bundle.sig1PublicKey,
    );
    final connection = KmConnection(
      api: KmApi(server.client),
      server: FakeSpaceServer.url,
      session: KmSession(
        userId: alice.id,
        deviceId: uuid(0xd1),
        tokens: KmTokens(access: 'token', refresh: 'refresh', accessExpiresAt: 1 << 50, refreshExpiresAt: 1 << 50),
      ),
      save: (_) async {},
    );
    sync = KmSpaceSync(
      connection: connection,
      server: FakeSpaceServer.url,
      account: account,
      space: space,
      loadCache: () async => KmCache.fromJson(storedCache == null ? null : jsonDecode(jsonEncode(storedCache))),
      saveCache: (cache) async => storedCache = jsonDecode(jsonEncode(cache.toJson())),
      loadAnchor: (_) async => anchor,
      loadCompared: (_) async => compared,
      saveAnchor: (_, next, {bool afterFence = false, bool compared = false}) async {
        anchor = next;
        if (compared) {
          this.compared = true;
        }
      },
      loadRestores: (_) async => restores,
      saveRestore: (_, restore) async {
        restores = ChainRestore.merge(restores, [restore]);
        if (anchor case final held? when restore.drops(held)) {
          anchor = null;
          compared = false;
        }
      },
      chainCrypto: const FakeChainCrypto(),
      manifestCrypto: FakeSpaceManifestCrypto({b64urlEncode(aliceSig1Private): alice.bundle.sig1PublicKey}),
      signRecord: (entry, _) async => SignedChainEntry(entry, fakeSignature(alice.bundle.sig1PublicKey, 'space-chain', entry.bytes)),
      clock: () => DateTime.fromMillisecondsSinceEpoch(nowMs),
      files: fileStore == null ? null : KmFiles(store: fileStore, connection: connection, server: FakeSpaceServer.url),
    );
  }

  final String space;
  final String collection;
  final Person alice;
  final Person bob;
  final Uint8List aliceKx1Private;
  final Uint8List aliceSig1Private;
  final SealRegistry seals;
  final Uint8List spaceKey;
  final Uint8List collectionKey;
  final ChainBuilder chain;
  late final FakeSpaceServer server;
  late final KmSpaceSync sync;

  Object? storedCache;
  ChainAnchor? anchor;
  bool compared = false;
  List<ChainRestore> restores = [];
  int nowMs = DateTime.utc(2026, 12, 1, 12).millisecondsSinceEpoch;
  Lists local = const Lists();
  ScopeState state = const ScopeState(known: []);

  Owner get owner => Owner.space(space);

  KmCache get cache => KmCache.fromJson(storedCache);

  Future<void> trustSpace() => sync.rememberCreated(chain.entries.first);

  Future<SpaceSyncResult> runSync({int? at}) async {
    if (at != null) {
      nowMs = at;
    } else {
      nowMs += 60000;
    }
    final result = await sync.sync(local, state, now: nowMs);
    local = result.doc;
    state = ScopeState(known: result.known, lastSyncAt: nowMs, extra: result.state);
    return result;
  }

  SpaceItemCrypto _itemCrypto({int keyVersion = 1, Uint8List? key, String? into}) => SpaceItemCrypto(
    space: space,
    keyring: SpaceKeyring.fromKeys(
      space: space,
      member: alice.id,
      spaceKeyVersion: keyVersion,
      spaceKey: Uint8List.fromList(spaceKey),
      collectionKeys: {
        into ?? collection: {keyVersion: Uint8List.fromList(key ?? collectionKey)},
      },
    ),
  );

  Future<SpaceSealedItem> sealLogin(Login login, {required int revision, int keyVersion = 1, Uint8List? key, String? into}) =>
      sealJson(KmKind.login, login.toJson(), revision: revision, keyVersion: keyVersion, key: key, into: into);

  /// [json] sealed as the item of [kind] whose entry id is its `id`, as another client wrote it.
  Future<SpaceSealedItem> sealJson(
    String kind,
    Map<String, Object?> json, {
    required int revision,
    int keyVersion = 1,
    Uint8List? key,
    String? into,
  }) async {
    final crypto = _itemCrypto(keyVersion: keyVersion, key: key, into: into);
    try {
      return await crypto.sealItem(
        itemId: kmItemId(json['id']! as String, owner),
        revision: revision,
        kind: kind,
        collection: into ?? collection,
        plaintext: Uint8List.fromList(utf8.encode(jsonEncode(json))),
      );
    } finally {
      crypto.keyring.dispose();
    }
  }

  Future<Map<String, Object?>> openServerItem(StoredSpaceItem stored, {Uint8List? key}) async {
    final crypto = _itemCrypto(keyVersion: stored.keyVersion, key: key, into: stored.collectionId);
    try {
      final item = Kem1Item(
        id: stored.id,
        owner: owner,
        kind: stored.kind,
        revision: stored.revision,
        keyVersion: stored.keyVersion,
        ciphertext: stored.ciphertext,
        itemKey: stored.itemKey,
      );
      return jsonDecode(utf8.decode(await crypto.openItem(item, stored.collectionId))) as Map<String, Object?>;
    } finally {
      crypto.keyring.dispose();
    }
  }
}

/// A login as a space test makes one.
Login spaceLogin(String id, {required String name, required String password, int updatedAt = 1000}) =>
    Login(id: id, name: name, username: 'alice', password: password, addedAt: 1000, updatedAt: updatedAt);

/// What the spaces ask of the sync, over the rig's server: the device's own anchors, and the account's one space in the list.
class FakeSpaceHost implements SpacesHost {
  FakeSpaceHost(this.anchors, this.connection, this.account);

  @override
  final SpaceAnchorStorage anchors;
  final KmConnection connection;
  final KmAccount account;

  @override
  final Map<String, ScopeState> scopeStates = {};

  @override
  KemlockTarget? get kemlockTarget => syncSettings.kemlock;

  @override
  Future<void> saveSyncSettings(SyncSettings next) async => syncSettings = next;

  @override
  SyncSettings syncSettings = SyncSettings().copyWith(
    kemlock: const KemlockTarget(
      accountId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      email: 'sam@example.co',
      servers: [KemlockServer(url: 'https://kem.example.com', role: KemlockServer.home)],
      deviceId: 'device',
    ),
  );

  @override
  Future<void> saveScopeStates() async {}

  @override
  Future<T> withAccount<T>(Future<T> Function(KmConnection connection, KmAccount account) action) => action(connection, account);

  /// This browser holds no open account to make a copy's id with.
  bool keyless = false;

  @override
  Future<Uint8List?> copyKey() async => keyless ? null : kmCopyKey(account.rootKey);

  @override
  String? homeAway() => null;

  @override
  Uri homeUrl() => FakeSpaceServer.url;

  @override
  KmFileStore? get fileStore => null;

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// The people of a space, its keys and their seals, made once: sealing is slow in pure Dart.
class SpaceWorld {
  SpaceWorld._(this.alice, this.bob, this._aliceKx1Private, this._aliceSig1Private, this._seals);

  static final space = uuid(0x5a);
  static final everyone = uuid(0xe0);
  static final _spaceKey = seq(32, 11);
  static final _spaceKeyV2 = seq(32, 12);
  static final _everyoneKey = seq(32, 42);
  static final _everyoneKeyV2 = seq(32, 43);

  final Person alice;
  final Person bob;
  final Uint8List _aliceKx1Private;
  final Uint8List _aliceSig1Private;
  final SealRegistry _seals;

  static Future<SpaceWorld> make() async {
    final aliceKx1Private = seq(96, 17);
    final aliceSig1Private = seq(64, 53);
    final alice = Person(1, kx1PublicKey: await Kx1.publicKeyOf(aliceKx1Private), sig1PublicKey: await Sig1.publicKeyOf(aliceSig1Private));
    final bob = Person(2, kx1PublicKey: await Kx1.publicKeyOf(seq(96, 29)), sig1PublicKey: await Sig1.publicKeyOf(seq(64, 71)));
    final seals = SealRegistry(
      space,
      keyOf: (ref, version) =>
          Uint8List.fromList(ref.isSpace ? (version == 1 ? _spaceKey : _spaceKeyV2) : (version == 1 ? _everyoneKey : _everyoneKeyV2)),
    );
    await seals.prepare(keys: [const KeyRef.space(), KeyRef.collection(everyone)], versions: [1, 2], people: [alice, bob]);
    return SpaceWorld._(alice, bob, aliceKx1Private, aliceSig1Private, seals);
  }

  /// A new space on a new server, which this account made and compared; or [invited], one Bob made and invited it to, of which
  /// nothing was compared here.
  Future<SpaceRig> newRig({bool invited = false}) async {
    final rig = SpaceRig(
      aliceInvited: invited,
      space: space,
      collection: everyone,
      alice: alice,
      bob: bob,
      aliceKx1Private: _aliceKx1Private,
      aliceSig1Private: _aliceSig1Private,
      seals: _seals,
      spaceKey: _spaceKey,
      collectionKey: _everyoneKey,
    );
    if (!invited) await rig.trustSpace();
    return rig;
  }

  /// An open vault, and the space service over [rig]'s server, which lists its one space to this account: with [invitedBy], as one
  /// it is invited to by that account, whose email the server gives as [inviterEmail]. [memberNames] is what the server calls the
  /// members, by account id.
  Future<({CoreService core, SpacesService spaces, FakeSpaceHost host})> over(
    SpaceRig rig, {
    String? invitedBy,
    String? inviterEmail,
    Map<String, String> memberNames = const {},
  }) async {
    final client = MockClient((request) async {
      if (request.method == 'GET' && request.url.path == '/kem/v1/spaces/$space/members' && memberNames.isNotEmpty) {
        final members = [
          for (final MapEntry(:key, :value) in memberNames.entries) {'user': key, 'name': value},
        ];
        return http.Response(jsonEncode({'members': members}), 200, headers: {'content-type': 'application/json'});
      }
      if (request.method == 'GET' && request.url.path == '/kem/v1/spaces') {
        final listed = [
          {
            'space': {'id': space},
            'member': invitedBy == null ? {'state': 'confirmed', 'acceptedAt': 1} : {'state': 'invited', 'invitedBy': invitedBy},
            'inviterEmail': ?inviterEmail,
            if (rig.server.namesHeads) 'chainHead': {'seq': rig.chain.entries.length, 'link': 'x'},
          },
        ];
        return http.Response(jsonEncode(listed), 200, headers: {'content-type': 'application/json'});
      }
      final forwarded = http.Request(request.method, request.url)
        ..headers.addAll(request.headers)
        ..bodyBytes = request.bodyBytes;
      return http.Response.fromStream(await rig.server.client.send(forwarded));
    });
    final account = KmAccount(
      accountId: alice.id,
      keyVersion: alice.keyVersion,
      rootKey: Uint8List(64),
      kx1PrivateKey: Uint8List.fromList(_aliceKx1Private),
      sig1PrivateKey: Uint8List.fromList(_aliceSig1Private),
      kx1PublicKey: alice.bundle.kx1PublicKey,
      sig1PublicKey: alice.bundle.sig1PublicKey,
    );
    final connection = KmConnection(
      api: KmApi(client),
      server: FakeSpaceServer.url,
      session: KmSession(
        userId: alice.id,
        deviceId: uuid(0xd1),
        tokens: KmTokens(access: 'token', refresh: 'refresh', accessExpiresAt: 1 << 50, refreshExpiresAt: 1 << 50),
      ),
      save: (_) async {},
    );
    final core = await CoreService.start(
      fakePlatform(MemoryArea(), clock: () => DateTime.fromMillisecondsSinceEpoch(rig.nowMs)),
      CoreData(publicSuffixList: smallSuffixList),
    );
    await core.call('createVault', ['correct horse battery staple']);
    // The fingerprint this device compared, as the person did it
    if (rig.anchor case final anchor?) await core.sync.anchors.remember(space, anchor, core.vault.session!, compared: true);
    final host = FakeSpaceHost(core.sync.anchors, connection, account);
    final spaces = SpacesService(
      core.vault,
      host,
      testCrypto: (
        chain: const FakeChainCrypto(),
        manifest: FakeSpaceManifestCrypto({b64urlEncode(_aliceSig1Private): alice.bundle.sig1PublicKey}),
        signRecord: (entry, _) async => SignedChainEntry(entry, fakeSignature(alice.bundle.sig1PublicKey, 'space-chain', entry.bytes)),
      ),
    );
    return (core: core, spaces: spaces, host: host);
  }
}
