# The Kemlock Server account in the browser

The extension makes a Kemlock Server account, approves the account's other devices, lists and signs
them out, holds emergency access and the Recovery Kit, sets up the account's second steps, and moves a
vault off WebDAV, with the phone's checks. Everything runs in the background's Dart core
over the same engine the phone and the web vault use, so a secret never leaves it.

This plan changes `add-kemlock-server-sync` (`docs/plans/add-kemlock-server-sync.md`), whose "Not in
this plan" left these out. Where the two disagree, this one wins.

## Why

The owner asked on 24 November 2026 for browser parity: the extension should do what the account's
other clients do, so that a person with only a computer at hand is not stuck. Today a new browser
device waits on a phone to approve it, and a person who lost the phone has no way back from here; an
account is made only in the web vault or the app, and a vault on WebDAV moves only from
the phone.

## What changes

- **Making an account.** The Kemlock Server form of setup offers "Create an account": email, name,
  password, and an invite code when the server asks for one. The core does the OPAQUE registration
  (`/accounts/register/start` and `finish`), makes the root key, the key pairs and the password wrap
  as the web vault does, and signs in as the device with the same password, so setup goes on at the
  first sync.
- **Approving devices.** Open requests (`GET /devices/approvals`) are read by an alarm every minute
  while the vault is open, after each sync, and every few seconds while the account page is open. A
  new request raises a browser notification. The account page shows the five words the core computes
  from the request's one-time key (never the server's), the device, the address and the age, and
  approves (seals the root key to the request's key, `device-approval`, bound to the account and the
  request) or denies. A server whose words differ from the computed ones is refused, as on the phone.
- **Devices.** The device list with each device's last use, "this browser" marked, and Sign out for
  any other device.
- **Emergency access.** The account page lists the contacts the account named and the accounts that
  named it: invite a contact (view or takeover, a wait of 1 to 90 days), revoke, accept an invite,
  confirm a contact after comparing their fingerprint (the root key is sealed to their `kx1` key,
  `emergency-access`, bound to their account id), ask for access, approve or refuse a request, and,
  once approved, fetch the sealed key and check that it opens.
- **Recovery Kit.** Show a kit's record, make a new kit (three pieces, any two open the account),
  keep it only after one piece is typed back, replace or remove it behind the fresh proof the server
  asks for, and print the pieces from the account tab. Setup's "master password" and "approval" steps
  offer "Use a Recovery Kit" to open the account with two pieces.
- **Recovery code.** The second step of a sign-in takes the account's recovery code, and the account
  page shows it behind the fresh proof.
- **Second steps.** The account page lists the methods the account has, turns the authenticator app
  on (secret and `otpauth://` link, confirmed by a code) and the email code on and off.
- **Moving a vault.** Signing in to Kemlock Server from a vault that syncs with WebDAV does not replace the old store: setup shows what moves and what stays, then
  runs the app's move (`km_move.dart`: the old store's last run, the copy that creates only what is
  absent, the check that reads everything back, and the old store). It runs once (a finished record
  stops it), resumes where it stopped (the status says `moveUnfinished` meanwhile, and an alarm goes on with it after a restart),
  can be abandoned before its last step, and is refused when notes have attached files.
- **Core.** Kemlock-core's second-step calls now go to the server's own routes (email, recovery code)
  and a sign-in can ask for the email code to be mailed.

- **Security keys and passkeys of the account.** The account page lists, adds and removes them
  (`/account/two-factor/webauthn*`, `/account/passkeys*`). A WebAuthn creation is bound to the origin
  of the page that asks, and an extension page is not the server's origin, so the credential is made
  by the server's own connector page (`/kem/v1/webauthn`, the one passkey sign-in already uses),
  opened in the browser's sign-in window. The page is asked with `mode=create` in the fragment: its
  `options` are the server's creation options (binary values base64url), it answers
  `{ state, credential, prf? }` with the credential as `PublicKeyCredential.toJSON()` writes it, and
  `prf=0` leaves the PRF extension out. The PRF output passes through the background (it reads the page's answer
  and hands it to the core, never to another page or storage); the core wraps the root key with it
  (`wrapRootWithPrf`) and wipes it. A server
  whose connector page still only asks (`credentials.get`) answers a creation with an assertion or
  an invalid request, which the extension reports as `connectorOld`. **This needs a server change:**
  `mode=create` in the connector page. A security key is never asked for a PRF output.
- **A fresh proof beside a second step.** Changes that the server asks a fresh proof for take a code
  (mailed, authenticator, recovery) or the master password, which the core turns into a fresh OPAQUE
  login (`{ password: { loginState, finalization } }`). That is the way for an account whose only second
  step is a security key, or on a server that can't mail.
- **Master password, sign-in address, erasing the account.** All three take the password again and a
  fresh code when a second step is on. A password change and an address change make a new OPAQUE record
  (`opaque1` with the default Argon2id settings, as the web vault does) and wrap the open root key under
  the new master key, so the vault's items are untouched; the address is changed by a link mailed to
  the new one (the page takes the link or its token). An account on another protocol version or with a
  secret key stops with `passwordProtocol` before anything is sent. Erasing the account asks for the
  address typed back, the password, and a last question, then signs the browser out.
- **The live socket.** `/kem/v1/live` authenticates its upgrade with `Authorization: DPoP` and a
  `DPoP` proof, which a browser's `WebSocket` can't set. The background sets them with a
  `declarativeNetRequest` session rule that names the exact `wss` address, only extension requests
  (`tabIds: [-1]`) and the `websocket` resource type, and removes it as soon as the socket is open or
  the attempt failed. The core makes the token and a fresh proof for each attempt (`liveUpgrade`).
  A frame is only `sync` or `approval`: a sync runs at once (a frame during a run asks for one more
  after it), or the approvals are read. A worker the browser stops takes its socket with it, so the
  one-minute alarm and every wake that restores the vault ask the socket to start again; while the
  socket is open a cheap API call every 25 seconds keeps the idle timer from stopping the worker. A
  failed attempt backs off from 2 seconds to 5 minutes. The five-minute sync alarm stays as the floor,
  so a socket that never opens (Safari has no such rule API, or the server refuses) only costs the
  speed. New permission: `declarativeNetRequestWithHostAccess`.
- **Email breach monitoring.** The Security hub's report page has a card that asks the server's
  `/reports/breached-account` for the account's address, and for the addresses of the vault's logins
  when the operator allows them. It says that the server and Have I Been Pwned see the address, sends
  nothing until Check is pressed, and, on a server that mails, proves the account's address with a
  mailed code first (`/reports/email-proof/start` and `/finish`). It shows nothing when the vault
  doesn't sync with Kemlock Server or the operator left the lookup off.

Not in this plan:

- **Push.** Browsers have no APNs or UnifiedPush channel for an extension; the notification comes from
  the live socket or the poll.
- **Viewing or taking over another account.** The server's part of emergency access ends at releasing
  the sealed key: it has no route to read the other account's items or to set its password, and the
  web vault stops there too. The extension fetches the key and says whether it opens.
- **Duo and YubiKey codes as second steps.** Kemlock Server has no Duo routes (nothing under
  `/auth/two-factor` or `/account/two-factor` takes one) and never asks for a Duo or Yubico OTP row
  left over from an import, and the owner dropped Yubico OTP on purpose (a YubiKey is a security key).
  There is nothing for the extension to call, so the account page says so instead of sending people
  to the web vault.
- **Moving files.** The browser keeps no attached files, so a vault whose notes have them is not
  moved from here: the phone moves it (`km_files.dart` needs the files on the device).
- **Going back to WebDAV** after a move: the browser syncs one place, so after a move it syncs Kemlock
  Server only.
- **Spaces, Sends, and a second account in one vault.**

## Decisions

| #   | Question                                   | Decision                                                                                                                                                                                                      |
| --- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | What stands for the phone's owner check.   | The pages that approve, confirm or show a recovery code are extension pages only (the sender is checked), the vault must be open, and each is its own click. The browser has no screen lock.                  |
| A2  | Where the account's pages live.            | One new extension page, `src/account/`, opened in a tab from the popup's sync card and from a notification. The popup closes when a tab opens, and a kit is printed from a tab.                               |
| A3  | One message for the account's calls.       | `account` carries `{ op, ...args }` and the background validates it per op (`src/shared/account.ts`), so the shared message table grows by one line, not forty.                                               |
| A4  | Whether another device's move is detected. | No: nothing on the server tells a move from a sync (the web vault writes items with no manifest too). The copy creates only what is absent and the item ids are fixed, so two devices moving one vault agree. |

## Tasks

Verified by the one combined run the owner's process asks for; no run is made while writing.

### 1. Core

- [x] 1.1 Kemlock-core: second-step routes for the email and recovery codes, and the mail request
      (branch `parity/account` of Kemlock-core, two commits).
- [x] 1.2 The Recovery Kit in Dart: Shamir over GF(2^8), the piece text, the kit wrap (copies of the
      app's `shamir.dart` and `recovery_shares.dart`, which the web vault's pieces match byte for byte).
- [x] 1.3 Registration, devices, approvals, emergency access, second steps, the kit and the move, as
      the core's `account` call.
- [x] 1.4 Sync: registration as a sign-in, the recovery code and the recovery kit as answers, the move
      in place of replacing the old place, and no run of the vault's entries while a move is unfinished.

### 2. Background

- [x] 2.1 `src/shared/account.ts`: every request and answer, validated.
- [x] 2.2 The background handler, its sender check, the approval watcher and its notifications.
- [x] 2.3 The fake core's account, for the tests and the e2e build.

### 3. Pages

- [x] 3.1 Setup: Create an account, the recovery code and Recovery Kit answers, the move.
- [x] 3.2 The account page: approvals, devices, emergency access, Recovery Kit, second steps, move.
- [x] 3.3 The popup's sync card: links to the account page, and the pending count.
- [x] 3.4 Strings, English and French (`locales/parts/account.*.json`).

### 4. Tests

- [x] 4.1 Dart: kit pieces and wrap, approvals, emergency, registration, move guards, against a fake server.
- [x] 4.2 Vitest: the request parser, the handler's sender checks and the watcher, the pages.
- [x] 4.3 Playwright: the account page with no server, and against a real one when KEMLOCK_SERVER_URL is set.

## Risks

- **The live socket's rule and `wss`.** The rule is allowed by the server's `https` host permission
  (asked when sync is set up); whether the browser counts that grant for the `wss` address of the
  same host was not tried. If it doesn't, the attempt fails and the extension polls as before; the
  fix would be to ask for the `wss` pattern with the server's address.
- **The connector page's `mode=create`** is a change on the server that this repository can't make;
  until it ships, adding a security key or a passkey says `connectorOld`.
- **Nothing here was run.** The code was written against the engines' types without a build, so the
  combined pass is the first compile.
- **The move is the phone's engine in a new host.** Its steps are the app's; the wiring around them
  (settings, scope states, the old store's session) is new and is what the review should read most
  closely.
- **Another core commit.** The browser needs Kemlock-core's `parity/account` before its pin moves.
