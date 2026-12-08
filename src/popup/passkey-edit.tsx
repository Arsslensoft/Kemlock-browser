// Editing a passkey's own name and note (docs/plans/add-passkeys.md, as the phone's sheet does). Its tags have their own editor on the
// page; its key, site and account are never changed. Custom fields are not offered: the shared item format has none for a passkey.
import { useState } from 'preact/hooks'
import type { PasskeyView } from '../shared/passkeys'
import { Button, Group, Notice, TextField, useToast } from '../shared/ui/components'
import { errorMessage, t } from '../shared/ui/i18n'
import { ask } from './send'

export function PasskeyEdit(props: {
  passkey: PasskeyView
  onCancel: () => void
  /** Saved: the page lists the passkey again. */
  onSaved: () => void
}) {
  const say = useToast()
  const [label, setLabel] = useState(props.passkey.label ?? '')
  const [note, setNote] = useState(props.passkey.note ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()

  const save = async () => {
    if (busy) return
    setBusy(true)
    setError(undefined)
    try {
      // What was emptied is sent empty, which takes it away; the core keeps what is left out
      await ask('updatePasskey', { id: props.passkey.id, label: label.trim(), note })
      say(t('shell_passkeySaved'))
      props.onSaved()
    } catch (failure) {
      setError(errorMessage(failure))
      setBusy(false)
    }
  }

  return (
    <form
      class="shell-form"
      aria-label={t('shell_passkeyEditTitle')}
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      {error !== undefined && <Notice kind="error">{error}</Notice>}
      <Group pad>
        <TextField
          label={t('shell_passkeyLabel')}
          value={label}
          hint={t('shell_passkeyLabelHint')}
          onInput={setLabel}
          autofocus
        />
        <TextField label={t('shell_passkeyNote')} value={note} multiline onInput={setNote} />
      </Group>
      <div class="actions">
        <Button onClick={props.onCancel} disabled={busy}>
          {t('popup_cancel')}
        </Button>
        <Button kind="primary" type="submit" busy={busy}>
          {t('shell_passkeySave')}
        </Button>
      </div>
    </form>
  )
}
