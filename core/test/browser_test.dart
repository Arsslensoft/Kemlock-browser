import 'package:kemlock_extension_core/src/browser.dart';
import 'package:test/test.dart';

void main() {
  test('Chrome, Edge, Opera, Firefox and Safari are told from the user agent', () {
    const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
    expect(Browser.fromUserAgent(chrome), Browser.chrome);
    expect(Browser.fromUserAgent('$chrome Edg/157.0.0.0'), Browser.edge);
    expect(Browser.fromUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:160.0) Gecko/20100101 Firefox/160.0'), Browser.firefox);
    expect(Browser.fromUserAgent(''), Browser.chrome);
  });

  test('Opera says OPR beside Chrome, and Brave and Vivaldi still come out as Chrome', () {
    const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    expect(Browser.fromUserAgent('$chrome OPR/116.0.0.0'), Browser.opera);
    // Opera GX
    expect(Browser.fromUserAgent('$chrome OPR/116.0.0.0 (Edition GX)'), Browser.opera);
    // Opera for Android
    const android =
        'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 OPR/86.5.4.0';
    expect(Browser.fromUserAgent(android), Browser.opera);
    // Opera on a Mac
    const operaOnMac =
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) '
        'Chrome/131.0.0.0 Safari/537.36 OPR/116.0.0.0';
    expect(Browser.fromUserAgent(operaOnMac), Browser.opera);
    // the others that share Opera's engine, unchanged; Vivaldi and Brave send Chrome's
    expect(Browser.fromUserAgent(chrome), Browser.chrome);
    expect(Browser.fromUserAgent('$chrome Edg/131.0.0.0'), Browser.edge);
    // Edge first: a user agent that said both is Edge
    expect(Browser.fromUserAgent('$chrome Edg/131.0.0.0 OPR/116.0.0.0'), Browser.edge);
  });

  test('Safari says Safari and Version and never Chrome, which every Chromium browser says beside its own Safari', () {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Safari/605.1.15';
    const iphone =
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1';
    expect(Browser.fromUserAgent(mac), Browser.safari);
    expect(Browser.fromUserAgent(iphone), Browser.safari);
    // Chrome and Edge on a Mac say Safari too, but Chrome as well
    const chromeOnMac =
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
    expect(Browser.fromUserAgent(chromeOnMac), Browser.chrome);
    expect(Browser.fromUserAgent('$chromeOnMac Edg/157.0.0.0'), Browser.edge);
    // Chrome on iOS is WebKit with CriOS and no Version
    const chromeOnIphone =
        'Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/158.0.0.0 Mobile/15E148 Safari/604.1';
    expect(Browser.fromUserAgent(chromeOnIphone), Browser.chrome);
  });

  test('Opera and Safari send no device type, which a Klavidor Server before the release that accepts 4 and 20 refuses', () {
    expect(Browser.chrome.sentDeviceType, 2);
    expect(Browser.firefox.sentDeviceType, 3);
    expect(Browser.edge.sentDeviceType, 5);
    expect(Browser.opera.sentDeviceType, isNull);
    expect(Browser.safari.sentDeviceType, isNull);
    // the name still says which browser it is
    expect(Browser.opera.deviceName, contains('Opera'));
    expect(Browser.safari.deviceName, contains('Safari'));
  });

  test('each has a device type and a device name', () {
    expect(Browser.chrome.deviceType, 2);
    expect(Browser.firefox.deviceType, 3);
    expect(Browser.opera.deviceType, 4);
    expect(Browser.edge.deviceType, 5);
    expect(Browser.safari.deviceType, 20);
    expect(Browser.opera.deviceName, 'Klavidor · Opera');
    expect(Browser.edge.deviceName, 'Klavidor · Edge');
    expect(Browser.safari.deviceName, 'Klavidor · Safari');
    expect(Browser.named('firefox'), Browser.firefox);
    expect(Browser.named('safari'), Browser.safari);
    expect(Browser.named('opera'), Browser.opera);
    expect(Browser.named('brave'), isNull);
  });
}
