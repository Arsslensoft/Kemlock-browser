// The core as `CoreApi`: the Dart module (core/, compiled with dart2wasm) answers one method name and a JSON array of
// arguments with one JSON envelope, and this turns each `CoreApi` method into that call. No failure crosses as anything
// but a `KemlockError` whose message is one short code word, which is how the pages read it.
import type { CoreApi } from '../../shared/api'

/** What the Dart module registers as `globalThis.kemlockCore` (core/lib/src/js/bridge.dart). */
export interface CoreBridge {
  /** Takes the host object (callbacks, the session key, the data files) and answers an envelope. */
  init(host: object): Promise<string>
  /** Calls a `CoreApi` method with its arguments as JSON text, and answers an envelope. */
  call(method: string, argsJson: string): Promise<string>
}

/** An error of the core. `message` is a code word: `locked`, `noVault`, `duplicate`, `notAnOtpauth`, … */
export class KemlockError extends Error {
  constructor(code: string, detail?: string) {
    super(code)
    this.name = 'KemlockError'
    this.detail = detail
  }

  /** The Dart side's own words, for the log. */
  readonly detail: string | undefined
}

type Envelope =
  { ok: true; value: unknown } | { ok: false; error: { code?: unknown; message?: unknown } }

/** The value an envelope holds, or the `KemlockError` it says. */
export function open(text: string): unknown {
  let envelope: Envelope
  try {
    envelope = JSON.parse(text) as Envelope
  } catch {
    throw new KemlockError('failed', 'the core answered something that is not JSON')
  }
  if (envelope.ok === true) return envelope.value
  const error = envelope.ok === false ? envelope.error : undefined
  const code = typeof error?.code === 'string' && /^\w+$/.test(error.code) ? error.code : 'failed'
  throw new KemlockError(code, typeof error?.message === 'string' ? error.message : undefined)
}

/** Every method of `CoreApi` the Dart side answers, by name. */
export const methods = [
  'state',
  'createVault',
  'unlock',
  'lock',
  'removeVault',
  'exportSession',
  'restoreSession',
  'setSessionKey',
  'codes',
  'liveCodes',
  'nextHotp',
  'logins',
  'revealLogin',
  'saveLogin',
  'deleteLogin',
  'backupCodes',
  'useBackupCode',
  'addCode',
  'previewCode',
  'readQr',
  'linkCode',
  'match',
  'generate',
  'syncStatus',
  'signInKemlock',
  'forgetServerIdentity',
  'signInKemlockSso',
  'signInKemlockPasskey',
  'signInWebdav',
  'answerStep',
  'cancelSignIn',
  'syncNow',
  'takeRenamedIds',
  'confirmRemovals',
  'acceptRestored',
  'heldItems',
  'keepHeld',
  'deleteHeld',
  'keepRemovals',
  'restartSyncFile',
  'signOut',
  'settings',
  'saveSettings',
  'recentPasswords',
  'addRecentPassword',
  'rememberPick',
  'picks',
  'pickedHosts',
  'forgetPick',
  'siteExclusions',
  'setSiteExclusion',
  'checkServer',
  // Added by unlock
  'passkeyUnlockInfo',
  'passkeyUnlockPrepare',
  'addPasskeyUnlock',
  'renamePasskeyUnlock',
  'removePasskeyUnlock',
  'unlockWithPasskey',
  // Added by spaces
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
  'hiddenLoginIds',
  'joinDavSpace',
  'leaveDavSpace',
  'syncSpaces',
  'spaceReplaceKeys',
  'moveDavSpace',
  'closeDavCopy',
  'mergeDavSpace',
  'deleteDavFile',
  // End of added by spaces
  // Added by sends
  'sendsList',
  'sendsGet',
  'sendsLink',
  'sendsQr',
  'sendsStageFile',
  'sendsMake',
  'sendsUpdate',
  'sendsDelete',
  'sendsOpen',
  'sendsDownload',
  'sendsReadFile',
  'sendsReceivedText',
  'sendsClose',
  // The username generator (src/shared/username-api.ts)
  'usernameSettings',
  'saveUsernameSettings',
  'generateUsername',
  // Keys, contacts and the PGP tools (src/shared/keys-api.ts)
  'keys',
  'keyPublic',
  'exportKey',
  'saveKey',
  'deleteKey',
  'generateKey',
  'previewKey',
  'importKey',
  'contacts',
  'previewContacts',
  'addContacts',
  'saveContact',
  'contactPublic',
  'deleteContact',
  'pgpEncrypt',
  'pgpDecrypt',
  'pgpSign',
  'pgpVerify',
  'sshSign',
  'sshVerify',
  // Added by tools: docs/plans/add-vault-tools.md
  'tags',
  'setTags',
  'renameTag',
  'deleteTag',
  'setPinned',
  'reorderCodes',
  'reorderLogins',
  'backupDetail',
  'parseBackupCodes',
  'addBackupService',
  'editBackupService',
  'addBackupCodes',
  'setBackupCodeUsed',
  'removeBackupCode',
  'deleteBackupService',
  'backupCoverage',
  'setNoBackupCodes',
  'duplicates',
  'duplicateReview',
  'duplicateMerge',
  'duplicateDismiss',
  'duplicateRestore',
  'duplicateUndo',
  'duplicateMatching',
  'setDuplicateMatching',
  'breaches',
  'dismissBreach',
  // End of added by tools
  // Added by reports: src/shared/reports-api.ts
  'securityReport',
  'openFindings',
  'dismissFinding',
  'restoreFinding',
  'switchToHttps',
  'reportSettings',
  'saveReportSettings',
  'decideLeakCheck',
  'checkNow',
  'passwordStrength',
  'spaceReportSpaces',
  'spaceReport',
  'setCriticalSite',
  'resetCriticalSites',
  'requestPasswordChange',
  // End of added by reports
  // The browser shell's: src/shared/ui-api.ts
  'changePassword',
  'makePin',
  'unlockWithPin',
  'updatePasskey',
  // Added by passkeys
  'passkeys',
  'deletePasskey',
  'checkPasskeyRp',
  'findPasskeys',
  'createPasskey',
  'signPasskey',
  // Added by transfer
  'transferOpen',
  'transferOpenQr',
  'transferPreview',
  'transferPreviewKit',
  'transferPlan',
  'transferApply',
  'transferCancel',
  'transferExportInfo',
  'transferExport',
  'transferExportQr',
  'account',
  'liveUpgrade',
  // Notes, cards and identities
  'notes',
  'revealNote',
  'saveNote',
  'deleteNote',
  'cards',
  'revealCard',
  'saveCard',
  'deleteCard',
  'identities',
  'revealIdentity',
  'saveIdentity',
  'deleteIdentity',
  // Added by item format: custom fields, links, files
  'customFieldDefs',
  'revealField',
  'revealFields',
  'linkedItems',
  'linkCandidates',
  'setLinks',
  'itemHistory',
  'revealHistoryValue',
  'restoreHistory',
  'saveCode',
  'deleteCode',
  'saveBackupCodes',
  'files',
  'revealFile',
  'deleteFile',
  'saveFile',
  'stageItemFile',
  'releaseStaged',
  'addAttachments',
  'removeAttachment',
  'openItemFile',
  'readOpened',
  'closeOpened',
  // The Trash (src/shared/trash-api.ts)
  'trash',
  'restoreFromTrash',
  'deleteFromTrash',
  'emptyTrash',
] as const satisfies readonly (keyof CoreApi)[]

/** The methods that answer nothing: the Dart side's `null` is `undefined` here. */
const answersNothing = new Set<string>([
  'createVault',
  'lock',
  'removeVault',
  'deleteLogin',
  'linkCode',
  'keepHeld',
  'deleteHeld',
  'restartSyncFile',
  'addRecentPassword',
  'rememberPick',
  'forgetPick',
  'setSiteExclusion',
  'forgetServerIdentity',
  'spaceRestoreAccept',
  'spaceKeepReturned',
  'spaceTrust',
  'spaceAnswer',
  'spaceLeave',
  'spaceInvite',
  'spaceResend',
  'spaceConfirm',
  'spaceRole',
  'spaceRemove',
  'spaceGrant',
  'spaceKeepHeld',
  'spaceDeleteHeld',
  'leaveDavSpace',
  'moveDavSpace',
  'closeDavCopy',
  'mergeDavSpace',
  'deleteDavFile',
  'sendsClose',
  'deleteKey',
  'deleteContact',
  // Added by tools
  'setPinned',
  'reorderCodes',
  'reorderLogins',
  'deleteBackupService',
  'setNoBackupCodes',
  'duplicateRestore',
  'dismissBreach',
  // End of added by tools
  'dismissFinding',
  'restoreFinding',
  'deletePasskey',
  'transferCancel',
  'deleteNote',
  'deleteCode',
  'deleteCard',
  'deleteIdentity',
  // Added by item format
  'restoreHistory',
  'deleteFile',
  'releaseStaged',
  'closeOpened',
])

/** `CoreApi` over [bridge]. */
export function adaptCore(bridge: CoreBridge): CoreApi {
  const call = async (method: string, args: unknown[]): Promise<unknown> => {
    // JSON turns an argument that is `undefined` into null, which is what the Dart side reads as "none"
    const value = open(await bridge.call(method, JSON.stringify(args)))
    return answersNothing.has(method) ? undefined : value
  }
  const api: Record<string, (...args: unknown[]) => Promise<unknown>> = {}
  for (const method of methods) api[method] = (...args) => call(method, args)
  return api as unknown as CoreApi
}
