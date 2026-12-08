// How the account signs in: the master password, the sign-in address (changed with a link mailed to the new one), and erasing the account.
// Each takes the password again, and a fresh code beside it when a second step is on; the core makes the fresh OPAQUE login and the new
// record (the web vault's `profileModel.ts`, `deleteAccountModel.ts`), so the password goes nowhere but into the key derivation.
import { useState } from 'preact/hooks'
import {
  Button,
  Confirm,
  Group,
  Notice,
  Section,
  Switch,
  TextField,
  useLoad,
  useToast,
} from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import { described } from './errors'
import { confirmsEmail, isEmail, passwordProblem, sameEmail } from './model'
import { ProofField } from './proof'
import { account } from './send'
import { useRunner } from './use'

type Flow = 'password' | 'email' | 'delete' | null

export function SignInPanel() {
  const say = useToast()
  const profile = useLoad(async () => described(account('profile')))
  const runner = useRunner()
  const [flow, setFlow] = useState<Flow>(null)
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [again, setAgain] = useState('')
  const [signOutOthers, setSignOutOthers] = useState(true)
  const [newEmail, setNewEmail] = useState('')
  const [password, setPassword] = useState('')
  const [pasted, setPasted] = useState('')
  const [typed, setTyped] = useState('')
  const [proof, setProof] = useState('')
  const [sure, setSure] = useState(false)
  const p = profile.value

  const open = (to: Flow) => {
    setFlow(to)
    setCurrent('')
    setNext('')
    setAgain('')
    setNewEmail('')
    setPassword('')
    setTyped('')
    setProof('')
    setSure(false)
    runner.clear()
  }
  const second = p?.twoStep === true
  const proofArg = proof.trim() === '' ? {} : { proof: proof.trim() }
  const problem = passwordProblem(current, next, again)
  const problemText =
    next === '' || again === ''
      ? null
      : problem === undefined
        ? null
        : t(`account_signin_problem_${problem}`)

  const changePassword = () =>
    void runner.run(async () => {
      const done = await account('changePassword', { current, next, signOutOthers, ...proofArg })
      open(null)
      say(
        done.signedOutOthers
          ? t('account_signin_passwordDoneOthers')
          : t('account_signin_passwordDone'),
      )
    })
  const askEmail = () =>
    void runner.run(async () => {
      const done = await account('emailChange', {
        newEmail: newEmail.trim(),
        password,
        ...proofArg,
      })
      open(null)
      say(t('account_signin_emailAsked', done.pendingEmail))
      await profile.reload()
    })
  const cancelEmail = () =>
    void runner.run(async () => {
      await account('emailChangeCancel')
      say(t('account_signin_emailCancelled'))
      await profile.reload()
    })
  const confirmEmail = () =>
    void runner.run(async () => {
      const done = await account('emailChangeConfirm', { token: pasted.trim() })
      setPasted('')
      say(t('account_signin_emailDone', done.email))
      await profile.reload()
    })
  const erase = () =>
    void runner
      .run(async () => {
        await account('deleteAccount', { typed: typed.trim(), password, ...proofArg })
        open(null)
        say(t('account_signin_deleted'))
        return true
      })
      .then((done) => {
        if (done === undefined) setSure(false)
      })

  return (
    <Section title={t('account_signin_title')}>
      <p class="lead">{t('account_signin_lead')}</p>
      {profile.error !== undefined ? <Notice kind="error">{profile.error}</Notice> : null}
      {runner.error !== null ? <Notice kind="error">{runner.error}</Notice> : null}
      {p?.sso === true ? <Notice>{t('account_signin_sso')}</Notice> : null}

      <Group>
        <div class="item">
          <div class="grow">
            <span class="strong">{t('account_signin_password')}</span>
            <div class="muted small">{t('account_signin_passwordHint')}</div>
          </div>
          <Button
            disabled={runner.busy || p === undefined || !p.hasPassword}
            onClick={() => open('password')}
          >
            {t('account_signin_change')}
          </Button>
        </div>
        <div class="item">
          <div class="grow">
            <span class="strong">{t('account_signin_email')}</span>
            <div class="muted small">
              {p === undefined
                ? ''
                : p.pendingEmail !== null
                  ? t('account_signin_emailPending', p.pendingEmail)
                  : t('account_signin_emailNow', p.email)}
            </div>
            {p !== undefined && !p.mail && !p.sso ? (
              <div class="muted small">{t('account_signin_noMail')}</div>
            ) : null}
          </div>
          <Button
            disabled={runner.busy || p === undefined || p.sso || !p.mail || !p.hasPassword}
            onClick={() => open('email')}
          >
            {t('account_signin_change')}
          </Button>
        </div>
      </Group>

      {p !== undefined && p.pendingEmail !== null ? (
        <Group pad>
          <p>{t('account_signin_pendingBody', p.pendingEmail)}</p>
          <form
            class="stack-12"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              if (!runner.busy && pasted.trim() !== '') confirmEmail()
            }}
          >
            <TextField
              label={t('account_signin_link')}
              value={pasted}
              onInput={setPasted}
              hint={t('account_signin_linkHint')}
              mono
            />
            <div class="actions start">
              <Button
                type="submit"
                kind="primary"
                busy={runner.busy}
                disabled={pasted.trim() === ''}
              >
                {t('account_steps_confirm')}
              </Button>
              <Button disabled={runner.busy} onClick={cancelEmail}>
                {t('account_signin_emailCancel')}
              </Button>
            </div>
          </form>
        </Group>
      ) : null}

      {flow === 'password' ? (
        <Group pad>
          <form
            class="stack-12"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              if (!runner.busy && problem === undefined && current !== '') changePassword()
            }}
          >
            <TextField
              label={t('account_signin_current')}
              type="password"
              value={current}
              onInput={setCurrent}
              autocomplete="current-password"
            />
            <TextField
              label={t('account_signin_new')}
              type="password"
              value={next}
              onInput={setNext}
              autocomplete="new-password"
              hint={t('account_signin_newHint')}
            />
            <TextField
              label={t('account_signin_again')}
              type="password"
              value={again}
              onInput={setAgain}
              autocomplete="new-password"
              invalid={problemText !== null}
            />
            {problemText !== null ? (
              <p class="muted small" role="alert">
                {problemText}
              </p>
            ) : null}
            <Switch
              checked={signOutOthers}
              label={t('account_signin_others')}
              detail={t('account_signin_othersHint')}
              onChange={setSignOutOthers}
            />
            {second ? <ProofField value={proof} onInput={setProof} /> : null}
            <div class="actions start">
              <Button
                type="submit"
                kind="primary"
                busy={runner.busy}
                disabled={
                  current === '' || problem !== undefined || (second && proof.trim() === '')
                }
              >
                {t('account_signin_changePassword')}
              </Button>
              <Button disabled={runner.busy} onClick={() => open(null)}>
                {t('account_cancel')}
              </Button>
            </div>
          </form>
        </Group>
      ) : null}

      {flow === 'email' && p !== undefined ? (
        <Group pad>
          <form
            class="stack-12"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              if (!runner.busy && isEmail(newEmail) && password !== '') askEmail()
            }}
          >
            <TextField
              label={t('account_signin_newEmail')}
              value={newEmail}
              onInput={setNewEmail}
              autocomplete="email"
              hint={t('account_signin_newEmailHint')}
              invalid={newEmail !== '' && !isEmail(newEmail)}
            />
            <TextField
              label={t('account_signin_passwordAgain')}
              type="password"
              value={password}
              onInput={setPassword}
              autocomplete="current-password"
            />
            {second ? <ProofField value={proof} onInput={setProof} /> : null}
            <div class="actions start">
              <Button
                type="submit"
                kind="primary"
                busy={runner.busy}
                disabled={
                  !isEmail(newEmail) ||
                  sameEmail(newEmail, p.email) ||
                  password === '' ||
                  (second && proof.trim() === '')
                }
              >
                {t('account_signin_sendLink')}
              </Button>
              <Button disabled={runner.busy} onClick={() => open(null)}>
                {t('account_cancel')}
              </Button>
            </div>
          </form>
        </Group>
      ) : null}

      <h3 class="subhead">{t('account_signin_dangerTitle')}</h3>
      <Group>
        <div class="item">
          <div class="grow">
            <span class="strong">{t('account_signin_delete')}</span>
            <div class="muted small">{t('account_signin_deleteHint')}</div>
          </div>
          <Button
            kind="danger"
            disabled={runner.busy || p === undefined || !p.hasPassword}
            onClick={() => open('delete')}
          >
            {t('account_signin_deleteOpen')}
          </Button>
        </div>
      </Group>

      {flow === 'delete' && p !== undefined ? (
        <Group pad>
          <Notice kind="warn">{t('account_signin_deleteWarn')}</Notice>
          <form
            class="stack-12"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              if (!runner.busy && confirmsEmail(typed, p.email) && password !== '') setSure(true)
            }}
          >
            <TextField
              label={t('account_signin_typeEmail', p.email)}
              value={typed}
              onInput={setTyped}
              autocomplete="off"
              invalid={typed !== '' && !confirmsEmail(typed, p.email)}
            />
            <TextField
              label={t('account_signin_passwordAgain')}
              type="password"
              value={password}
              onInput={setPassword}
              autocomplete="current-password"
            />
            {second ? <ProofField value={proof} onInput={setProof} /> : null}
            <div class="actions start">
              <Button
                type="submit"
                kind="danger"
                busy={runner.busy}
                disabled={
                  !confirmsEmail(typed, p.email) ||
                  password === '' ||
                  (second && proof.trim() === '')
                }
              >
                {t('account_signin_deleteGo')}
              </Button>
              <Button disabled={runner.busy} onClick={() => open(null)}>
                {t('account_cancel')}
              </Button>
            </div>
          </form>
        </Group>
      ) : null}
      {sure ? (
        <Confirm
          title={t('account_signin_sureTitle')}
          body={t('account_signin_sureBody')}
          confirmLabel={t('account_signin_sureGo')}
          cancelLabel={t('account_cancel')}
          danger
          busy={runner.busy}
          onCancel={() => setSure(false)}
          onConfirm={erase}
        />
      ) : null}
    </Section>
  )
}
