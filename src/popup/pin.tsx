// The PIN (docs/plans/add-browser-shell.md): a short code that opens the locked vault for as long as the browser session lasts, set
// and removed in Settings, asked at the lock screen. The background keeps the vault's key wrapped under it in the session's memory
// only, so a browser restart asks for the password, and five wrong tries wipe it. Nothing of the PIN is kept here.
import { useState } from 'preact/hooks'
import type { PinStatus } from '../shared/api'
import {
  Button,
  Group,
  Notice,
  Section,
  TextField,
  useLoad,
  useToast,
} from '../shared/ui/components'
import { errorMessage, t } from '../shared/ui/i18n'
import { pinMaxLength, pinMaxTries, pinMinLength } from '../shared/ui-api'
import { PasswordInput, passwordErrorText } from './shell-settings'
import { ask } from './send'

const validPin = (pin: string): boolean => {
  const length = [...pin].length
  return length >= pinMinLength && length <= pinMaxLength
}

/** The PIN's field: its characters hidden, the number pad where a keyboard has one. */
function PinInput(props: {
  label: string
  value: string
  onInput: (value: string) => void
  autofocus?: boolean
  invalid?: boolean
  hint?: string
}) {
  return (
    <TextField
      class="pin-field"
      label={props.label}
      type="password"
      value={props.value}
      autocomplete="off"
      invalid={props.invalid ?? false}
      {...(props.hint === undefined ? {} : { hint: props.hint })}
      {...(props.autofocus === true ? { autofocus: true } : {})}
      onInput={props.onInput}
    />
  )
}

/** Settings › PIN: set, change or remove it. */
export function PinSection() {
  const say = useToast()
  const status = useLoad<PinStatus>(() => ask('pinStatus'))
  const [open, setOpen] = useState(false)
  const [pin, setPin] = useState('')
  const [again, setAgain] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()

  if (status.value === undefined) return null
  const { available, set } = status.value
  const title = t('shell_sectionPin')
  if (!available) {
    return (
      <Section title={title}>
        <Group pad>
          <p class="shell-note">{t('shell_pinUnavailable')}</p>
        </Group>
      </Section>
    )
  }

  const mismatch = again !== '' && pin !== again
  const ready = validPin(pin) && pin === again && password !== ''

  const close = () => {
    setOpen(false)
    setPin('')
    setAgain('')
    setPassword('')
    setError(undefined)
  }

  const save = async () => {
    if (busy || !ready) return
    setBusy(true)
    setError(undefined)
    try {
      await ask('pinSet', { password, pin })
      close()
      await status.reload()
      say(t(set ? 'shell_pinChanged' : 'shell_pinSaved'))
    } catch (failure) {
      setError(passwordErrorText(failure))
      setPassword('')
    }
    setBusy(false)
  }

  const remove = async () => {
    setBusy(true)
    try {
      await ask('pinRemove')
      await status.reload()
      say(t('shell_pinRemoved'))
    } catch (failure) {
      say(errorMessage(failure))
    }
    setBusy(false)
  }

  return (
    <Section title={title}>
      <Group pad>
        {!open ? (
          <>
            <p class="shell-note">{t(set ? 'shell_pinOn' : 'shell_pinNote')}</p>
            <div class="actions start">
              <Button icon="key" onClick={() => setOpen(true)}>
                {t(set ? 'shell_pinChange' : 'shell_pinSet')}
              </Button>
              {set && (
                <Button kind="ghost" class="danger" busy={busy} onClick={() => void remove()}>
                  {t('shell_pinRemove')}
                </Button>
              )}
            </div>
          </>
        ) : (
          <form
            class="shell-form"
            onSubmit={(event) => {
              event.preventDefault()
              void save()
            }}
          >
            {error !== undefined && <Notice kind="error">{error}</Notice>}
            <PinInput label={t('shell_pinField')} value={pin} onInput={setPin} autofocus />
            <PinInput
              label={t('shell_pinConfirm')}
              value={again}
              onInput={setAgain}
              invalid={mismatch}
              {...(mismatch ? { hint: t('shell_pinMismatch') } : { hint: t('shell_pinLength') })}
            />
            <PasswordInput
              label={t('shell_pinPassword')}
              value={password}
              onInput={setPassword}
              autocomplete="current-password"
              hint={t('shell_pinPasswordHint')}
            />
            <p class="shell-note warn">{t('shell_pinWeak')}</p>
            <div class="actions">
              <Button onClick={close} disabled={busy}>
                {t('popup_cancel')}
              </Button>
              <Button kind="primary" type="submit" busy={busy} disabled={!ready}>
                {t('shell_pinSave')}
              </Button>
            </div>
          </form>
        )}
      </Group>
    </Section>
  )
}

/**
 * The lock screen's PIN: over the password form, only while a PIN is set for this browser session. A wrong try says how many are left,
 * and the fifth says the PIN is gone and the password is needed; a PIN that is gone is not offered again.
 */
export function PinUnlock(props: { onUnlocked: () => void }) {
  const status = useLoad<PinStatus>(() => ask('pinStatus'))
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const [wiped, setWiped] = useState(false)

  if (wiped) {
    return (
      <div class="pin-lock">
        <Notice kind="warn">{t('shell_pinWiped')}</Notice>
      </div>
    )
  }
  if (status.value?.set !== true) return null

  const submit = async () => {
    if (pin === '' || busy) return
    setBusy(true)
    setError(undefined)
    try {
      const result = await ask('pinUnlock', { pin })
      if (result.ok) {
        setPin('')
        props.onUnlocked()
        return
      }
      setPin('')
      if (result.wiped === true) setWiped(true)
      else setError(t('shell_pinWrong', result.left ?? pinMaxTries))
    } catch (failure) {
      setError(errorMessage(failure))
    }
    setBusy(false)
  }

  return (
    <form
      class="pin-lock lock-form"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <PinInput
        label={t('shell_pinUnlockField')}
        value={pin}
        onInput={setPin}
        autofocus
        invalid={error !== undefined}
      />
      {error !== undefined && <Notice kind="error">{error}</Notice>}
      <Button kind="primary" tall type="submit" busy={busy} disabled={pin === ''}>
        {t('shell_pinUnlock')}
      </Button>
      <p class="muted small passkey-or">{t('shell_pinOrPassword')}</p>
    </form>
  )
}
