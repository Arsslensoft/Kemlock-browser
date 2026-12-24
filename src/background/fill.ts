// The fill path (design decision 4): a click goes to the background, which checks that the frame's
// site still matches the item, and sends the value to that tab and frame only. The content script
// checks the field again. A code's secret never leaves the core: only the digits travel.
import type { CardFull, GeneratedPassword, IdentityFull, PageApi } from '../shared/api'
import type { FillPlan } from '../shared/fill-api'
import { fillRefused, type FieldReport, type ToContent } from '../shared/messages'
import { BackgroundError } from './errors'
import { formValues } from './forms'
import { rememberPick } from './picks'
import { refuseHidden } from './spaces'
import { checkFrames, pingFrame } from './liveness'
import { injectContentScript } from './site-access'
import { hostOf, siteMatch, websiteOf } from './site'
import type { Deps } from './deps'
import type { FrameRecord } from './tabs'

export type FillArgs = Parameters<PageApi['fill']>[0]

interface Entry {
  frameId: number
  frame: FrameRecord
}

/** A custom field to put on a page: its name and its value. */
type CustomValue = { name: string; value: string }

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const originOf = (address: string | null | undefined): string | null => {
  if (address === null || address === undefined) return null
  try {
    return new URL(address).origin
  } catch {
    return null
  }
}

/**
 * The username and password a login fills in [fields] of a frame. One field named ([target]) in a form fills that form's: the
 * password and username beside it, or the username alone on a sign-in's first step, whose form has no password. No field
 * named, or one in no form, fills the frame's first of each. A form with no field of a kind takes the frame's one in no form.
 */
export function signInFieldsOf(
  fields: FieldReport[],
  target: FieldReport | undefined,
): { username?: FieldReport; password?: FieldReport } {
  const form = target?.form
  // A field in the target's form, else one in no form (a username in a web component beside a password in the page's form), and
  // never one in another form
  const first = (kind: FieldReport['kind'], test: (f: FieldReport) => boolean = () => true) =>
    form === undefined
      ? fields.find((f) => f.kind === kind && test(f))
      : (fields.find((f) => f.kind === kind && f.form === form && test(f)) ??
        fields.find((f) => f.kind === kind && f.form === undefined && test(f)))
  const isPassword = target?.kind === 'password' || target?.kind === 'newPassword'
  return {
    username: target?.kind === 'username' ? target : first('username'),
    // A form whose only password field is a sign-in's, called new by its autocomplete alone, takes the login's password there
    password: isPassword
      ? target
      : (first('password') ?? first('newPassword', (f) => f.signIn === true)),
  }
}

/** The parts a block fill leaves out: they are put only into the field the person targets. */
const guardedParts = new Set<string>([
  'cardPin',
  'passportNumber',
  'licenceNumber',
  'nationalId',
  'taxId',
])

/** How long a tab just given the script is waited for to report its fields. */
const reportWaitMs = 1500

/** How long the frames that reported may stay the same before a tab's other frames are no longer waited for. */
const steadyMs = 200

export class Filler {
  /** In-memory fallback for recently generated passwords when `storage.session` is not restricted to trusted contexts (Safari). */
  private recentMemory: GeneratedPassword[] = []

  constructor(private readonly d: Deps) {
    d.vault.forgetters.add(() => {
      this.recentMemory = []
    })
  }

  /**
   * Fills. `confirmed` is the person's own pick in the menu after seeing the address (the picker
   * and the look-alike guard), which may fill an item the site doesn't match; otherwise the
   * item must be one the frame's site offers. `strict` is the popup's: a login or a code is not put on an `http` page (`insecure`)
   * without that confirmation either, as a card and an identity never are. `onLoad` is the fill on page load: it puts no hidden
   * custom field on the page either.
   */
  async fill(args: FillArgs, confirmed: boolean, strict = false, onLoad = false): Promise<void> {
    if (args.newPassword !== undefined) await this.fillNewPassword(args)
    else if (args.newUsername !== undefined) await this.fillNewUsername(args)
    else if (args.cardId !== undefined || args.identityId !== undefined)
      await this.fillForm(args, confirmed)
    else if (args.loginId === undefined && args.codeId === undefined)
      throw new BackgroundError('badRequest')
    else {
      const entries = await this.entries(args)
      if (args.loginId !== undefined)
        await this.fillLogin(args, args.loginId, entries, confirmed, strict, onLoad)
      if (args.codeId !== undefined)
        await this.fillCode(args, args.codeId, entries, confirmed, strict)
    }
    await this.d.autoLock.used()
  }

  /** The frames to fill: the one named, or every frame of the tab that reported fields. */
  private async entries(args: FillArgs): Promise<Entry[]> {
    const { tabs } = this.d
    if (args.fieldId !== undefined) {
      const frameId = args.frameId ?? 0
      const frame = (await tabs.get(args.tabId)).frames[frameId]
      if (frame === undefined) throw new BackgroundError('unknownField')
      // A field of a document that is gone (the page reloaded) is not one to fill. A frame that only didn't answer in time (a busy
      // page) keeps what it reported: the fill goes on, and fails by itself if the script is not there
      if ((await pingFrame(args.tabId, frameId, frame.documentId)) === 'gone') {
        await tabs.forgetFrame(args.tabId, frameId, frame.documentId)
        throw new BackgroundError('unknownField')
      }
      return [{ frameId, frame }]
    }
    let entries = await this.reported(args.tabId, args.frameId)
    // The frames that went, and must report again before the fill is done
    const expected = new Set<number>()
    // The tab's document may have been replaced since its frames reported (a reload gives the worker no address): the frames that
    // no longer answer are forgotten, and the script goes in again as it does for a tab that never had it. The live ones tell
    // their fields again when it does, and one that merely didn't answer in time keeps what it reported
    if (entries.length > 0) {
      const { gone, unknown } = await checkFrames(
        args.tabId,
        entries.map((entry) => [entry.frameId, entry.frame]),
      )
      if (gone.length > 0 || unknown.length > 0) {
        for (const [frameId, frame] of gone) {
          expected.add(frameId)
          await tabs.forgetFrame(args.tabId, frameId, frame.documentId)
        }
        entries = []
      }
    }
    if (entries.length === 0) {
      // Without access to all sites, the popup's click is what lets the script in (activeTab)
      try {
        await injectContentScript(args.tabId)
      } catch {
        throw new BackgroundError('noPermission')
      }
      // Until the first frame has reported, or, when frames went, until each of them has or the set stops growing
      let size = -1
      let steady = 0
      for (let waited = 0; waited <= reportWaitMs; waited += 100) {
        entries = await this.reported(args.tabId, args.frameId)
        if (entries.length > 0) {
          if ([...expected].every((id) => entries.some((entry) => entry.frameId === id))) break
          steady = entries.length === size ? steady + 100 : 0
          size = entries.length
          if (steady >= steadyMs) break
        }
        await sleep(100)
      }
    }
    // A confirmation was for the address the popup showed: a frame that went elsewhere since is not filled
    if (
      args.shownOrigin !== undefined &&
      entries.some((e) => originOf(e.frame.address) !== args.shownOrigin)
    )
      throw new BackgroundError('moved')
    return entries
  }

  private async reported(tabId: number, frameId?: number): Promise<Entry[]> {
    const state = await this.d.tabs.get(tabId)
    const top = state.frames[0]
    if (top !== undefined) {
      // A tab that went on to another site since its frames reported: they are no longer its
      const current = (await chrome.tabs.get(tabId).catch(() => undefined))?.url
      const now = originOf(current)
      if (now !== null && now !== originOf(top.address)) {
        await this.d.tabs.forgetFrames(tabId)
        return []
      }
    }
    return Object.entries(state.frames)
      .map(([id, frame]) => ({ frameId: Number(id), frame }))
      .filter(
        (entry) =>
          (frameId === undefined || entry.frameId === frameId) && entry.frame.fields.length > 0,
      )
  }

  private async send(
    tabId: number,
    entry: Entry,
    fieldId: string,
    value: string,
    alt?: string[],
  ): Promise<void> {
    const origin = originOf(entry.frame.address)
    if (origin === null) throw new BackgroundError('noMatch')
    const message: ToContent = {
      kind: 'fill',
      fieldId,
      value,
      origin,
      ...(alt === undefined ? {} : { alt }),
    }
    const options =
      entry.frame.documentId === undefined
        ? { frameId: entry.frameId }
        : { frameId: entry.frameId, documentId: entry.frame.documentId }
    let answer: unknown
    try {
      answer = await chrome.tabs.sendMessage(tabId, message, options)
    } catch {
      throw new BackgroundError('failed')
    }
    if (fillRefused(answer)) throw new BackgroundError('failed')
  }

  private field(entry: Entry, fieldId: string | undefined): FieldReport | undefined {
    if (fieldId === undefined) return undefined
    const field = entry.frame.fields.find((f) => f.id === fieldId)
    if (field === undefined) throw new BackgroundError('unknownField')
    return field
  }

  private async fillLogin(
    args: FillArgs,
    loginId: string,
    entries: Entry[],
    confirmed: boolean,
    strict: boolean,
    onLoad: boolean,
  ): Promise<void> {
    const { core } = this.d
    let filled = 0
    let blocked: 'insecure' | undefined
    let secret: Awaited<ReturnType<typeof core.revealLogin>> | undefined
    let custom: CustomValue[] | undefined
    for (const entry of entries) {
      if (entry.frame.address === null) continue
      const offered = (await siteMatch(core, entry.frame.address)).logins.includes(loginId)
      if (!offered && !confirmed) {
        if (args.fieldId !== undefined) throw new BackgroundError('noMatch')
        continue
      }
      if (strict && !confirmed && !entry.frame.address.startsWith('https://')) {
        blocked = 'insecure'
        continue
      }
      // The picker names every login: one whose password a grant hides is never put on a site the person chose (docs/plans/add-spaces.md)
      if (!offered) await refuseHidden(core, loginId)
      const target = this.field(entry, args.fieldId)
      const { username, password } = signInFieldsOf(entry.frame.fields, target)
      if (target?.kind === 'code' || (username === undefined && password === undefined)) continue
      if (!offered) await this.checkFrame(args.tabId, entry)
      secret ??= await core.revealLogin(loginId)
      if (username !== undefined && secret.username !== '')
        await this.send(args.tabId, entry, username.id, secret.username)
      if (password !== undefined) await this.send(args.tabId, entry, password.id, secret.password)
      filled++
      // The login's own fields (a customer number, a memorable word) go where the page names them, only on a site the login is offered
      // for (a pick of the person's on another site gets the username and password alone), and hidden ones only on the popup's fill
      // of the whole form (not on page load, nor into one field the person named)
      if (offered) {
        custom ??= await this.customValues(loginId, args.fieldId === undefined && !onLoad)
        await this.sendCustom(args.tabId, entry, custom)
      }
      const host = hostOf(entry.frame.address)
      if (!offered && args.remember === true && host !== null)
        await rememberPick(core, host, loginId)
      if (password !== undefined) await this.codeToFollow(args.tabId, loginId, host)
    }
    if (filled === 0) {
      if (blocked !== undefined) throw new BackgroundError(blocked)
      throw new BackgroundError(args.fieldId === undefined ? 'noMatch' : 'unknownField')
    }
  }

  /**
   * The text and, when [withHidden], hidden custom fields of a login that have a value, by name: what the page fields named like
   * them take. A yes-or-no field and a field that follows another item have no page field to fill. Nothing that can't be had stops
   * the fill.
   */
  private async customValues(loginId: string, withHidden: boolean): Promise<CustomValue[]> {
    const { core } = this.d
    try {
      const login = (await core.logins()).find((l) => l.id === loginId)
      const wanted = (login?.fields ?? []).filter(
        (field) =>
          (field.kind === 'text' || (withHidden && field.kind === 'hidden')) && field.hasValue,
      )
      if (wanted.length === 0) return []
      const values = new Map(
        (await core.revealFields({ kind: 'login', id: loginId }, true)).map((v) => [
          v.index,
          v.value,
        ]),
      )
      return wanted.flatMap((field) => {
        const value = values.get(field.index)
        return value === undefined || value === '' || field.name.trim() === ''
          ? []
          : [{ name: field.name, value }]
      })
    } catch {
      return []
    }
  }

  /** Gives a frame the custom fields to put where its page names them; a frame that can't is left as it is. */
  private async sendCustom(tabId: number, entry: Entry, fields: CustomValue[]): Promise<void> {
    if (fields.length === 0) return
    const origin = originOf(entry.frame.address)
    if (origin === null) return
    const message: ToContent = { kind: 'fillCustom', fields, origin }
    const options =
      entry.frame.documentId === undefined
        ? { frameId: entry.frameId }
        : { frameId: entry.frameId, documentId: entry.frame.documentId }
    try {
      await chrome.tabs.sendMessage(tabId, message, options)
    } catch {
      // The page went on: the login is filled all the same
    }
  }

  /** The login has a code and the person wants it offered on the next page: remember that. */
  private async codeToFollow(tabId: number, loginId: string, host: string | null): Promise<void> {
    const { core, tabs, now } = this.d
    if (host === null || !(await core.settings()).codeAfterPassword) return
    const login = (await core.logins()).find((l) => l.id === loginId)
    if (login?.codeId === undefined) return
    await tabs.update(tabId, (state) => {
      state.after = { loginId, host, at: now() }
    })
  }

  private async fillCode(
    args: FillArgs,
    codeId: string,
    entries: Entry[],
    confirmed: boolean,
    strict: boolean,
  ): Promise<void> {
    const { core, now } = this.d
    let blocked: 'insecure' | undefined
    const code = (await core.codes()).find((c) => c.id === codeId)
    if (code === undefined) throw new BackgroundError('failed')
    if (code.onSecurityKey) throw new BackgroundError('securityKey')
    let filled = 0
    let digits: string | undefined
    for (const entry of entries) {
      if (entry.frame.address === null) continue
      const offered = (await siteMatch(core, entry.frame.address)).codes.includes(codeId)
      if (!offered && !confirmed) {
        if (args.fieldId !== undefined) throw new BackgroundError('noMatch')
        continue
      }
      if (strict && !confirmed && !entry.frame.address.startsWith('https://')) {
        blocked = 'insecure'
        continue
      }
      // A field named by the right-click menu takes the code whatever Klavidor thought it was
      const target =
        this.field(entry, args.fieldId) ?? entry.frame.fields.find((f) => f.kind === 'code')
      if (target === undefined) continue
      if (!offered) await this.checkFrame(args.tabId, entry)
      digits ??= (await core.liveCodes([codeId], now()))[0]?.code
      if (digits === undefined) throw new BackgroundError('failed')
      await this.send(args.tabId, entry, target.id, digits)
      filled++
      const host = hostOf(entry.frame.address)
      if (!offered && args.remember === true && host !== null)
        await rememberPick(core, host, codeId)
    }
    if (filled === 0) {
      if (blocked !== undefined) throw new BackgroundError(blocked)
      throw new BackgroundError(args.fieldId === undefined ? 'noMatch' : 'unknownField')
    }
  }

  /**
   * What a fill from the popup of this item would need the person to say yes to, before it is made: the first frame with fields for it
   * that is `http`, is another site than the login's (or looks like one), or, for a card or an identity, is inside the page. Null
   * when some frame would fill as it is (the fill takes that one and leaves the others). Fills nothing.
   */
  async plan(args: FillArgs): Promise<FillPlan['confirm']> {
    const { core } = this.d
    const kind =
      args.cardId !== undefined
        ? 'card'
        : args.identityId !== undefined
          ? 'identity'
          : args.loginId === undefined
            ? 'code'
            : 'login'
    let entries: Entry[]
    try {
      entries = await this.entries(args)
    } catch {
      return null
    }
    // The first frame that would need a yes; a frame that fills as it is makes the question needless (the others are left alone)
    let first: FillPlan['confirm'] | undefined
    for (const entry of entries) {
      const address = entry.frame.address
      const origin = originOf(address)
      if (address === null || origin === null) continue
      const holds = entry.frame.fields.some((field) =>
        kind === 'login'
          ? field.kind === 'username' ||
            field.kind === 'password' ||
            (field.kind === 'newPassword' && field.signIn === true)
          : kind === 'code'
            ? field.kind === 'code'
            : field.kind === kind && field.part !== undefined,
      )
      if (!holds) continue
      const ask = (reason: NonNullable<FillPlan['confirm']>['reason'], lookAlikeOf?: string) => ({
        origin,
        frameId: entry.frameId,
        reason,
        ...(lookAlikeOf === undefined ? {} : { lookAlikeOf }),
      })
      if (kind === 'login' || kind === 'code') {
        const match = await siteMatch(core, address)
        const offered =
          kind === 'login'
            ? match.logins.includes(args.loginId ?? '')
            : match.codes.includes(args.codeId ?? '')
        if (!offered) {
          first ??=
            match.lookAlikeOf === undefined ? ask('site') : ask('lookAlike', match.lookAlikeOf)
          continue
        }
      }
      if (!address.startsWith('https://')) {
        first ??= ask('insecure')
        continue
      }
      if ((kind === 'card' || kind === 'identity') && entry.frameId !== 0) {
        first ??= ask('frame')
        continue
      }
      // This frame fills as it is
      return null
    }
    return first ?? null
  }

  /**
   * A card or an identity (docs/plans/add-items.md, decision 1). Neither belongs to a website, so the frame is what is checked:
   * it fills by itself only in the tab's top frame over https. Any other frame (a payment provider's iframe) and any http page
   * fills only after the person confirmed it in the menu (`confirmed`), which showed them the frame's own address; the popup
   * and the right-click menu can't confirm, and are told so. Only one block of a frame is filled: the named field's, else the one
   * the person is in, else the first.
   */
  private async fillForm(args: FillArgs, confirmed: boolean): Promise<void> {
    const { core } = this.d
    const cardId = args.cardId
    const identityId = args.identityId
    const kind = cardId !== undefined ? 'card' : 'identity'
    const entries = await this.entries(args)
    let item: CardFull | IdentityFull | undefined
    let filled = 0
    let blocked: 'confirm' | 'insecure' | undefined
    for (const entry of entries) {
      const address = entry.frame.address
      if (address === null) continue
      const target = this.field(entry, args.fieldId)
      const ofKind = entry.frame.fields.filter(
        (field) => field.kind === kind && field.part !== undefined,
      )
      // One block: the field named's, else the one the person is in, else the first (never every block of the frame)
      const block =
        target?.group ?? (ofKind.find((field) => field.focus === true) ?? ofKind[0])?.group
      // A card's PIN and a document's number are filled only into the field the person named: a block fill never reaches them
      const fields = ofKind.filter(
        (field) =>
          field.group === block &&
          (args.fieldId === field.id || field.part === undefined || !guardedParts.has(field.part)),
      )
      if (fields.length === 0) continue
      const secure = address.startsWith('https://')
      if (!confirmed && !(entry.frameId === 0 && secure)) {
        blocked ??= secure ? 'confirm' : 'insecure'
        continue
      }
      // A frame the page embeds is drawn by the page, which may fade or cover it: the top frame says it is in plain view
      if (confirmed && entry.frameId !== 0 && !(await this.topSees(args.tabId, entry)))
        throw new BackgroundError('unverified')
      if (item === undefined && cardId !== undefined) item = await core.revealCard(cardId)
      if (item === undefined && identityId !== undefined)
        item = await core.revealIdentity(identityId)
      if (item === undefined) throw new BackgroundError('badRequest')
      const values = formValues(
        kind === 'card' ? { card: item as CardFull } : { identity: item as IdentityFull },
        fields.flatMap((field) =>
          field.part === undefined
            ? []
            : [
                {
                  id: field.id,
                  part: field.part,
                  ...(field.rules === undefined ? {} : { rules: field.rules }),
                },
              ],
        ),
      )
      let here = 0
      for (const { fieldId, value, alt } of values) {
        try {
          await this.send(args.tabId, entry, fieldId, value, alt)
          here++
        } catch (error) {
          // A field that went away or has no such option: the others still fill
          if (!(error instanceof BackgroundError) || error.code !== 'failed') throw error
        }
      }
      filled += here
    }
    if (filled === 0) {
      if (blocked !== undefined) throw new BackgroundError(blocked)
      throw new BackgroundError(args.fieldId === undefined ? 'noMatch' : 'unknownField')
    }
  }

  /** Whether the tab's top frame draws the frame of [entry] in plain view; false when it can't be asked. */
  private async topSees(tabId: number, entry: Entry): Promise<boolean> {
    const { frameId } = entry
    const origin = originOf(entry.frame.address)
    if (origin === null) return false
    // When webNavigation is granted, verify the target frame is a direct child of the top frame
    // (a nested frame-inside-a-frame cannot be verified by the top document alone)
    try {
      if (
        typeof chrome.webNavigation?.getAllFrames === 'function' &&
        (await chrome.permissions.contains({ permissions: ['webNavigation'] }))
      ) {
        const frames = await chrome.webNavigation.getAllFrames({ tabId })
        if (frames !== null && frames !== undefined) {
          const found = frames.find((frame) => frame.frameId === frameId)
          if (found === undefined || found.parentFrameId !== 0) return false
          const liveOrigin = originOf(found.url)
          if (liveOrigin !== null && liveOrigin !== origin) return false
        }
      }
    } catch {
      // Proceed with top-frame visibility check when webNavigation is unavailable
    }
    const token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('')
    const top = (message: ToContent) => chrome.tabs.sendMessage(tabId, message, { frameId: 0 })
    try {
      // Which iframe it is: the top frame says the token to those of this origin, the frame says which number reached it
      await top({ kind: 'challengeFrames', origin, token })
      const said = await chrome.tabs.sendMessage(
        tabId,
        { kind: 'frameIndex', token } satisfies ToContent,
        entry.frame.documentId === undefined
          ? { frameId }
          : { frameId, documentId: entry.frame.documentId },
      )
      const at = (said as { at?: unknown } | undefined)?.at
      if (typeof at !== 'number') return false
      const answer = await top({ kind: 'frameVisible', origin, token, at })
      return (answer as { ok?: unknown } | undefined)?.ok === true
    } catch {
      return false
    }
  }

  /**
   * A frame inside the page can't see what the page draws over it, or how faded it is. An item the person picked that the frame's
   * site isn't offered goes into one only when the top frame says it is in plain view.
   */
  private async checkFrame(tabId: number, entry: Entry): Promise<void> {
    if (entry.frameId !== 0 && !(await this.topSees(tabId, entry)))
      throw new BackgroundError('unverified')
  }

  /** A suggested password: kept under Recently generated first, then in the field and its confirmation. */
  private async fillNewPassword(args: FillArgs): Promise<void> {
    const { now } = this.d
    const entries = await this.entries(args)
    const entry = entries[0]
    const value = args.newPassword
    if (entry === undefined || value === undefined || args.fieldId === undefined)
      throw new BackgroundError('unknownField')
    const target = this.field(entry, args.fieldId)!
    const fields =
      target.kind === 'newPassword'
        ? entry.frame.fields.filter((f) => f.kind === 'newPassword')
        : [target]
    await this.addRecent({
      value,
      at: now(),
      site: websiteOf(entry.frame.address ?? '') ?? undefined,
    })
    for (const field of fields) await this.send(args.tabId, entry, field.id, value)
  }

  /**
   * A generated username or alias: kept under Recently generated first (an alias already is, with its service), then in the field. Only
   * a username field takes one, so a menu can't put an address into a password field.
   */
  private async fillNewUsername(args: FillArgs): Promise<void> {
    const { now } = this.d
    const entry = (await this.entries(args))[0]
    const value = args.newUsername
    if (entry === undefined || value === undefined || args.fieldId === undefined)
      throw new BackgroundError('unknownField')
    const target = this.field(entry, args.fieldId)!
    if (target.kind !== 'username') throw new BackgroundError('unknownField')
    const site = websiteOf(entry.frame.address ?? '')
    await this.addRecent({ value, at: now(), kind: 'username', ...(site === null ? {} : { site }) })
    await this.send(args.tabId, entry, target.id, value)
  }

  /** Recently generated: sealed in the vault where the core can, else in trusted session storage (or memory on Safari). */
  async addRecent(password: GeneratedPassword): Promise<void> {
    const { core, vault } = this.d
    if (core.addRecentPassword !== undefined) return core.addRecentPassword(password)
    if (!vault.sessionTrusted) {
      this.recentMemory = [password, ...this.recentMemory].slice(0, 50)
      return
    }
    const stored = (await chrome.storage.session.get(recentKey))[recentKey]
    const list = Array.isArray(stored) ? stored : []
    await chrome.storage.session.set({ [recentKey]: [password, ...list].slice(0, 50) })
  }

  /** Recently generated passwords held outside the core (when core lacks `recentPasswords`). */
  async recentFallback(): Promise<GeneratedPassword[]> {
    if (!this.d.vault.sessionTrusted) return [...this.recentMemory]
    const stored = (await chrome.storage.session.get(recentKey))[recentKey]
    return Array.isArray(stored) ? (stored as GeneratedPassword[]) : []
  }

  /** Removes a saved password from the non-core recent list. */
  async forgetRecentFallback(password: string): Promise<void> {
    if (!this.d.vault.sessionTrusted) {
      this.recentMemory = this.recentMemory.filter(
        (p) => p.kind === 'username' || p.value !== password,
      )
      return
    }
    const stored = (await chrome.storage.session.get(recentKey))[recentKey]
    if (!Array.isArray(stored)) return
    const kept = (stored as GeneratedPassword[]).filter(
      (p) => p.kind === 'username' || p.value !== password,
    )
    await chrome.storage.session.set({ [recentKey]: kept })
  }
}

export const recentKey = 'kemlock_recent'
