// The manifest's keyboard shortcuts (`commands`): what each does, and how long a shortcut that had to wait for the vault to open stays
// wanted. `_execute_action` (open the popup) is the browser's own and never comes here.

/** What a shortcut asks of the page in front. */
export type CommandAction = 'login' | 'code' | 'newPassword' | 'lock'

export const commandActions: Readonly<Record<string, CommandAction>> = {
  'fill-login': 'login',
  'fill-code': 'code',
  'generate-password': 'newPassword',
  'lock-vault': 'lock',
}

/** A shortcut pressed while the vault was locked goes on after the unlock only if the unlock comes within this time. */
export const commandWaitMs = 2 * 60_000

/** A shortcut waiting for the unlock: which, in which tab, and since when. */
export interface WaitingCommand {
  action: CommandAction
  tabId: number
  at: number
}
