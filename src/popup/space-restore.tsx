// A space whose server was restored from an older backup: what accepting the server's copy would change, read before it is
// accepted. Nothing of the space moves until then, and accepting asks for a fingerprint to be compared again. The core takes
// only the copy that was read.
import { useState } from 'preact/hooks'
import type { SpaceRestoreView } from '../shared/spaces-api'
import { Button, Confirm, Group, Notice, useLoad } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import { ask } from './send'
import { spaceError } from './spaces-ui'

export function RestoreReview(props: { id: string; onAccepted: () => void }) {
  const loaded = useLoad<SpaceRestoreView>(async () => {
    try {
      return await ask('spaceRestorePreview', { id: props.id })
    } catch (error) {
      throw new Error(spaceError(error), { cause: error })
    }
  }, [props.id])
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const view = loaded.value

  const accept = async (head: string) => {
    setBusy(true)
    setError(undefined)
    try {
      await ask('spaceRestoreAccept', { id: props.id, head })
      props.onAccepted()
    } catch (failure) {
      setError(spaceError(failure))
      setBusy(false)
      setAsking(false)
      // The server serves another copy by now: it is read again before anything is accepted
      await loaded.reload()
    }
  }

  return (
    <Group pad>
      <h3 class="subtitle">{t('spaces_restored_title')}</h3>
      <p>{t('spaces_restored_body')}</p>
      {loaded.error !== undefined && <Notice kind="error">{loaded.error}</Notice>}
      {error !== undefined && <Notice kind="error">{error}</Notice>}
      {view === undefined && loaded.error === undefined && (
        <p class="muted" role="status">
          {t('popup_loading')}
        </p>
      )}
      {view !== undefined && (
        <>
          {!view.complete && <Notice kind="warn">{t('spaces_restored_incomplete')}</Notice>}
          {view.returning.length > 0 && (
            <p>{t('spaces_restored_returning', view.returning.join(', '))}</p>
          )}
          {view.unchecked !== undefined && view.unchecked.length > 0 && (
            <p>{t('spaces_restored_unchecked', view.unchecked.join(', '))}</p>
          )}
          {view.widened.length > 0 && (
            <p>{t('spaces_restored_widened', view.widened.join(', '))}</p>
          )}
          {view.missing.length > 0 && (
            <p>{t('spaces_restored_missing', view.missing.join(', '))}</p>
          )}
          {view.keysRolledBack && <p>{t('spaces_restored_keys')}</p>}
          {!view.canAccept ? (
            <Notice kind="warn">{t('spaces_restored_notMember')}</Notice>
          ) : asking ? (
            <Confirm
              danger
              title={t('spaces_restored_accept')}
              body={t('spaces_restored_sure')}
              confirmLabel={t('spaces_restored_accept')}
              cancelLabel={t('popup_cancel')}
              busy={busy}
              onCancel={() => setAsking(false)}
              onConfirm={() => void accept(view.head)}
            />
          ) : (
            <div class="actions start">
              <Button kind="primary" onClick={() => setAsking(true)}>
                {t('spaces_restored_accept')}
              </Button>
            </div>
          )}
        </>
      )}
    </Group>
  )
}
