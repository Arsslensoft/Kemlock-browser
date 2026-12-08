// The browser shell's parts of Settings (docs/plans/add-browser-shell.md): the look (system, light, dark), the auto-lock time with its
// longer choices and the warning of "never", and the vault's password changed in place.
import { useEffect, useState } from 'preact/hooks'
import type { AutoLockMinutes } from '../shared/api'
import { detect } from '../shared/capabilities'
import { readTheme, saveTheme, themes, type Theme } from '../shared/theme'
import {
  Button,
  Group,
  IconButton,
  Notice,
  Section,
  SelectField,
  TextField,
  useToast,
} from '../shared/ui/components'
import { errorMessage, t } from '../shared/ui/i18n'
import { canChange, litBars, longEnough, useScore } from './password-rules'
import { ask } from './send'

/** Every idle time Settings offers, in order, with the words that name it. */
export const lockChoices: readonly { value: AutoLockMinutes; label: string }[] = [
  { value: 1, label: 'popup_lockAfter1' },
  { value: 5, label: 'popup_lockAfter5' },
  { value: 15, label: 'popup_lockAfter15' },
  { value: 60, label: 'popup_lockAfter60' },
  { value: 240, label: 'shell_lockAfter240' },
  { value: 480, label: 'shell_lockAfter480' },
  { value: 0, label: 'shell_lockOnRestart' },
  { value: -1, label: 'shell_lockNever' },
]

/**
 * "Lock after": the times, "when the browser restarts" and "never". Never is asked about first, in words, and then warned of for as
 * long as it stands: it keeps the vault's key on this device.
 */
export function AutoLockChoice(props: {
  value: AutoLockMinutes
  /** `password` comes with "never": it keeps the vault's key on this device, so the password is asked first. */
  onChange: (value: AutoLockMinutes, password?: string) => void
}) {
  const [asking, setAsking] = useState(false)
  const [password, setPassword] = useState('')
  // Where the session can't be kept to the extension's pages (Safari), "never" has nowhere safe to keep the key: it is not offered
  const neverKept = detect().sessionAccessLevel
  return (
    <>
      <SelectField
        label={t('popup_autoLock')}
        value={props.value}
        options={lockChoices
          .filter((choice) => choice.value !== -1 || neverKept || props.value === -1)
          .map((choice) => ({ value: choice.value, label: t(choice.label) }))}
        onChange={(value) => {
          if (value === -1 && props.value !== -1) setAsking(true)
          else props.onChange(value)
        }}
      />
      {props.value === 0 && <p class="shell-note shell-row">{t('shell_restartNote')}</p>}
      {props.value === -1 && (
        <div class="shell-row">
          <Notice kind="warn">{t('shell_neverWarn')}</Notice>
        </div>
      )}
      {asking && (
        <div class="shell-row">
          <form
            class="shell-form"
            onSubmit={(event) => {
              event.preventDefault()
              if (password === '') return
              const typed = password
              setPassword('')
              setAsking(false)
              props.onChange(-1, typed)
            }}
          >
            <Notice kind="warn">
              <strong>{t('shell_neverTitle')}</strong> {t('shell_neverBody')}
            </Notice>
            <PasswordInput
              label={t('shell_neverPassword')}
              value={password}
              onInput={setPassword}
              autocomplete="current-password"
              hint={t('shell_neverPasswordHint')}
              autofocus
            />
            <div class="actions">
              <Button
                onClick={() => {
                  setPassword('')
                  setAsking(false)
                }}
              >
                {t('popup_cancel')}
              </Button>
              <Button kind="primary" type="submit" disabled={password === ''}>
                {t('shell_neverConfirm')}
              </Button>
            </div>
          </form>
        </div>
      )}
    </>
  )
}

/** Settings › Appearance: the system's look, light or dark, for the popup, a tab, the side panel and the menu in pages. */
export function AppearanceSection() {
  const [theme, setTheme] = useState<Theme>('system')
  useEffect(() => {
    let alive = true
    void readTheme().then((read) => alive && setTheme(read))
    return () => {
      alive = false
    }
  }, [])
  return (
    <Section title={t('shell_sectionAppearance')}>
      <Group>
        <SelectField
          label={t('shell_theme')}
          value={theme}
          options={themes.map((value) => ({ value, label: t(`shell_theme_${value}`) }))}
          onChange={(next) => {
            setTheme(next)
            void saveTheme(next)
          }}
        />
      </Group>
    </Section>
  )
}

/** The five bars and the level in words, from the estimator's score. */
export function StrengthMeter(props: { password: string; score: number | undefined }) {
  const lit = litBars(props.password, props.score)
  const level = Math.max(0, Math.min(4, props.score ?? 0))
  return (
    <div class="strength shell-meter">
      <div class={`bars level-${level}`} aria-hidden="true">
        {[0, 1, 2, 3, 4].map((step) => (
          <span key={step} class={step < lit ? 'on' : ''} />
        ))}
      </div>
      <span class={`strength-name level-${level}`} role="status" aria-live="polite">
        {props.password === '' || props.score === undefined ? '' : t(`popup_strength${level}`)}
      </span>
    </div>
  )
}

/** A password field with its own Show button. */
function PasswordInput(props: {
  label: string
  value: string
  onInput: (value: string) => void
  autocomplete: string
  invalid?: boolean
  hint?: string
  autofocus?: boolean
}) {
  const [shown, setShown] = useState(false)
  return (
    <TextField
      label={props.label}
      type={shown ? 'text' : 'password'}
      value={props.value}
      autocomplete={props.autocomplete}
      invalid={props.invalid ?? false}
      {...(props.hint === undefined ? {} : { hint: props.hint })}
      {...(props.autofocus === true ? { autofocus: true } : {})}
      onInput={props.onInput}
      trailing={
        <IconButton
          icon={shown ? 'eyeOff' : 'eye'}
          label={shown ? t('popup_hide') : t('popup_show')}
          pressed={shown}
          onClick={() => setShown(!shown)}
        />
      }
    />
  )
}

export { PasswordInput }

/** The words for a failed change of password, from the code the background answered. */
export function passwordErrorText(failure: unknown): string {
  const code = failure instanceof Error ? failure.message : ''
  if (code === 'wrongPassword') return t('shell_passwordWrong')
  if (code === 'passwordInUse') return t('shell_passwordInUse')
  if (code === 'keyNeeded') return t('shell_passwordKey')
  return errorMessage(failure)
}

/** Settings › Password: the vault's password changed once the current one is typed, with the strength meter. */
export function PasswordSection() {
  const say = useToast()
  const [open, setOpen] = useState(false)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | undefined>()
  const score = useScore(next)
  const mismatch = confirm !== '' && next !== confirm

  const close = () => {
    setOpen(false)
    setCurrent('')
    setNext('')
    setConfirm('')
    setError(undefined)
  }

  const submit = async () => {
    if (busy || current === '' || !canChange(next, confirm, score)) return
    setBusy(true)
    setError(undefined)
    try {
      await ask('changePassword', { current, next })
      close()
      say(t('shell_passwordChanged'))
    } catch (failure) {
      setError(passwordErrorText(failure))
      setCurrent('')
    }
    setBusy(false)
  }

  return (
    <Section title={t('shell_sectionPassword')}>
      <Group pad>
        {!open ? (
          <>
            <p class="shell-note">{t('shell_passwordNote')}</p>
            <div class="actions start">
              <Button icon="key" onClick={() => setOpen(true)}>
                {t('shell_changePassword')}
              </Button>
            </div>
          </>
        ) : (
          <form
            class="shell-form"
            onSubmit={(event) => {
              event.preventDefault()
              void submit()
            }}
          >
            {error !== undefined && <Notice kind="error">{error}</Notice>}
            <PasswordInput
              label={t('shell_currentPassword')}
              value={current}
              onInput={setCurrent}
              autocomplete="current-password"
              autofocus
            />
            <PasswordInput
              label={t('shell_newPassword')}
              value={next}
              onInput={setNext}
              autocomplete="new-password"
              hint={longEnough(next) ? undefined : t('shell_passwordLength')}
            />
            <StrengthMeter password={next} score={score} />
            <PasswordInput
              label={t('shell_confirmPassword')}
              value={confirm}
              onInput={setConfirm}
              autocomplete="new-password"
              invalid={mismatch}
              {...(mismatch ? { hint: t('shell_passwordMismatch') } : {})}
            />
            <p class="shell-note">{t('shell_passwordKeep')}</p>
            <div class="actions">
              <Button onClick={close} disabled={busy}>
                {t('popup_cancel')}
              </Button>
              <Button
                kind="primary"
                type="submit"
                busy={busy}
                disabled={current === '' || !canChange(next, confirm, score)}
              >
                {t('shell_changePassword')}
              </Button>
            </div>
          </form>
        )}
      </Group>
    </Section>
  )
}
