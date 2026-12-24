# Opera checklist

Opera runs the Chrome build (`dist/chrome`, or the release's `kemlock-<version>-chrome.zip`), and the
end-to-end tests (`npm run test:e2e`) run it in Chromium, not in Opera.

**Checked on 2026-12-08: the APIs.** Opera 142.0.6098.9 (Chromium 159, Linux), the unpacked `dist/chrome`,
evaluated in Klavidor's service worker. Present: `chrome.offscreen` (`createDocument` and `getContexts`, and an
offscreen document was created), `chrome.sidePanel` (`open` and `setOptions` succeeded), `chrome.identity`
(`launchWebAuthFlow`, and `getRedirectURL` returns `https://<id>.chromiumapp.org/`), `idle`, `contextMenus`,
`commands`, `scripting.registerContentScripts`, `declarativeNetRequest.updateSessionRules` and
`storage.session.setAccessLevel`. Every manifest permission was granted and no site access at install, as
designed. That is all that was checked: it needed no clicks. Everything below needs a person and has not
been run.

The code still detects the side panel and `identity` (`src/shared/capabilities.ts`, `useSidePanel` in
`src/popup/surface.ts`), for another Opera or an older one: without either the extension goes without it.
Without `chrome.offscreen` it can't copy at all (the service worker has no clipboard of its own), so on such
an Opera that is a blocker, not a fallback. It is a hand check, in the way of
[firefox-checklist.md](firefox-checklist.md) and [safari-checklist.md](safari-checklist.md), and each step that
depends on one of the three says what to expect with it and without it. Write down which the Opera you tried
has.

Run it on a current Opera, in a new profile, and record the run at the end.

## What you need

- A build (`npm ci`, `cd core && dart pub get --enforce-lockfile`, `npm run build`, then `dist/chrome`), or
  the release's `kemlock-<version>-chrome.zip` unzipped.
- A Klavidor Server account, its master password, and a site with a sign-in form and one that asks for
  a one-time code. A second tab to paste into. A passkey site (webauthn.io) and, for step 7, a device
  with a platform authenticator.

## 1. Load unpacked

1. Open `opera://extensions`, turn on Developer mode, Load unpacked, pick `dist/chrome`.
2. Expect: Klavidor listed with no error, the icon in the toolbar (pin it if it isn't) and the setup tab.
   Note its id (for step 9). Opera shows "Errors" on the card when the manifest has a key it doesn't know:
   copy any such message into the record.

## 2. The toolbar popup

1. Set up with a Klavidor Server. Click the icon. Expect: the popup opens on Logins, with MFA codes in
   the next tab.
2. Lock, unlock, close and open it. Expect: the same as on Chrome.

## 3. The device

1. In Klavidor Server's account (or the extension's Account and devices), open the device list.
2. Expect: one device named "Klavidor · Opera", not "Klavidor · Chrome", on any version of Klavidor Server.

## 4. Copy a code

1. Copy a code from the popup, paste in the second tab. Expect: the code.
2. Wait the clipboard time (30 seconds) and paste again. Expect: nothing.
3. The copy goes through the offscreen document, which shows under "Inspect views" on Klavidor's card in
   `opera://extensions` while it is open. Opera 142 has `chrome.offscreen`; on an Opera without it the copy
   fails: record that as a blocker, since Opera can't then be listed until the copy has another path.

## 5. Autofill and the in-page menu

1. Allow all sites (Settings › Site access), open the sign-in page. Expect: Klavidor's button in the fields,
   and the menu in a frame the page can't read.
2. Pick the login. Expect: both fields filled. On the code page, pick the code: the digits in the field.
3. The popup's Fill on a page without the all-sites access still fills the tab in front.

## 6. Passkeys

1. Settings › Passkeys on, grant the access asked for. On webauthn.io register a passkey, then sign
   in with it. Expect: Klavidor answers both, and the passkey is in the vault.
2. A cross-site frame that asks for a passkey is not answered, or is answered with a warning.

## 7. Passkey and biometric unlock

1. Settings › Security, turn on unlocking with a passkey, Windows Hello or a security key. Lock, unlock with it.
2. Expect: it opens with the authenticator's prompt, as on Chrome. If Opera has no platform
   authenticator for extensions, write what it says.

## 8. The side panel

1. Look for the side panel button in the popup. Expect: with `chrome.sidePanel` it is there, and opens
   the vault beside the page; without it, the button is hidden and nothing else is missing.
2. Write which it was. Check the console of the popup for errors either way.

## 9. Single sign-on

1. Add the id from step 1 to the server's `KEMLOCK_BROWSER_EXTENSION_IDS`, restart it.
2. Sign in with SSO from setup, and with a passkey on the Klavidor Server. Expect: with `chrome.identity` a
   sign-in window opens and the account is signed in; without it, both single sign-on and passkey sign-in
   to Klavidor Server are unavailable (hidden, or said not to be available here), and the master-password
   sign-in still works.

## 10. The context menu

1. Right-click an editable field. Expect: Klavidor › Fill login, Fill code, New password.
2. Right-click a setup QR image. Expect: "Add MFA code to Klavidor".

## 11. Keyboard shortcuts

1. `opera://extensions/shortcuts` lists Klavidor's commands (open, Fill login, Fill code, New password,
   Lock). Press Fill login's keys in a sign-in field. Expect: fields filled.
2. Note a shortcut Opera keeps for itself (it takes some Chrome doesn't): then change it there.

## 12. Auto-lock on a locked screen

1. With Settings › Auto-lock on, lock the computer's screen, wait a minute, unlock the screen.
   Expect: the vault is locked (the `idle` API).
2. Auto-lock after 1 minute idle, with the browser in front and untouched. Expect: locked.

## 13. Live sync

1. With a Klavidor Server, add a code on the phone. Expect: it shows in the open vault within moments,
   with no click on Sync now. This is the live connection, which the extension keeps with
   a `declarativeNetRequest` session rule (the Authorization and DPoP headers of the upgrade); if the code only shows after Sync now, live sync
   isn't working: write it down.

## Record

```
Date:
APIs checked in the service worker: Opera 142.0.6098.9, 2026-12-08 (see the top of this file)
Opera version:     (Help › About Opera; the Chromium version it says)
Installed from:    unpacked / Chrome Web Store / Opera Add-ons
Build:             (commit or release)
chrome.sidePanel / chrome.offscreen / chrome.identity present:  yes/no, yes/no, yes/no
1 Load unpacked:
2 The toolbar popup:
3 The device:
4 Copy a code:    (a missing chrome.offscreen is a blocker)
5 Autofill and the in-page menu:
6 Passkeys:
7 Passkey and biometric unlock:
8 The side panel:
9 Single sign-on:
10 The context menu:
11 Keyboard shortcuts:
12 Auto-lock on a locked screen:
13 Live sync:
Problems found (and the issue for each):
```

### Runs

- Not run yet.
