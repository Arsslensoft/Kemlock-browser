# Spec Delta

## Purpose

Joins the browser's vault to the sync the person's phone already uses,
Kemlock Server or a WebDAV folder, so the browser holds the same items and
keeps them current as another device.

## ADDED Requirements

### Requirement: Setup joins the phone's sync place

After the browser's password, setup SHALL ask where the phone syncs,
Kemlock Server or a WebDAV folder, and join that one place. Setup SHALL say
that the phone shows it under Settings › Sync.

#### Scenario: Choosing Kemlock Server

- **WHEN** the person picks Kemlock Server
- **THEN** setup goes on to "Sign in to Kemlock Server"

#### Scenario: Choosing WebDAV

- **WHEN** the person picks WebDAV folder
- **THEN** setup goes on to "Connect your sync folder"

### Requirement: Sync is free

Joining and syncing SHALL need no Premium in the extension.

#### Scenario: No Premium anywhere

- **WHEN** the person sets up sync in the browser
- **THEN** no paywall or Premium check is shown

### Requirement: Only https servers that the computer trusts

The extension SHALL accept only `https` server addresses and SHALL rely on
the browser's own certificate checks. When the computer doesn't trust a
server's certificate, setup SHALL say so and that the browser can't use a
certificate the phone has pinned.

#### Scenario: An http address

- **WHEN** the person types `http://kemlock.example` as the server
- **THEN** setup refuses it and says only https is accepted

#### Scenario: A self-signed server

- **WHEN** the server's certificate isn't trusted by the computer
- **THEN** setup stops with the certificate message, and nothing is stored

### Requirement: The Kemlock Server is checked first

Before asking for the master password, the extension SHALL check that the
address answers as a Kemlock Server.

#### Scenario: Not a Kemlock Server

- **WHEN** the address answers but isn't a Kemlock Server
- **THEN** setup says so and doesn't ask for the master password

### Requirement: The master password is never kept

The extension SHALL derive the account's key from the master password in the
browser, as the server says, and SHALL keep only the
session and the account key, sealed in the browser's vault, never the
master password.

#### Scenario: After signing in

- **WHEN** sign-in succeeds
- **THEN** the browser's storage holds the session and keys only inside the sealed vault, and no copy of the master password

#### Scenario: Argon2id

- **WHEN** the account uses Argon2id
- **THEN** setup shows that it is opening the key, and the popup stays usable meanwhile

### Requirement: Every second step the app offers

When Kemlock Server asks for a second step, setup SHALL offer the account's
methods among an authenticator code, an email code (sending the email) and a
security key.

#### Scenario: An authenticator code

- **WHEN** the account has an authenticator and the person types its code
- **THEN** sign-in succeeds and setup goes on to the first sync

#### Scenario: An email code

- **WHEN** the person picks Email
- **THEN** the server sends the code, and setup offers to send it again

### Requirement: A security key answers on the server's own address

For a security key, the extension SHALL have the browser ask the key on a
page of the server's own address, the origin the server checks, and SHALL
send the key's answer as the second step.

#### Scenario: Touching the key

- **WHEN** the person picks Security key and touches a registered key in the page the browser opens on the server's address
- **THEN** the page closes and sign-in succeeds

### Requirement: The browser can be remembered

Setup SHALL offer "Remember this browser", on by default, which keeps
the server's remember token so the next sign-in skips the second step.

#### Scenario: Signing in again

- **WHEN** the browser was remembered and the session must be renewed by signing in again
- **THEN** no second step is asked

### Requirement: The browser shows up as its own device

The extension SHALL sign in to Kemlock Server as a browser extension named
"Kemlock · " followed by the browser's name, with a device id made once, so
it appears once in the account's device list.

#### Scenario: The device list

- **WHEN** the person opens their account's devices after setup in Chrome
- **THEN** one device named "Kemlock · Chrome" is listed

### Requirement: Joining a WebDAV folder

For WebDAV, setup SHALL ask for the folder's address, username, password
and sync passphrase, and SHALL join only when the passphrase opens the
folder's sync file.

#### Scenario: The phone's folder

- **WHEN** the person types the folder and passphrase the phone uses
- **THEN** setup goes on to the first sync

#### Scenario: A wrong passphrase

- **WHEN** the passphrase doesn't open the sync file
- **THEN** setup says so and nothing is stored

### Requirement: Access to the server is asked for at setup

Setup SHALL ask the browser for access to the sync server's address as
soon as the address is typed, before any request to it, saying first which
address. This is apart from the optional access to all sites that buttons
on pages need. When the person refuses, setup SHALL not go on and SHALL say
that sync needs it.

#### Scenario: Refusing access

- **WHEN** the browser's permission prompt for `vault.riverstudio.co` is refused
- **THEN** setup stays on the access step, explains why the access is needed, and sends nothing to the server

#### Scenario: Access before the server check

- **WHEN** the person types `https://vault.riverstudio.co` and continues
- **THEN** the browser asks for access to that address before setup checks that it is a Kemlock Server

### Requirement: The first sync is shown before it runs

Before the first sync, setup SHALL say what it will bring to the browser and
what it will send, counting codes, logins, backup-code lists and the items
kept but not shown.

#### Scenario: Joining from an empty browser

- **WHEN** the sync holds 9 codes, 2 backup-code lists and 4 keys, notes and passkeys
- **THEN** setup says those come to the browser, and that nothing is sent

### Requirement: Syncing as the app syncs

The extension SHALL merge as the app does: by item id, the newest change
winning, deletions kept as tombstones, HOTP counters never going back, each
write checked against the item's revision, and the run started over after a
conflict.

#### Scenario: A code added on the phone

- **WHEN** a code is added on the phone and both sync
- **THEN** the browser lists it

#### Scenario: Two changes to one item

- **WHEN** the phone and the browser each change one code's name between syncs
- **THEN** both end with the later change

### Requirement: Sync runs while the vault is open

While the browser's vault is unlocked, the extension SHALL sync when it
opens, every five minutes, shortly after a change made in the browser, and
on Sync now. While it is locked it SHALL not sync.

#### Scenario: A change on the phone

- **WHEN** the vault is unlocked and a code is added on the phone
- **THEN** it is in the browser within five minutes of the phone's sync

### Requirement: Every item is kept, whatever the browser shows

The extension SHALL keep, sealed, every item it receives, keys, notes,
passkeys and kinds and fields it doesn't know included, and SHALL write
them back unchanged. It SHALL show only codes, backup codes and logins.

#### Scenario: A note from the phone

- **WHEN** a secure note made on the phone syncs through the browser and back
- **THEN** the note on the phone is unchanged and nothing on the phone or server was deleted

### Requirement: Attached files are left alone

The extension SHALL not download the files attached to notes and SHALL never
delete one on the server.

#### Scenario: A note with a file

- **WHEN** a note with an attached file is synced through the browser
- **THEN** the file stays on the server and still opens on the phone

### Requirement: Logins sync

Logins SHALL sync in the format of `add-passwords`.

#### Scenario: A login saved with sync

- **WHEN** the browser syncs and saves a new login
- **THEN** the login reaches the phone at the next sync of both

### Requirement: No password is lost in a sync

When the browser changes a login's password, the old one SHALL go first
among its previous passwords, at most five kept. When a merge drops a
copy whose password differs from the winner's and isn't among its previous
passwords, that password SHALL be added there.

#### Scenario: Two passwords at once

- **WHEN** the phone sets a login's password to "one" and the browser sets it to "two" a minute later, and both sync
- **THEN** both have "two" as the password and "one" among the previous passwords

### Requirement: A run that would remove much asks first

A sync that would remove more than a quarter of the items, and more than
three, here or on the server, SHALL write nothing, stop with a problem that
shows what would go, and offer to review it.

#### Scenario: The guard

- **WHEN** a sync would remove 6 of 22 items
- **THEN** nothing is written and the popup says "This sync would remove 6 of 22 items" with Review

### Requirement: Sync problems stop sync and say why

Sync SHALL stop, change nothing in the browser and show the app's message
when the session ended, the removal guard stopped a run, or the server
handed back an older copy of the vault. Everything in the browser SHALL keep working meanwhile.

#### Scenario: The session ended

- **WHEN** Kemlock Server ends the session
- **THEN** the popup says "Sign in again", the toolbar icon shows a warning dot, and codes and logins still fill

#### Scenario: Offline

- **WHEN** the computer is offline
- **THEN** the popup says when it last synced, and changes wait for the next sync

### Requirement: Signing out

Settings SHALL show the server, account, last sync and device, and SHALL
offer Sync now and Sign out, which forgets the session and settings in the
browser and never removes the vault's items on the server.

#### Scenario: Signing out

- **WHEN** the person signs out of Kemlock Server in the browser's settings
- **THEN** sync stops, the browser keeps its items, and its items on the server are untouched
