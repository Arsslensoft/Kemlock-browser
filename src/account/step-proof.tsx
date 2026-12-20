// The fresh proof the server asks for when an account adds a sign-in method or a second step, removes a passkey, or takes a second step off:
// a code (mailed, from the authenticator app, or the recovery code), or the master password, which the core turns into a fresh OPAQUE
// login right before the request. The password proves only while no second step is on (the server refuses it beside one, and spends
// nothing on the refusal), so with a step on the field is a code alone; with none on, the password is the way in, a mailed code the other.
import { Button, TextField } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import type { ProofState } from './model'
import { ProofField } from './proof'

export function FreshProofField(props: {
  value: ProofState
  onChange: (value: ProofState) => void
  /** The master password may be the proof: no second step is on, and the account has one. Without it the field is a code alone. */
  password: boolean
}) {
  const { value, onChange, password } = props
  return !password || value.mode === 'code' ? (
    <div class="stack-12">
      <ProofField value={value.code} onInput={(code) => onChange({ ...value, code })} />
      {password ? (
        <div class="actions start">
          <Button onClick={() => onChange({ ...value, mode: 'password' })}>
            {t('account_proof_usePassword')}
          </Button>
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
      </div>
    </div>
  )
}
