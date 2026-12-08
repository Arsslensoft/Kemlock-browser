// The fresh proof the server asks for when the account has a second step on: a code (mailed, from the authenticator app, or the
// recovery code), or the master password, which the core turns into a fresh OPAQUE login right before the request. The password is the
// way when no code can be had (a server that can't mail, a security key as the only step).
import { Button, TextField } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import type { ProofState } from './model'
import { ProofField } from './proof'

export function FreshProofField(props: {
  value: ProofState
  onChange: (value: ProofState) => void
}) {
  const { value, onChange } = props
  return value.mode === 'code' ? (
    <div class="stack-12">
      <ProofField value={value.code} onInput={(code) => onChange({ ...value, code })} />
      <div class="actions start">
        <Button onClick={() => onChange({ ...value, mode: 'password' })}>
          {t('account_proof_usePassword')}
        </Button>
      </div>
    </div>
  ) : (
    <div class="stack-12">
      <TextField
        label={t('account_proof_password')}
        type="password"
        value={value.password}
        onInput={(password) => onChange({ ...value, password })}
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
