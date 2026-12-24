// Settings › Keyboard shortcuts: what the browser has bound for Klavidor's commands (open, fill a login, fill a code, generate a password,
// lock), and the way to the browser's own page where they are changed. Klavidor cannot set a key itself; the browser owns them.
import { Button, Group, Section, useLoad } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import './fill.css'

const commandNames: Record<string, string> = {
  _execute_action: 'cmdPopup',
  'fill-login': 'cmdFillLogin',
  'fill-code': 'cmdFillCode',
  'generate-password': 'cmdGeneratePassword',
  'lock-vault': 'cmdLock',
}

type Command = { name: string; shortcut: string }

const listCommands = async (): Promise<Command[]> => {
  const api = chrome.commands
  if (api === undefined || typeof api.getAll !== 'function') return []
  const all = await api.getAll()
  return all
    .filter((each) => each.name !== undefined && commandNames[each.name] !== undefined)
    .map((each) => ({ name: each.name as string, shortcut: each.shortcut ?? '' }))
}

/**
 * The page where the browser lets a person change shortcuts. Firefox and Chrome both have a call for it in recent versions;
 * Chromium browsers without it have the extensions page, which a tab can open. Anything else gets no button, only the text.
 */
const shortcutsPage = (): (() => void) | undefined => {
  const api = chrome.commands as unknown as
    { openShortcutSettings?: () => Promise<void> } | undefined
  if (api !== undefined && typeof api.openShortcutSettings === 'function') {
    return () => void api.openShortcutSettings?.()
  }
  if (chrome.runtime.getURL('').startsWith('chrome-extension://')) {
    return () => void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' })
  }
  return undefined
}

export function ShortcutsSection() {
  const loaded = useLoad(listCommands)
  const commands = loaded.value
  if (commands === undefined || commands.length === 0) return null
  const open = shortcutsPage()
  return (
    <Section title={t('fill_shortcuts_title')}>
      <Group pad>
        {commands.map((command) => (
          <div class="row shortcut-row" key={command.name}>
            <span class="grow">{t(commandNames[command.name] as string)}</span>
            {command.shortcut === '' ? (
              <span class="muted">{t('fill_shortcuts_none')}</span>
            ) : (
              <kbd>{command.shortcut}</kbd>
            )}
          </div>
        ))}
        <p class="muted small">{t('fill_shortcuts_note')}</p>
        {open !== undefined && (
          <div class="actions start">
            <Button onClick={open}>{t('fill_shortcuts_change')}</Button>
          </div>
        )}
      </Group>
    </Section>
  )
}
