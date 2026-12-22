// The account's second steps: the authenticator app (a secret to type, confirmed by one of its codes) and turning it off, the code
// mailed to an address, the recovery code, and security keys and passkeys (keys-panel.tsx: made in the server's own connector page,
// since an extension page can't ask WebAuthn for the server's relying party). Turning a step on, and any off, takes the fresh proof the
// server asks for: the master password while no second step is on, else a code of one that is. YubiKey OTP and Duo are not offered: the server doesn't support them (a YubiKey works as
// a security key).
import { useState } from 'preact/hooks'
import {
  Badge,
  Button,
  Group,
  Notice,
  Section,
  TextField,
  useLoad,
  useToast,
} from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import { described } from './errors'
import { PasskeysCard, SecurityKeysCard, usePasskeys } from './keys-panel'
import {
  anyStepOn,
  emptyProof,
  groupSecret,
  proofArgs,
  proofGiven,
  proofPlan,
  settleProof,
  startProof,
  type ProofState,
} from './model'
import { ProofField } from './proof'
import { account } from './send'
import { FreshProofField } from './step-proof'
import { useRunner } from './use'

type Flow = 'totp' | 'totpOff' | 'email' | 'recovery' | null

export function SecondStepsPanel() {
  const say = useToast()
  const view = useLoad(async () => described(account('twoStep')))
  const profile = useLoad(async () => described(account('profile')))
  const passkeys = usePasskeys()
  const runner = useRunner()
  const [flow, setFlow] = useState<Flow>(null)
  const [secret, setSecret] = useState<{ secret: string; uri: string } | null>(null)
  const [code, setCode] = useState('')
  const [address, setAddress] = useState('')
  const [mailed, setMailed] = useState(false)
  const [proof, setProof] = useState('')
  const [offProof, setOffProof] = useState<ProofState>(emptyProof)
  // The fresh proof that turning the app or the email step on asks
  const [addProof, setAddProof] = useState<ProofState>(emptyProof)
  const [shown, setShown] = useState<string | null | undefined>(undefined)
  const v = view.value
  // An account with no master password is not offered it as the proof; one that holds a passkey has something to prove with
  const ready = profile.value !== undefined && passkeys.value !== undefined
  const holdsPasskey = (passkeys.value?.length ?? 0) > 0
  // A passwordless account with no second step must add a passkey before turning on a second step (server: add-passkey-first)
  const needsPasskeyFirst =
    ready &&
    v !== undefined &&
    profile.value?.hasPassword === false &&
    !anyStepOn(v) &&
    !holdsPasskey
  const plan = proofPlan(v, {
    hasPassword: profile.value?.hasPassword !== false,
    passwordProof: profile.value?.passwordProof !== false,
    holdsKey: holdsPasskey,
    webauthnProof: profile.value?.webauthnProof !== false,
  })

  // What the add and turn-off flows show and send: a mode the plan has since turned away from falls back to a code
  const adding = settleProof(addProof, plan.password, plan.webauthn)
  const turningOff = settleProof(offProof, false, plan.webauthn)

  const open = (next: Flow) => {
    setFlow(next)
    setSecret(null)
    setCode('')
    setProof('')
    setOffProof(emptyProof)
    setAddProof(startProof(plan.password))
    setMailed(false)
    setShown(undefined)
    runner.clear()
  }
  const proofArg = proof.trim() === '' ? {} : { proof: proof.trim() }
  const done = async (message: string) => {
    open(null)
    say(message)
    await view.reload()
  }

  const beginTotp = () =>
    void runner.run(async () => {
      setSecret(await account('totpBegin'))
    })
  const confirmTotp = () =>
    void runner.run(async () => {
      await account('totpConfirm', { code: code.trim(), ...proofArgs(adding) })
      await done(t('account_steps_totpOn'))
    })
  const totpOff = () =>
    void runner.run(async () => {
      await account('totpOff', proofArgs(turningOff))
      await done(t('account_steps_totpOff'))
    })
  const beginEmail = () =>
    void runner.run(async () => {
      await account('emailBegin', { address: address.trim() })
      setMailed(true)
    })
  const confirmEmail = () =>
    void runner.run(async () => {
      await account('emailConfirm', {
        address: address.trim(),
        code: code.trim(),
        ...proofArgs(adding),
      })
      await done(t('account_steps_emailOn'))
    })
  const emailOff = () =>
    void runner.run(async () => {
      await account('emailOff', proofArgs(turningOff))
      await done(t('account_steps_emailOff'))
    })
  const showRecovery = () =>
    void runner.run(async () => {
      setShown((await account('recoveryCode', proofArg)).code)
    })

  const methodOn = (name: string) => v?.methods.some((m) => m.method === name && m.enabled) === true

  return (
    <Section title={t('account_steps_title')}>
      <p class="lead">{t('account_steps_lead')}</p>
      {view.error !== undefined ? <Notice kind="error">{view.error}</Notice> : null}
      {runner.error !== null ? <Notice kind="error">{runner.error}</Notice> : null}
      {needsPasskeyFirst ? <Notice>{t('account_steps_passkeyFirst')}</Notice> : null}

      <Group>
        <div class="item">
          <div class="grow">
            <div class="row names">
              <span class="strong">{t('account_steps_totp')}</span>
              {methodOn('totp') ? <Badge kind="accent">{t('account_steps_on')}</Badge> : null}
            </div>
            <div class="muted small">{t('account_steps_totpHint')}</div>
          </div>
          {methodOn('totp') ? (
            <Button kind="danger" disabled={runner.busy} onClick={() => open('totpOff')}>
              {t('account_steps_turnOff')}
            </Button>
          ) : (
            <Button
              disabled={runner.busy || v === undefined || !ready || needsPasskeyFirst}
              onClick={() => {
                open('totp')
                beginTotp()
              }}
            >
              {t('account_steps_setUp')}
            </Button>
          )}
        </div>
        <div class="item">
          <div class="grow">
            <div class="row names">
              <span class="strong">{t('account_steps_email')}</span>
              {methodOn('email') ? <Badge kind="accent">{t('account_steps_on')}</Badge> : null}
            </div>
            <div class="muted small">
              {v?.email ? t('account_steps_emailTo', v.email) : t('account_steps_emailHint')}
            </div>
          </div>
          {v?.emailOffered === false ? (
            <span class="muted small">{t('account_steps_noMail')}</span>
          ) : methodOn('email') ? (
            <Button kind="danger" disabled={runner.busy} onClick={() => open('email')}>
              {t('account_steps_turnOff')}
            </Button>
          ) : (
            <Button
              disabled={runner.busy || v === undefined || !ready || needsPasskeyFirst}
              onClick={() => open('email')}
            >
              {t('account_steps_setUp')}
            </Button>
          )}
        </div>
        <div class="item">
          <div class="grow">
            <span class="strong">{t('account_steps_recovery')}</span>
            <div class="muted small">{t('account_steps_recoveryHint')}</div>
          </div>
          <Button disabled={runner.busy || v === undefined} onClick={() => open('recovery')}>
            {t('account_steps_show')}
          </Button>
        </div>
      </Group>
      <Group>
        <SecurityKeysCard
          plan={plan}
          ready={ready}
          needsPasskeyFirst={needsPasskeyFirst}
          onChanged={async () => {
            await view.reload()
          }}
        />
      </Group>
      <Group>
        <PasskeysCard plan={plan} ready={ready} passkeys={passkeys} />
      </Group>
      <p class="muted small">{t('account_steps_unsupported')}</p>

      {flow === 'totpOff' ? (
        <Group pad>
          <p>{t('account_steps_totpOffBody')}</p>
          <FreshProofField
            value={turningOff}
            onChange={setOffProof}
            password={false}
            webauthn={plan.webauthn}
          />
          <div class="actions start">
            <Button
              kind="danger"
              busy={runner.busy}
              disabled={!proofGiven(turningOff)}
              onClick={totpOff}
            >
              {t('account_steps_turnOff')}
            </Button>
            <Button disabled={runner.busy} onClick={() => open(null)}>
              {t('account_cancel')}
            </Button>
          </div>
        </Group>
      ) : null}

      {flow === 'totp' && secret !== null ? (
        <Group pad>
          <p>{t('account_steps_totpHow')}</p>
          <p class="secret mono" aria-label={t('account_steps_secretLabel')}>
            {groupSecret(secret.secret)}
          </p>
          <p class="muted small mono wrap">{secret.uri}</p>
          <form
            class="stack-12"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              if (!runner.busy && code.trim() !== '') confirmTotp()
            }}
          >
            <TextField
              label={t('account_steps_code')}
              value={code}
              onInput={setCode}
              autocomplete="one-time-code"
              mono
            />
            {plan.needed ? (
              <FreshProofField
                value={adding}
                onChange={setAddProof}
                password={plan.password}
                webauthn={plan.webauthn}
              />
            ) : null}
            <div class="actions start">
              <Button
                type="submit"
                kind="primary"
                busy={runner.busy}
                disabled={code.trim() === '' || (plan.needed && !proofGiven(adding))}
              >
                {t('account_steps_confirm')}
              </Button>
              <Button disabled={runner.busy} onClick={() => open(null)}>
                {t('account_cancel')}
              </Button>
            </div>
          </form>
        </Group>
      ) : null}

      {flow === 'email' && v !== undefined ? (
        <Group pad>
          {methodOn('email') ? (
            <>
              <p>{t('account_steps_emailOffBody')}</p>
              <FreshProofField
                value={turningOff}
                onChange={setOffProof}
                password={false}
                webauthn={plan.webauthn}
              />
              <div class="actions start">
                <Button
                  kind="danger"
                  busy={runner.busy}
                  disabled={!proofGiven(turningOff)}
                  onClick={emailOff}
                >
                  {t('account_steps_turnOff')}
                </Button>
                <Button disabled={runner.busy} onClick={() => open(null)}>
                  {t('account_cancel')}
                </Button>
              </div>
            </>
          ) : (
            <form
              class="stack-12"
              noValidate
              onSubmit={(event) => {
                event.preventDefault()
                if (runner.busy) return
                if (mailed) confirmEmail()
                else beginEmail()
              }}
            >
              <TextField
                label={t('account_steps_address')}
                value={address}
                onInput={setAddress}
                hint={t('account_steps_addressHint')}
              />
              {mailed ? (
                <>
                  <p class="muted small" role="status">
                    {t('account_steps_mailed', address.trim())}
                  </p>
                  <TextField
                    label={t('account_steps_code')}
                    value={code}
                    onInput={setCode}
                    autocomplete="one-time-code"
                    mono
                  />
                  {plan.needed ? (
                    <FreshProofField
                      value={adding}
                      onChange={setAddProof}
                      password={plan.password}
                      webauthn={plan.webauthn}
                    />
                  ) : null}
                </>
              ) : null}
              <div class="actions start">
                <Button
                  type="submit"
                  kind="primary"
                  busy={runner.busy}
                  disabled={
                    address.trim() === '' ||
                    (mailed && (code.trim() === '' || (plan.needed && !proofGiven(adding))))
                  }
                >
                  {mailed ? t('account_steps_confirm') : t('account_steps_sendCode')}
                </Button>
                <Button disabled={runner.busy} onClick={() => open(null)}>
                  {t('account_cancel')}
                </Button>
              </div>
            </form>
          )}
        </Group>
      ) : null}

      {flow === 'recovery' && v !== undefined ? (
        <Group pad>
          {shown === undefined ? (
            <>
              <p>{t('account_steps_recoveryBody')}</p>
              {v.recoveryCodes || anyStepOn(v) ? (
                <ProofField value={proof} onInput={setProof} />
              ) : null}
              <div class="actions start">
                <Button
                  kind="primary"
                  busy={runner.busy}
                  disabled={(v.recoveryCodes || anyStepOn(v)) && proof.trim() === ''}
                  onClick={showRecovery}
                >
                  {t('account_steps_show')}
                </Button>
                <Button disabled={runner.busy} onClick={() => open(null)}>
                  {t('account_cancel')}
                </Button>
              </div>
            </>
          ) : shown === null ? (
            <>
              <p>{t('account_steps_recoveryNone')}</p>
              <div class="actions start">
                <Button onClick={() => open(null)}>{t('account_close')}</Button>
              </div>
            </>
          ) : (
            <>
              <p class="secret mono" aria-label={t('account_steps_recoveryLabel')}>
                {groupSecret(shown)}
              </p>
              <Notice kind="warn">{t('account_steps_recoveryKeep')}</Notice>
              <div class="actions start">
                <Button icon="copy" onClick={() => window.print()}>
                  {t('account_recovery_print')}
                </Button>
                <Button onClick={() => open(null)}>{t('account_close')}</Button>
              </div>
            </>
          )}
        </Group>
      ) : null}
    </Section>
  )
}
