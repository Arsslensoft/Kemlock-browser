// The contract of shared spaces (docs/plans/add-spaces.md): what the core answers about a person's spaces, and what the extension's
// pages may ask the background about them. It adds to `CoreApi`, `PageApi` and the item views by declaration merging, so
// src/shared/api.ts stays as it is.
//
// Everything here is JSON, with no secret: a space's keys and the account's keys never leave the core. A fingerprint is public.

/* ----------------------------------------------------------------------------------------------- */
/* What a space is                                                                                   */
/* ----------------------------------------------------------------------------------------------- */

/** The kinds of item a space page lists. */
export type SpaceItemKind =
  'login' | 'code' | 'backupCodes' | 'note' | 'card' | 'identity' | 'key' | 'passkey'

/** What an item's view says of the space it is in. */
export interface SpaceNote {
  id: string
  /** The space's name, when it is known (the id's start stands in until it is). */
  name: string
  /** This account may change it, as the verified chain says (a view-only grant, or a space not checked yet, may not). */
  canEdit: boolean
  /** A login's password is hidden from this account (a grant that hides passwords, or a space not checked yet): no Show, no Copy. */
  passwordHidden?: boolean
  /** The collection of a server space it is in. */
  collection?: string
  /** The collection's name, when the chain's commitment opened it (the start of `collection` stands in until it does). */
  collectionName?: string
  /** A passkey only: its key may not go back to the vault (a grant hides passwords from this account, or exports are off). */
  keyHidden?: boolean
  /** A login only: this account manages its collection, so it may ask the editors to change the password. */
  canRequestChange?: boolean
  /** A login only: a request to change its password stands. `at` is when the server took it, in Unix seconds. */
  passwordRequest?: { at: number }
}

/**
 * What a space's row says: an invitation (`invited`, `accepted` waits for an admin), a space whose fingerprint wasn't compared
 * (`compare`), one that can't be checked, the keys that need replacing, or the person's role.
 */
export type SpaceStatus =
  | 'cantBeChecked'
  | 'removed'
  | 'invited'
  | 'accepted'
  | 'compare'
  | 'keysNeedReplacing'
  | 'owner'
  | 'admin'
  | 'custom'
  | 'member'
  | 'webdav'
  | 'moved'

/**
 * Where the copies of a WebDAV space stand once a Klavidor Server copy is involved (`SpaceOnServer` of Klavidor-core): `moving` (a move
 * began here and is not verified; the file alone syncs), `bridged` (this browser made the server space and syncs both, each way),
 * `offered` (a server space was found for this one and waits for the person to merge into it), `joining`, `joined`, and `closed`
 * (the WebDAV copy is closed; `reason` says why).
 */
export type SpaceCopyState = 'moving' | 'bridged' | 'offered' | 'joining' | 'joined' | 'closed'

export interface SpaceCopyView {
  state: SpaceCopyState
  /** The id the server knows the space by, which opens its server space. */
  serverId: string
  /** For a closed copy: the Owner closed it, a member was removed, the keys were replaced, the space grew restrictions, or this account left. */
  reason?: 'owner' | 'removal' | 'keys' | 'restricted' | 'left'
  /** For an offered space: who owns the server space, as the person is shown it. */
  owner?: string
  /** The file of the closed copy was deleted from its folder. */
  fileDeleted: boolean
}

export interface SpaceRow {
  id: string
  kind: 'server' | 'webdav'
  /** The space's name; the start of its id while it can't be opened. */
  name: string
  /** The name isn't open yet, so [name] is the start of the id. */
  unnamed?: boolean
  /** The email of who invited this account, until it is confirmed: the name opens only then. */
  inviter?: string
  status: SpaceStatus
  /** A fingerprint was compared for it: first contact is done. */
  compared: boolean
  role?: 'owner' | 'admin' | 'custom' | 'member'
  /** Members and invited, as the verified chain has them. */
  members?: number
  /** A server space the server no longer names for this account, whose items this browser still holds. */
  gone?: boolean
  /** A server space: whether this account may edit one of its collections, so an item can be put there. */
  canAdd?: boolean
  /** The items of it this browser holds. */
  items: number
  lastSync?: number
  /** The sync problem of its last run (`sync_problem_*`). */
  problem?: string
  /** A WebDAV space whose missing file `restartSyncFile` can start again. */
  canRestartFile?: boolean
  /** A WebDAV space that has, or may have, a copy on Klavidor Server. */
  copy?: SpaceCopyView
}

export interface SpacesView {
  /** The vault syncs with Klavidor Server, so there are spaces on it. */
  available: boolean
  server: SpaceRow[]
  webdav: SpaceRow[]
  /** The list couldn't be read (`sync_problem_*`); `server` is then the last list. */
  problem?: string
  /** The home server is away: changes to members, roles and keys wait for it. */
  homeAway?: string
}

export type MemberState = 'invited' | 'accepted' | 'confirmed' | 'rekeyed' | 'reconfirm' | 'removed'

export interface SpaceMemberView {
  id: string
  name: string
  role: 'owner' | 'admin' | 'custom' | 'member'
  status: MemberState
  you: boolean
  canRemove: boolean
  /** The roles the chain lets this account give them. */
  roles: ('owner' | 'admin' | 'member')[]
  /** They accepted, and this account may confirm them after comparing `digits`. */
  canConfirm: boolean
  canResend: boolean
  /** Their fingerprint as the server gave it, 12 groups of 5 digits, to compare with theirs before confirming. */
  digits?: string
}

export type CollectionPermission =
  'view' | 'view-hide-passwords' | 'edit' | 'edit-hide-passwords' | 'manage'

export interface SpaceCollectionView {
  id: string
  /** Its name, when the chain's commitment opened it; the start of `id` stands in for it. */
  name?: string
  keyVersion: number
  /** Its key waits for a replacement. */
  marked: boolean
  /** What this account may do in it: `view`, `viewHidden`, `edit`, `editHidden` or `manage`. */
  myAccess?: string
  canGrant: boolean
  grants: { grantee: string; name: string; group: boolean; permission: CollectionPermission }[]
  /** The members who have no grant on it yet. */
  withoutGrant: { id: string; name: string }[]
}

export interface SpaceItemView {
  id: string
  kind: SpaceItemKind
  name: string
  canEdit: boolean
  /** A login whose password a grant hides: it can't be moved out. */
  passwordHidden?: boolean
  /** A passkey only: this account may sign in with it. */
  passkeyUse?: boolean
  /** A passkey only: its key may not go back to the vault (a grant hides passwords from this account, or exports are off). */
  keyHidden?: boolean
  collection?: string
  collectionName?: string
}

export interface SpaceView {
  id: string
  name: string
  status: SpaceStatus
  compared: boolean
  role: 'owner' | 'admin' | 'custom' | 'member'
  memberStatus: MemberState
  homeAway?: string
  members: SpaceMemberView[]
  collections: SpaceCollectionView[]
  items: SpaceItemView[]
  policies: {
    flags: string[]
    minLength?: number
    /** "Members can use shared passkeys": on unless the space turned `noPasskeyUse` on. */
    passkeyUse?: boolean
  }
  /** Account recovery is on: the space's admins could reset a member's master password. */
  accountRecovery: boolean
  /**
   * `canReplace`: there is something for this account to replace or finish (the chain's authority check decides again).
   * `itemsUnderOldKey`: items a replacement that stopped left under an old key, which running it again writes.
   */
  keys: {
    spaceKeyVersion: number
    needReplacing: boolean
    itemsUnderOldKey: number
    canReplace: boolean
  }
  canInvite: boolean
  canLeave: boolean
  onlyOwner: boolean
  /** Members a restore of the server brought back: nothing is written until each is removed again or kept. */
  returned?: { id: string; name: string; unchecked?: boolean }[]
}

/**
 * What accepting the chain of a server restored from a backup would change. `head` names what was read, and only that is
 * accepted.
 */
export interface SpaceRestoreView {
  head: string
  /** False: the lists may not name everything, and the whole member list has to be checked. */
  complete: boolean
  returning: string[]
  /** Members this browser can't say were removed or not: nothing is sent until each is confirmed. */
  unchecked?: string[]
  widened: string[]
  missing: string[]
  keysRolledBack: boolean
  /** Only a confirmed member of the server's copy accepts it. */
  canAccept: boolean
}

/** What a person compares before a space holds anything here (first contact). */
export interface SpaceContactView {
  id: string
  name: string
  /** The name isn't open yet, so [name] is the start of the id. */
  unnamed?: boolean
  /** `creator` and `vouched` have nothing to compare; `compare` shows `digits`; `pickOwner` asks whom to compare with. */
  kind: 'creator' | 'vouched' | 'compare' | 'pickOwner'
  invited: boolean
  /** The email of who invited this account, which waits to be confirmed. */
  inviter?: string
  person?: string
  personName?: string
  digits?: string
  bundleSigned: boolean
  candidates: { id: string; name: string }[]
  /** The chain records another key for this account than the one this browser holds: not the space it seems. */
  ownKeyMismatch: boolean
  /** The server was restored: a fingerprint is compared again. */
  restored?: boolean
  /** With `restored`, alone in the space: the fingerprint is this account's own, as the space records it. */
  own?: boolean
  members: number
  accountRecovery: boolean
}

/** What a key replacement did: the keys replaced, the items written again under them, and the live items it left held. */
export interface KeysReplaced {
  rotated: number
  rewritten: number
  held: number
  /** Marked keys left to a member who may replace them. */
  left: number
  /** The critical sites' list is still under the old key: an admin has to enter it again. */
  reportStale: boolean
  /**
   * Items that don't open. Nothing was replaced: they are asked about, then set aside by calling again with their ids.
   * `name` is empty when this browser never held the item.
   */
  unreadable?: { id: string; name: string }[]
}

export interface HeldItemView {
  id: string
  kind: string
  name: string
  canKeep: boolean
}

/** One value of a held item's content: a field a page has words for, or one under its own name (`label`). */
export interface HeldRow {
  field:
    | 'name'
    | 'username'
    | 'password'
    | 'website'
    | 'note'
    | 'number'
    | 'cardholder'
    | 'code'
    | 'pin'
    | 'secret'
    | 'field'
    | 'file'
    | 'other'
  label?: string
  value: string
  /** Shown only on request. */
  secret?: true
  /** Not given out: a password this account's grant hides, or a private key. */
  withheld?: true
}

/** A held item with no accepted copy, as the person looks at it before they keep it. */
export interface HeldContentView {
  /** Who wrote it; absent when that can't be checked. */
  writer?: string
  /** Names the content looked at: only that one is kept. */
  seen: string
  rows: HeldRow[]
}

export interface DavSpaceJoin {
  /** The `bmc-space:` invite, and the one-time code that opens it. */
  invite: string
  code: string
  /** The WebDAV folder that holds the space's file, and its account. */
  folder: string
  username: string
  password: string
}

/* ----------------------------------------------------------------------------------------------- */
/* Added to the core, the pages' requests and the item views                                         */
/* ----------------------------------------------------------------------------------------------- */

/** The page requests of spaces, by name (the background's handlers and the message parsers each cover exactly these). */
export const spacePageKinds = [
  'spaces',
  'space',
  'spaceContact',
  'spaceTrust',
  'spaceRestorePreview',
  'spaceRestoreAccept',
  'spaceKeepReturned',
  'spaceAnswer',
  'spaceMake',
  'spaceLeave',
  'spaceInvite',
  'spaceResend',
  'spaceConfirm',
  'spaceRole',
  'spaceRemove',
  'spaceGrant',
  'spaceHeld',
  'spaceHeldContent',
  'spaceKeepHeld',
  'spaceDeleteHeld',
  'ownFingerprint',
  'moveItem',
  'syncSpaces',
  'joinDavSpace',
  'leaveDavSpace',
  'spaceReplaceKeys',
  'moveDavSpace',
  'closeDavCopy',
  'mergeDavSpace',
  'deleteDavFile',
] as const

export type SpacePageKind = (typeof spacePageKinds)[number]

declare module './api' {
  /** The spaces' methods of the core. Optional, as the ones added by other parts are: a core without them answers `unsupported`. */
  interface CoreApi {
    spaces?(refresh?: boolean): Promise<SpacesView>
    space?(id: string): Promise<SpaceView>
    spaceContact?(id: string, person?: string): Promise<SpaceContactView>
    spaceTrust?(id: string, person?: string, digits?: string): Promise<void>
    spaceRestorePreview?(id: string): Promise<SpaceRestoreView>
    spaceRestoreAccept?(id: string, head: string): Promise<void>
    spaceKeepReturned?(id: string, member: string): Promise<void>
    spaceAnswer?(id: string, accept: boolean): Promise<void>
    spaceMake?(name: string): Promise<{ id: string }>
    spaceLeave?(id: string): Promise<void>
    spaceInvite?(id: string, email: string, role: string): Promise<void>
    spaceResend?(id: string, member: string): Promise<void>
    spaceConfirm?(id: string, member: string, digits: string): Promise<void>
    spaceRole?(id: string, member: string, role: string): Promise<void>
    spaceRemove?(id: string, member: string): Promise<void>
    spaceGrant?(
      id: string,
      collection: string,
      member: string,
      permission: CollectionPermission | null,
    ): Promise<void>
    spaceHeld?(id: string): Promise<HeldItemView[]>
    /** Null when there is nothing to show. */
    spaceHeldContent?(id: string, item: string): Promise<HeldContentView | null>
    spaceKeepHeld?(id: string, item: string, seen?: string): Promise<void>
    spaceDeleteHeld?(id: string, item: string): Promise<void>
    /** This account's own fingerprint (12 groups of 5 digits), for the other side's comparison. */
    ownFingerprint?(): Promise<string | null>
    /**
     * Puts an entry in a space (null: the vault's own), in one of its collections. Answers the id it has now: between the vault
     * and a server space it may take a new one.
     */
    moveItem?(
      kind: SpaceItemKind,
      id: string,
      space: string | null,
      collection?: string,
    ): Promise<string>
    /** The logins whose password is hidden from this account: nothing may show or copy it. */
    hiddenLoginIds?(): Promise<string[]>
    joinDavSpace?(join: DavSpaceJoin): Promise<{ id: string; name: string }>
    leaveDavSpace?(id: string): Promise<void>
    /** Runs the spaces' scopes alone (a vault that syncs nowhere else, or "Refresh"), then lists them. */
    syncSpaces?(): Promise<SpacesView>
    /** Replaces the keys the chain marks after a removal, and writes the items of the replaced collections again under them. */
    spaceReplaceKeys?(id: string, hold?: string[]): Promise<KeysReplaced>
    /** Moves a WebDAV space to Klavidor Server: made there, filled, read back and compared before it counts as moved. */
    moveDavSpace?(id: string): Promise<void>
    /** The Owner closes the WebDAV copy of a moved space. */
    closeDavCopy?(id: string): Promise<void>
    /** The person agrees to merge a WebDAV space into the server space found for it. */
    mergeDavSpace?(id: string): Promise<void>
    /** Deletes the file of a closed WebDAV copy from its folder. */
    deleteDavFile?(id: string): Promise<void>
  }

  /** What the extension's own pages may ask the background about spaces. */
  interface PageApi {
    /** The spaces; `refresh: false` answers the last list without asking the server. */
    spaces(args?: { refresh?: boolean }): Promise<SpacesView>
    space(args: { id: string }): Promise<SpaceView>
    spaceContact(args: { id: string; person?: string }): Promise<SpaceContactView>
    /** The digits matched: stores the space's anchor as compared. `digits` is what the screen showed. */
    spaceTrust(args: { id: string; person?: string; digits?: string }): Promise<void>
    spaceRestorePreview(args: { id: string }): Promise<SpaceRestoreView>
    spaceRestoreAccept(args: { id: string; head: string }): Promise<void>
    spaceKeepReturned(args: { id: string; member: string }): Promise<void>
    spaceAnswer(args: { id: string; accept: boolean }): Promise<void>
    spaceMake(args: { name: string }): Promise<{ id: string }>
    spaceLeave(args: { id: string }): Promise<void>
    spaceInvite(args: {
      id: string
      email: string
      role: 'owner' | 'admin' | 'member'
    }): Promise<void>
    spaceResend(args: { id: string; member: string }): Promise<void>
    /** Confirms a member after their `digits` were compared. */
    spaceConfirm(args: { id: string; member: string; digits: string }): Promise<void>
    spaceRole(args: {
      id: string
      member: string
      role: 'owner' | 'admin' | 'member'
    }): Promise<void>
    spaceRemove(args: { id: string; member: string }): Promise<void>
    spaceGrant(args: {
      id: string
      collection: string
      member: string
      permission: CollectionPermission | null
    }): Promise<void>
    spaceHeld(args: { id: string }): Promise<HeldItemView[]>
    spaceHeldContent(args: { id: string; item: string }): Promise<HeldContentView | null>
    spaceKeepHeld(args: { id: string; item: string; seen?: string }): Promise<void>
    spaceDeleteHeld(args: { id: string; item: string }): Promise<void>
    ownFingerprint(): Promise<string | null>
    moveItem(args: {
      /** The kind of the entry (`kind` is the request's own name on the wire). */
      itemKind: SpaceItemKind
      id: string
      space: string | null
      collection?: string
    }): Promise<string>
    syncSpaces(): Promise<SpacesView>
    joinDavSpace(args: DavSpaceJoin): Promise<{ id: string; name: string }>
    leaveDavSpace(args: { id: string }): Promise<void>
    spaceReplaceKeys(args: { id: string; hold?: string[] | undefined }): Promise<KeysReplaced>
    moveDavSpace(args: { id: string }): Promise<void>
    closeDavCopy(args: { id: string }): Promise<void>
    mergeDavSpace(args: { id: string }): Promise<void>
    deleteDavFile(args: { id: string }): Promise<void>
  }

  interface CodeView {
    space?: SpaceNote
  }
  interface LoginInput {
    /** The login's password is hidden from this account: the save keeps the one it holds. */
    keepPassword?: boolean
  }
  interface LoginView {
    space?: SpaceNote
  }
  interface BackupCodeView {
    space?: SpaceNote
  }
}
