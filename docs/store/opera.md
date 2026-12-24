# Opera Add-ons listing

The same zip as Chrome's (`kemlock-<version>-chrome.zip`), the same texts and screenshots. Only what
differs is here; the rest is [chrome.md](chrome.md): the name, the summary, both descriptions, the
privacy answers and the permission justifications. At the time of writing Opera Add-ons has no publishing
API (check the developer's page), so the release workflow does nothing for it: the owner uploads the zip by
hand at <https://addons.opera.com/developer/>.

Opera can also install extensions from the Chrome Web Store: it has done so with its "Install Chrome
Extensions" add-on, which a recent Opera may not need, so its users can take Chrome's listing and need
nothing from here. This listing is for the people who look in Opera Add-ons. Opera Add-ons is not on the
release's path: nothing here blocks a release.

## Opera Add-ons, the developer's page

- **Category**: Productivity, or the closest one the form offers (Privacy & Security): check the form, its list
  changes.
- **Support / homepage URL**: https://github.com/Arsslensoft/Klavidor-browser
- **Issues**: https://github.com/Arsslensoft/Klavidor-browser/issues
- **Privacy policy URL**: https://github.com/Arsslensoft/Klavidor-browser#what-the-extension-keeps-and-where-it-goes
- **Licence**: AGPL-3.0-only. The source is public.

## Store listing

- **Name, summary**: chrome.md's.
- **Description**: chrome.md's, English, then French (the form takes one text per language), with "Chrome and
  Edge" (in French, "Chrome et Edge") read as "Opera".
- **Screenshots**: chrome.md's five, 1280×800. Check the sizes the form accepts.
- **Icon** (`icons/kemlock-128.png`, 128×128): the extension's own icon. Check the size the form asks for.

## Notes for the moderators

```
This is the same package as the Chrome Web Store's, a Manifest V3 extension. Opera 105 or later
(Chromium 119, `minimum_chrome_version`).
It needs a sync place to be useful: a WebDAV folder or a Klavidor Server. For this
review use the WebDAV folder below: <address, username, password, passphrase>.
No account with us is needed. The menu in pages is an extension page in a frame (web_accessible_resources),
at an address that changes each browser session.
Some APIs are used only where Opera has them: the side panel and the sign-in window for single
sign-on and passkey sign-in to Klavidor Server (without one, that feature is left out). Copying to
the clipboard uses the offscreen page.
Source and build: https://github.com/Arsslensoft/Klavidor-browser, tag v<version>, docs/reproducible-builds.md.
```

## Single sign-on

Klavidor Server allows SSO from the extension ids in its `KEMLOCK_BROWSER_EXTENSION_IDS` setting.
The id Opera Add-ons gives the extension is not the Chrome Web Store's (nor Edge's): `opera://extensions`
shows it under Developer mode (an Opera Add-ons page address ends in a name, not in the id). A self-hoster whose
users install from Opera Add-ons adds it to the setting, beside the others. Opera users who install the
Chrome Web Store listing have Chrome's id, which the setting already holds.

Record the id here after the first listing is live: <the Opera Add-ons id>.

## Submitting

1. The zip, its SHA-256 checked against `SHA256SUMS`.
2. Fill the form above and upload the zip at <https://addons.opera.com/developer/>.
3. Opera 105 (Chromium 119) is the minimum.
4. Before the first upload, and after a change that touches the side panel, the clipboard or SSO, run
   [../opera-checklist.md](../opera-checklist.md) by hand in a current Opera. Its extension APIs were checked
   in Opera 142 on 2026-12-08; what a person does with them is not yet.
