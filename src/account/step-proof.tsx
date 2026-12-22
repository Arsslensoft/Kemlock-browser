// The fresh proof the server asks for when an account adds a sign-in method or a second step, removes a passkey, or takes a second step off:
// a code (mailed, from the authenticator app, or the recovery code), the master password (which the core turns into a fresh OPAQUE login
// right before the request), or a WebAuthn assertion from a passkey or security key of the account (asked via the server's connector page).
// The password proves only while no second step is on (the server refuses it beside one, and spends nothing on the refusal).
import { Button, TextField } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import type { ProofState } from './model'
import { ProofField } from './proof'

export function FreshProofField(props: {
  value: ProofState
  onChange: (value: ProofState) => void
  /** The master password may be the proof: no second step is on, and the account has one. */
  password: boolean
  /** A passkey or security key of the account may be the proof: the account holds one and this browser can ask it. */
  webauthn?: boolean
}) {
  const { value, onChange, password, webauthn = false } = props
  if (webauthn && value.mode === 'webauthn') {
    return (
      <div class="stack-12">
        <p class="muted small">{t('account_proof_keyHint')}</p>
        <div class="actions start">
          <Button onClick={() => onChange({ ...value, mode: 'code' })}>
            {t('account_proof_useCode')}
          </Button>
          {password ? (
            <Button onClick={() => onChange({ ...value, mode: 'password' })}>
              {t('account_proof_usePassword')}
            </Button>
          ) : null}
        </div>
      </div>
    )
  }
  return !password || value.mode === 'code' ? (
    <div class="stack-12">
      <ProofField value={value.code} onInput={(code) => onChange({ ...value, code })} />
      {password || webauthn ? (
        <div class="actions start">
          {password ? (
            <Button onClick={() => onChange({ ...value, mode: 'password' })}>
              {t('account_proof_usePassword')}
            </Button>
          ) : null}
          {webauthn ? (
            <Button onClick={() => onChange({ ...value, mode: 'webauthn' })}>
              {t('account_proof_useKey')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  ) : (
    <div class="stack-12">
      <TextField
        label={t('account_proof_password')}
        type="password"
        value={value.password}
        onInput={(typed) => onChange({ ...value, password: typed })}
        autocomplete="current-password"
        hint={t('account_proof_passwordHint')}
      />
      <div class="actions start">
        <Button onClick={() => onChange({ ...value, mode: 'code' })}>
          {t('account_proof_useCode')}
        </Button>
        {webauthn ? (
          <Button onClick={() => onChange({ ...value, mode: 'webauthn' })}>
            {t('account_proof_useKey')}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
