// Which browser the extension runs in, as Klavidor Server is told: a device named "Klavidor · Chrome" (add-kemlock-server-sync,
// design 2) and a device type number for it (2 Chrome, 3 Firefox, 4 Opera, 5 Edge, 20 Safari).

/// The browsers the extension is built for.
enum Browser {
  chrome('Chrome', 2),
  firefox('Firefox', 3),
  opera('Opera', 4),
  edge('Edge', 5),
  safari('Safari', 20);

  const Browser(this.label, this.deviceType);

  /// "Chrome", for the device's name.
  final String label;

  /// The device type number the server records for the browser's extension.
  final int deviceType;

  /// The device type number to send Klavidor Server, or null to leave it out. Klavidor Server before the release that accepts 4 and 20
  /// refuses them (a 400 at sign-in); the device's name already says the browser, so Opera and Safari send none.
  int? get sentDeviceType => switch (this) {
    chrome || firefox || edge => deviceType,
    opera || safari => null,
  };

  /// How the account's device list names this browser's extension: "Klavidor · Chrome".
  String get deviceName => 'Klavidor · $label';

  /// What a device of this browser is to Klavidor Server.
  static const kemlockKind = 'kemlock-browser';

  /// The browser a `User-Agent` names. Edge says `Edg/`, and says Chrome too; Opera (and Opera GX and Opera for Android) says `OPR/`, and
  /// says Chrome too; Firefox says `Firefox/`; Safari says `Safari/` and `Version/` and never Chrome (every Chromium browser says
  /// `Safari/` too, with `Chrome/`); anything else is Chrome, whose engine every other Chromium browser (Brave and Vivaldi, which
  /// name themselves as Chrome) shares.
  static Browser fromUserAgent(String userAgent) {
    if (userAgent.contains('Edg/') || userAgent.contains('EdgA/') || userAgent.contains('EdgiOS/')) return edge;
    if (userAgent.contains('OPR/')) return opera;
    if (userAgent.contains('Firefox/')) return firefox;
    if (userAgent.contains('Safari/') && userAgent.contains('Version/') && !_chromium.any(userAgent.contains)) return safari;
    return chrome;
  }

  /// What only a Chromium browser's user agent holds (Chrome, Edge, Opera, Brave and Vivaldi say `Chrome/`; iOS's Chrome says `CriOS/`).
  static const _chromium = ['Chrome/', 'Chromium/', 'CriOS/', 'FxiOS/'];

  /// The browser named by [name] (`chrome`, `edge`, `firefox`, `opera` or `safari`), or null.
  static Browser? named(String? name) {
    for (final browser in values) {
      if (browser.name == name) return browser;
    }
    return null;
  }
}
