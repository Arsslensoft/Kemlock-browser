// What a sync that found its WebDAV file gone, or put back without its count, asks (the app's MissingFileChoice, in its words):
// wait, and the file is looked for again, or start it again from this browser. The second may bring back what other devices
// deleted, so it asks to be confirmed.
import { useState } from 'preact/hooks'
import { Button, Confirm } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'

export function MissingFileChoice(props: { busy: boolean; onRestart: () => void }) {
  const [waiting, setWaiting] = useState(false)
  const [asking, setAsking] = useState(false)
  if (asking)
    return (
      <Confirm
        title={t('sync_missing_confirmTitle')}
        body={t('sync_missing_confirmBody')}
        confirmLabel={t('sync_missing_confirm')}
        cancelLabel={t('popup_cancel')}
        danger
        busy={props.busy}
        onCancel={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false)
          props.onRestart()
        }}
      />
    )
  return (
    <div class="missing-file">
      <p class="muted small">{t('sync_missing_body')}</p>
      {waiting && (
        <p class="small" role="status">
          {t('sync_missing_waiting')}
        </p>
      )}
      <div class="actions start">
        {/* Waiting is what happens anyway: the next run looks for the file again, which the line says */}
        {!waiting && (
          <Button disabled={props.busy} onClick={() => setWaiting(true)}>
            {t('sync_missing_wait')}
          </Button>
        )}
        <Button kind="danger" busy={props.busy} onClick={() => setAsking(true)}>
          {t('sync_missing_restart')}
        </Button>
      </div>
    </div>
  )
}
