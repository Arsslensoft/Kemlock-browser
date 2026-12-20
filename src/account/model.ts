// What the account page works out from what the background answers, with no page in it, so it is tested alone.
import type {
  ApprovalView,
  EmergencyGrant,
  EmergencyState,
  MoveStatus,
  TwoStepView,
} from '../shared/account'

/** Whole days left of a wait, from the grant's due time (the server's RFC 3339 text); 0 when it has passed, null without one. */
export function daysLeft(dueAt: string | null, now: number): number | null {
  if (dueAt === null) return null
  const due = Date.parse(dueAt)
  if (Number.isNaN(due)) return null
  return Math.max(0, Math.ceil((due - now) / 86_400_000))
}

/** How long ago, in the coarsest whole unit that isn't zero, in the names Intl.RelativeTimeFormat takes. */
export function ageOf(seconds: number): {
  unit: 'second' | 'minute' | 'hour' | 'day'
  count: number
} {
  const s = Math.max(0, Math.floor(seconds))
  if (s < 60) return { unit: 'second', count: s }
  if (s < 3600) return { unit: 'minute', count: Math.floor(s / 60) }
  if (s < 86_400) return { unit: 'hour', count: Math.floor(s / 3600) }
  return { unit: 'day', count: Math.floor(s / 86_400) }
}

/** A Recovery Kit piece with its long share in groups of four, for print and for reading aloud (the web vault's `displayPiece`). */
export function displayPiece(text: string): string {
  const parts = text.split('-')
  if (parts.length !== 5) return text
  parts[3] = parts[3].match(/.{1,4}/g)?.join(' ') ?? ''
  return parts.join('-')
}

/** A piece as it is compared: upper case, no spaces. */
export function normalizePiece(text: string): string {
  return text.replace(/\s+/g, '').toUpperCase()
}

/** Whether what was typed is one of the pieces, ignoring case and spaces. */
export function isOneOf(typed: string, pieces: readonly string[]): boolean {
  const wanted = normalizePiece(typed)
  return wanted !== '' && pieces.some((piece) => normalizePiece(piece) === wanted)
}

/** The secret of an authenticator app in groups of four, easier to type from a screen. */
export function groupSecret(secret: string): string {
  return secret
    .replace(/\s+/g, '')
    .replace(/(.{4})/g, '$1 ')
    .trim()
}

/** What the person can do with a grant they made, by its state. */
export function grantorActions(state: EmergencyState): ('confirm' | 'approve' | 'reject')[] {
  switch (state) {
    case 'accepted':
      return ['confirm']
    case 'recovery-initiated':
      return ['approve', 'reject']
    default:
      return []
  }
}

/** What the person can do with a grant that names them, by its state. */
export function contactAction(state: EmergencyState): 'accept' | 'ask' | 'key' | null {
  switch (state) {
    case 'invited':
      return 'accept'
    case 'confirmed':
    case 'rejected':
      return 'ask'
    case 'approved':
      return 'key'
    default:
      return null
  }
}

/** Whether a request may be approved here: the core worked out its words and the server's agree. */
export function canApprove(approval: ApprovalView): boolean {
  return approval.canApprove && approval.agrees && approval.phrase !== null
}

/** Whether a second step is on, so a change needs a fresh proof. */
export function otherStepOn(view: TwoStepView, method: string): boolean {
  return view.methods.some((entry) => entry.enabled && entry.method !== method)
}

/** Whether any second step is on. */
export function anyStepOn(view: TwoStepView): boolean {
  return view.methods.some((entry) => entry.enabled)
}

/**
 * Which fresh proof adding a security key, a passkey, the authenticator app or the email step asks, and removing a passkey. The server
 * always asks one; it lets through only an account with nothing to prove with (no password, no second step, no key or passkey).
 */
export interface ProofPlan {
  /** A proof is asked. */
  needed: boolean
  /** The master password proves it: no second step is on, and the account has a password the core can prove again. Else a code only. */
  password: boolean
}

/** What the plan needs to know of the account besides its second steps. */
export interface ProofAccount {
  /** The account has a master password. */
  hasPassword: boolean
  /** The core can make the password proof (the first protocol, no Secret Key); any other account is asked a code or a key instead. */
  passwordProof: boolean
  /** The account holds a security key or a passkey, so it has something to prove with. */
  holdsKey?: boolean
}

/**
 * The plan for an account whose second steps are [view] (undefined while they load: asked, and not by password). The password is the
 * proof only while no second step is on and the core can make it for this account's protocol; a Secret Key or protocol 2 account
 * gets a code (mailed or from a step) like one with a second step on.
 */
export function proofPlan(view: TwoStepView | undefined, account: ProofAccount): ProofPlan {
  if (view === undefined) return { needed: true, password: false }
  const stepOn = anyStepOn(view)
  return {
    needed: stepOn || account.hasPassword || account.holdsKey === true,
    password: !stepOn && account.hasPassword && account.passwordProof,
  }
}

/** The move's progress as a fraction of its current step, or null when it has no count. */
export function moveFraction(status: MoveStatus): number | null {
  return status.total > 0 ? Math.min(1, status.done / status.total) : null
}

/** The order the move's steps go in, for "step 2 of 5". */
export const moveSteps = ['sync', 'copy', 'files', 'check', 'oldStore'] as const

/** Where a step stands in the order: 1 to 5, or 0 for the end. */
export function moveStepNumber(step: MoveStatus['step']): number {
  if (step === undefined || step === 'done') return 0
  return moveSteps.indexOf(step) + 1
}

/** The grants of a list that wait on the person: a contact to confirm, or a request to answer. */
export function waitingOnMe(grants: { grant: EmergencyGrant }[]): number {
  return grants.filter(
    ({ grant }) => grant.state === 'accepted' || grant.state === 'recovery-initiated',
  ).length
}

/** The shortest master password the server's own pages take (the web vault's `MASTER_PASSWORD_MIN`). */
export const masterPasswordMin = 12

/** Why a new master password is refused before anything is sent. */
export type PasswordProblem = 'short' | 'mismatch' | 'same'

export function passwordProblem(
  current: string,
  next: string,
  again: string,
): PasswordProblem | undefined {
  if ([...next].length < masterPasswordMin) return 'short'
  if (next !== again) return 'mismatch'
  if (next === current) return 'same'
  return undefined
}

const emailShape = /^[^@\s]+@[^@\s]+\.[^@\s]+$/

/** An address the server will take: a full one, however it was cased and spaced. */
export function isEmail(value: string): boolean {
  return emailShape.test(value.trim())
}

/** Whether two addresses are one: the server keys accounts on the trimmed, lower-cased address. */
export function sameEmail(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase()
}

/** Whether what was typed is the account's address: the check that erasing the account is no slip of a finger. */
export function confirmsEmail(typed: string, email: string): boolean {
  return email.trim() !== '' && sameEmail(typed, email)
}

/** The fresh proof as a page holds it: a code, or the master password. */
export interface ProofState {
  mode: 'code' | 'password'
  code: string
  password: string
}

export const emptyProof: ProofState = { mode: 'code', code: '', password: '' }

/** The proof a panel starts with: the master password where that proves it, else a code. */
export function startProof(password: boolean): ProofState {
  return { mode: password ? 'password' : 'code', code: '', password: '' }
}

/**
 * The proof as it is to be shown and sent: the password mode only where the password may prove. A panel opened while the plan was not
 * known (the profile still loading) started in password mode, which would leave nothing to type into once the plan turned to a code.
 */
export function settleProof(proof: ProofState, password: boolean): ProofState {
  return !password && proof.mode === 'password' ? { ...proof, mode: 'code' } : proof
}

/** What a request carries for the proof held: the password, or the trimmed code; nothing while it is blank. */
export function proofArgs(proof: ProofState): { proof?: string; password?: string } {
  if (proof.mode === 'password') return proof.password === '' ? {} : { password: proof.password }
  const code = proof.code.trim()
  return code === '' ? {} : { proof: code }
}

/** Whether a proof was given. */
export function proofGiven(proof: ProofState): boolean {
  return Object.keys(proofArgs(proof)).length > 0
}

/** Whether a method of the account's second steps has a key or more in it, from the key list. */
export function keySlotsLeft(keys: readonly unknown[], max = 5): number {
  return Math.max(0, max - keys.length)
}
