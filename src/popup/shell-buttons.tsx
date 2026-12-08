// The popup's ways out to more room (docs/plans/add-browser-shell.md): the vault in a tab of its own, from the header, and there and in
// the side panel (Chrome, Edge) or sidebar (Firefox) from Settings. None shows in a tab or a panel, which already are one.
import { Button, Group, IconButton, Section } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import { isFull, openInTab, useSidePanel } from './surface'

/** The header's "Open in a tab". */
export function OpenInTabButton() {
  if (isFull()) return null
  return <IconButton icon="expand" label={t('shell_openTab')} onClick={openInTab} />
}

/** Settings › Vault window: the tab, and the panel where the browser has one. */
export function WindowSection() {
  const panel = useSidePanel()
  if (isFull()) return null
  return (
    <Section title={t('shell_sectionWindow')}>
      <Group pad>
        <p class="shell-note">{t('shell_windowNote')}</p>
        <div class="actions start">
          <Button icon="expand" onClick={openInTab}>
            {t('shell_openTab')}
          </Button>
          {panel.available && (
            <Button icon="panel" onClick={panel.open}>
              {t('shell_openPanel')}
            </Button>
          )}
        </div>
      </Group>
    </Section>
  )
}
