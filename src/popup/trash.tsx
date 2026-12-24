// The Trash (docs/trash.md in Klavidor-core): what was deleted in the last 30 days, with its kind, the day it was deleted and the day it
// goes for good. Restore puts an item back; Delete for good and Empty Trash ask first, as deleting always did. The page lists names and
// dates only: nothing secret about an item is shown from the Trash, and an item of a shared space that this account may not change can
// be neither restored nor deleted, which the page says.
import { useState } from 'preact/hooks'
import type { TrashEntry as TrashItem } from '../shared/trash-api'
import { Button, Confirm, Notice, PageHeader, useLoad, useToast } from '../shared/ui/components'
import { errorMessage, formatDate, t, tCount } from '../shared/ui/i18n'
import { Icon } from '../shared/ui/icons'
import type { Vault } from './data'
import { ask } from './send'

/** The Trash's way in from Home. */
export function TrashEntry(props: { onOpen: () => void }) {
  return (
    <button type="button" class="link-card hov" onClick={props.onOpen}>
      <Icon name="trash" size={16} weight={2} />
      <span class="grow lines">
        <span class="name">{t('trash_title')}</span>
        <span class="label">{t('trash_entrySub')}</span>
      </span>
      <Icon name="chevron" size={16} weight={2} />
    </button>
  )
}

/** What is left of an item's 30 days: "12 days left", "1 day left", or that it goes today. */
export const daysLeftText = (days: number): string =>
  days <= 0 ? t('trash_today') : tCount('trash_daysLeft', days)

/** An item's name in the list; a name that is empty is "Untitled". */
const nameOf = (item: TrashItem): string =>
  item.name.trim() === '' ? t('trash_untitled') : item.name

export function TrashPage(props: { vault: Vault; onBack: () => void }) {
  const say = useToast()
  const found = useLoad(() => ask('trash'))
  const [asking, setAsking] = useState<TrashItem | 'all' | undefined>()
  const [busy, setBusy] = useState(false)
  const items = found.value

  /** Runs a change of the Trash, then shows the Trash and the vault as they are. */
  const change = async (run: () => Promise<unknown>, done: string) => {
    setBusy(true)
    try {
      await run()
      say(done)
    } catch (error) {
      say(errorMessage(error))
    } finally {
      setBusy(false)
      setAsking(undefined)
    }
    await Promise.all([found.reload(), props.vault.reload()])
  }
  const restore = (item: TrashItem) =>
    change(() => ask('restoreFromTrash', { ids: [item.id] }), t('trash_restored'))
  const remove = (item: TrashItem) =>
    change(() => ask('deleteFromTrash', { ids: [item.id] }), t('trash_deletedForGood'))
  const empty = () => change(() => ask('emptyTrash'), t('trash_emptied'))

  return (
    <div class="screen">
      <PageHeader title={t('trash_title')} onBack={props.onBack} backLabel={t('popup_back')} />
      <div class="body">
        <p class="note-text">{t('trash_note')}</p>
        {found.error !== undefined && <Notice kind="error">{found.error}</Notice>}
        {items === undefined && found.error === undefined && (
          <p class="muted" role="status">
            {t('popup_loading')}
          </p>
        )}
        {items !== undefined && items.length === 0 && (
          <div class="empty-state" role="status">
            <p class="name">{t('trash_emptyTitle')}</p>
            <p class="muted">{t('trash_emptyBody')}</p>
          </div>
        )}
        {items !== undefined && items.length > 0 && (
          <>
            <div class="actions start">
              <Button kind="danger" icon="trash" disabled={busy} onClick={() => setAsking('all')}>
                {t('trash_emptyAction')}
              </Button>
            </div>
            <ul class="plain stack">
              {items.map((item) => (
                <li key={item.id}>
                  <article class="group pad" aria-label={nameOf(item)}>
                    <div class="lines">
                      <span class="name ellipsis">{nameOf(item)}</span>
                      <span class="label ellipsis">
                        {`${t(`trash_kind_${item.kind}`)} · ${t('trash_deleted', formatDate(item.trashedAt))}`}
                      </span>
                      <span class="label ellipsis">
                        {`${t('trash_gone', formatDate(item.purgeAt))} · ${daysLeftText(item.daysLeft)}`}
                      </span>
                    </div>
                    {!item.canChange && <p class="note-faint">{t('trash_readOnly')}</p>}
                    {item.conflict === true && <p class="note-faint">{t('trash_conflict')}</p>}
                    <div class="actions start">
                      <Button
                        label={t('trash_restoreOf', nameOf(item))}
                        disabled={busy || !item.canChange}
                        onClick={() => {
                          if (item.canChange) void restore(item)
                        }}
                      >
                        {t('trash_restore')}
                      </Button>
                      <Button
                        kind="danger"
                        label={t('trash_deleteForeverOf', nameOf(item))}
                        disabled={busy || !item.canChange}
                        onClick={() => {
                          if (item.canChange) setAsking(item)
                        }}
                      >
                        {t('trash_deleteForever')}
                      </Button>
                    </div>
                  </article>
                </li>
              ))}
            </ul>
          </>
        )}
        {asking === 'all' && (
          <Confirm
            danger
            title={t('trash_emptyConfirmTitle')}
            body={t('trash_emptyConfirmBody')}
            confirmLabel={t('trash_emptyConfirm')}
            cancelLabel={t('popup_cancel')}
            busy={busy}
            onCancel={() => setAsking(undefined)}
            onConfirm={() => void empty()}
          />
        )}
        {asking !== undefined && asking !== 'all' && (
          <Confirm
            danger
            title={t('trash_deleteConfirmTitle')}
            body={t('trash_deleteConfirmBody', nameOf(asking))}
            confirmLabel={t('trash_deleteConfirm')}
            cancelLabel={t('popup_cancel')}
            busy={busy}
            onCancel={() => setAsking(undefined)}
            onConfirm={() => void remove(asking)}
          />
        )}
      </div>
    </div>
  )
}
