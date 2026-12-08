// The contract of the autofill and page-integration gaps: the sites the person keeps Kemlock out of (and the list Settings shows), the
// choice the popup asks before it fills into a frame or an http page, and the code an image on a page hands over. `FillCoreApi` is
// what the background calls in the Dart core (core/lib/src/vault_service.dart answers each by name, with the arguments in order);
// `FillPageApi` is what the extension's own pages may ask the background (each request is `{ kind, ...args }`).
import type { CodePreview } from './api'
import type { TransferOpened } from './transfer'

/**
 * What Kemlock stays out of on a site: `save` (never offer to save a login, card or identity), `button` (never draw Kemlock's button
 * in the page's fields) and `passkeys` (never answer the page's passkey requests).
 */
export type ExclusionKind = 'save' | 'button' | 'passkeys'

export const exclusionKinds: readonly ExclusionKind[] = ['save', 'button', 'passkeys']

/** A site the person excluded, by name, and what is left out there. Sealed in the vault, never synced. */
export interface SiteExclusion {
  host: string
  kinds: ExclusionKind[]
}

/**
 * Settings › Excluded sites: the sites with their names, and how many older entries there are that kept only a digest of the host
 * (made before the names were kept), which can be cleared but not shown.
 */
export interface ExcludedSites {
  sites: SiteExclusion[]
  older: number
}

/** Why a fill from the popup waits for the person's word first. */
export type FillWait = 'insecure' | 'frame' | 'site' | 'lookAlike'

/**
 * What the popup tells the person before it fills: nothing (`confirm` is null), or the frame it would fill, by its own origin, and
 * why it asks: the frame is `http` (`insecure`), is inside the page (`frame`, a card or an identity), is another site than the
 * login's (`site`), or looks like another known site's (`lookAlike`, with that site).
 */
export interface FillPlan {
  confirm: null | { origin: string; frameId: number; reason: FillWait; lookAlikeOf?: string }
}

/** What an image's code turned out to be, once the page that asked for it takes it. */
export type ImageCodeTaken =
  | { kind: 'link'; preview: CodePreview }
  | { kind: 'migration'; opened: TransferOpened }

export interface FillCoreApi {
  /** The sites excluded by name, sealed in the vault; a locked core has none. */
  siteExclusions(): Promise<SiteExclusion[]>
  /** Turns one kind of exclusion on or off for a host (lower case, without a leading `www.`). */
  setSiteExclusion(host: string, kind: ExclusionKind, on: boolean): Promise<void>
}

export interface FillPageApi {
  /** Settings › Excluded sites. */
  excludedSites(): Promise<ExcludedSites>
  /** Adds a site (an address or a host) to one kind of exclusion. */
  excludeSite(args: { host: string; what: ExclusionKind }): Promise<ExcludedSites>
  /** Takes a site out of one kind of exclusion. */
  includeSite(args: { host: string; what: ExclusionKind }): Promise<ExcludedSites>
  /** Forgets the older entries that hold no name. */
  clearOlderExclusions(): Promise<ExcludedSites>
  /**
   * From the in-field menu: hides Kemlock's button on the site of the menu's own frame (the background reads the host from the
   * frame, not from the message).
   */
  hideButtonHere(args: {
    tabId: number
    frameId: number
    fieldId: string
    token: string
  }): Promise<void>
  /**
   * Whether a fill from the popup of this item would go to a frame the person must say yes to first, and which. Reads the frames
   * the tab's scripts reported; fills nothing.
   */
  fillPlan(args: {
    tabId: number
    loginId?: string
    codeId?: string
    cardId?: string
    identityId?: string
  }): Promise<FillPlan>
  /**
   * The code an image's right-click menu read, once the vault is open: a link is previewed (and goes to Add a code), a Google
   * migration is opened as an import (and goes to the transfer tab). Taken once; null when there is none, or it is the other kind.
   */
  takeImageCode(args: { which: 'link' | 'migration' }): Promise<ImageCodeTaken | null>
}
