// The browser shell's calls (docs/plans/add-browser-shell.md): the vault's password changed from the extension, the PIN that opens it
// for as long as the browser session lasts, and a passkey's own label and note. `UiCoreApi` is what the background calls in the Dart
// core (core/lib/src/ui_service.dart answers each by name, arguments in order); `UiPageApi` is what the extension's pages may ask the
// background (each request is `{ kind, ...args }`).
import type { PasskeyView } from './passkeys'

/** What the lock screen and Settings need to know of the PIN. */
export interface PinStatus {
  /** The browser keeps the session where only the extension reads it, which a PIN needs (Safari can't say so). */
  available: boolean
  /** A PIN is set for this browser session. */
  set: boolean
}

/** How a try with a PIN ended. */
export interface PinResult {
  ok: boolean
  /** Tries left before the PIN is wiped and the password is needed (after a wrong one). */
  left?: number
  /** The PIN was wiped: the password is needed now. */
  wiped?: boolean
}

/** The shortest and longest PIN, and how many wrong tries wipe it. */
export const pinMinLength = 6
export const pinMaxLength = 64
export const pinMaxTries = 5

/** The shortest vault password (the app's rule). */
export const passwordMinLength = 12

/** What a passkey's edit may change: a missing member keeps what it has, an empty one takes it away. */
export interface PasskeyDetails {
  label?: string
  note?: string
}

export interface UiCoreApi {
  /** Gives the open vault a new password, once the current one is checked (`wrongPassword`, `passwordInUse`). */
  changePassword(current: string, next: string): Promise<void>
  /** The wrap of a PIN over the open vault's keys, once the password is checked; kept by the background in the session. */
  makePin(password: string, pin: string): Promise<string>
  /** Opens the locked vault with the PIN and its wrap. */
  unlockWithPin(pin: string, blob: string): Promise<{ ok: boolean; reason?: 'stale' }>
  updatePasskey(id: string, details: PasskeyDetails): Promise<PasskeyView>
}

export interface UiPageApi {
  changePassword(args: { current: string; next: string }): Promise<void>
  /** Answers while the vault is locked: the lock screen asks it to know whether to offer the PIN. */
  pinStatus(): Promise<PinStatus>
  pinSet(args: { password: string; pin: string }): Promise<PinStatus>
  pinRemove(): Promise<PinStatus>
  pinUnlock(args: { pin: string }): Promise<PinResult>
  updatePasskey(args: { id: string } & PasskeyDetails): Promise<PasskeyView>
}
