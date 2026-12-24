// What a call of the core can fail with, as the TypeScript side reads it: a short code it switches on, and the words
// of the failure for the log. The wire carries it as `{ok: false, error: {code, message}}` (js/bridge.dart).

/// A call the core refused, or could not do.
class CoreFailure implements Exception {
  const CoreFailure(this.code, [this.message = '']);

  /// There is no vault yet, or the call needs one.
  static const noVault = 'noVault';

  /// The vault already exists.
  static const exists = 'exists';

  /// The call needs the vault open.
  static const locked = 'locked';

  /// A value the call was given isn't one it takes.
  static const invalid = 'invalid';

  /// What the call names isn't in the vault.
  static const notFound = 'notFound';

  /// A code link that isn't an otpauth:// one (or whose secret isn't one).
  static const notAnOtpauth = 'notAnOtpauth';

  /// What was to be added is saved already.
  static const duplicate = 'duplicate';

  /// The core was not given something it needs (the word list, a QR reader).
  static const unavailable = 'unavailable';

  /// The vault needs more to open than a password, which the extension's own vault never does.
  static const keyNeeded = 'keyNeeded';

  /// What the call works on changed since the page looked (a sync, another page): look again, then ask again.
  static const stale = 'stale';

  /// A staged or opened file the core doesn't hold (the worker stopped meanwhile, or it was closed): choose or open it again.
  static const lost = 'lost';

  /// A file over the 50 MiB a file may be.
  static const tooLarge = 'tooLarge';

  /// More files than a note may hold (100).
  static const tooMany = 'tooMany';

  /// The browser refused to store the change (a full disk): it is held, and tried again, only while the core runs.
  static const notStored = 'notStored';

  /// Anything else; [message] says what.
  static const failed = 'failed';

  final String code;
  final String message;

  @override
  String toString() => 'CoreFailure($code${message.isEmpty ? '' : ': $message'})';
}
