// The steps a sign-in asks after the form: a second step (with a security key, asked as a passkey on
// the server's own address), an approval from another device, the master password, a sync
// passphrase, and the first sync shown before it runs.
import { useEffect, useState } from 'preact/hooks'
import type { SecondMethod, SignInStep, StepAnswer } from '../shared/api'
import { RecoveryKitOption } from './accountScreens'
import type { FlowState } from './flow'
import { t, tCount } from './i18n'
import { placeName } from './placeScreens'
import { ask } from './send'
import {
  Actions,
  Alert,
  Checkbox,
  Field,
  Frame,
  Note,
  PasswordField,
  Status,
  stepFailed,
  Tile,
  useBusy,
  type Dispatch,
} from './ui'

interface Props {
  state: FlowState
  dispatch: Dispatch
}

/** Sends an answer and takes the step it leads to. */
const answer = async (dispatch: Dispatch, reply: StepAnswer): Promise<SignInStep> => {
  const step = await ask('answerStep', { answer: reply })
  dispatch({ type: 'step', step })
  return step
}

const methodOrder: SecondMethod[] = ['authenticator', 'email', 'securityKey', 'recoveryCode']

type KeyState = { kind: 'idle' } | { kind: 'asking' }

/** A second step, among the methods the account has and the browser can answer. */
export function SecondScreen({ state, dispatch }: Props) {
  const screen = state.screen
  const given = screen.name === 'second' ? screen.methods : []
  const unsupported = screen.name === 'second' ? screen.unsupported : []
  const [key, setKey] = useState<KeyState>({ kind: 'idle' })
  const offered = methodOrder.filter((method) => given.includes(method))
  const [picked, setPicked] = useState<SecondMethod | null>(null)
  const method = picked !== null && offered.includes(picked) ? picked : (offered[0] ?? null)
  const [code, setCode] = useState('')
  const [remember, setRemember] = useState(true)
  const [sent, setSent] = useState(false)
  const [busy, run] = useBusy(dispatch, stepFailed)

  const pick = (next: SecondMethod) => {
    setPicked(next)
    setCode('')
    setKey({ kind: 'idle' })
    if (next === 'email')
      void run(async () => {
        await answer(dispatch, { step: 'second', method: 'email', code: '', remember })
        setSent(true)
      })
  }

  const submit = (event: Event) => {
    event.preventDefault()
    if (busy || method === null || method === 'securityKey' || code.trim() === '') return
    void run(async () => {
      await answer(dispatch, { step: 'second', method, code: code.trim(), remember })
      setCode('')
    })
  }

  const useKey = () =>
    void run(async () => {
      // The core gets the server's options and asks the key on the server's own connector page, as a passkey is asked
      setKey({ kind: 'asking' })
      try {
        await answer(dispatch, { step: 'second', method: 'securityKey', code: '', remember })
      } finally {
        setKey({ kind: 'idle' })
      }
    })

  const label = method === null ? '' : t(`setup_method_${method}`)

  return (
    <Frame title={t('setup_second_title')} lead={t('setup_second_lead')} error={state.error}>
      {unsupported.length > 0 ? (
        <Note>{t('setup_second_unsupported', unsupported.map(methodName).join(', '))}</Note>
      ) : null}
      <form onSubmit={submit} noValidate>
        {offered.length > 1 ? (
          <fieldset class="methods">
            <legend>{t('setup_second_methods')}</legend>
            {offered.map((candidate) => (
              <label key={candidate} class={candidate === method ? 'radio picked' : 'radio'}>
                <input
                  type="radio"
                  name="method"
                  value={candidate}
                  checked={candidate === method}
                  disabled={busy || key.kind === 'asking'}
                  onChange={() => pick(candidate)}
                />
                <span class="radio-text">
                  <span class="radio-name">{t(`setup_method_${candidate}`)}</span>
                  <span class="radio-hint">
                    {candidate === 'securityKey'
                      ? t('setup_key_lead')
                      : t(`setup_method_${candidate}_hint`)}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        ) : null}
        {method === 'securityKey' ? (
          <SecurityKeyPanel keyState={key} busy={busy} onUse={useKey} />
        ) : method !== null ? (
          <>
            {method === 'email' ? (
              <p class="hint" role="status" aria-live="polite">
                {sent ? t('setup_second_email_sent') : t('setup_second_email_send')}
              </p>
            ) : null}
            <Field
              label={label}
              value={code}
              onInput={setCode}
              inputMode={method === 'authenticator' || method === 'email' ? 'numeric' : 'text'}
              placeholder={
                method === 'authenticator' ? '000 000' : method === 'email' ? '000000' : undefined
              }
              code={method === 'authenticator' || method === 'email'}
              autoComplete="one-time-code"
              hint={t(`setup_method_${method}_hint`)}
              disabled={busy}
              required
            />
          </>
        ) : null}
        {method === 'email' ? (
          <div class="inline-actions">
            <button
              type="button"
              class="secondary small"
              disabled={busy}
              onClick={() => pick('email')}
            >
              {sent ? t('setup_second_email_again') : t('setup_second_email_button')}
            </button>
          </div>
        ) : null}
        {method !== null && method !== 'recoveryCode' ? (
          <Checkbox
            label={t('setup_second_remember')}
            hint={t('setup_second_remember_hint')}
            checked={remember}
            onChange={setRemember}
          />
        ) : null}
        {busy && key.kind !== 'asking' ? <Status>{t('setup_second_busy')}</Status> : null}
        <Actions>
          {method !== null && method !== 'securityKey' ? (
            <button type="submit" class="primary" disabled={busy || code.trim() === ''}>
              {t('setup_second_button')}
            </button>
          ) : null}
          <button
            type="button"
            class="secondary"
            disabled={busy && key.kind !== 'asking'}
            onClick={() => dispatch({ type: 'back' })}
          >
            {t('setup_back')}
          </button>
        </Actions>
      </form>
    </Frame>
  )
}

const methodName = (method: string): string => {
  const known = t(`setup_method_${method}`)
  return known === `setup_method_${method}` ? method : known
}

function SecurityKeyPanel(props: { keyState: KeyState; busy: boolean; onUse: () => void }) {
  if (props.keyState.kind === 'asking')
    return (
      <div class="panel">
        <Tile name="key" accent />
        <div class="panel-body">
          <Status>{t('setup_key_asking')}</Status>
        </div>
      </div>
    )
  return (
    <div class="panel">
      <Tile name="key" accent />
      <div class="panel-body">
        <span class="panel-text">{t('setup_key_lead')}</span>
        <div class="inline-actions">
          <button type="button" class="secondary small" disabled={props.busy} onClick={props.onUse}>
            {t('setup_key_button')}
          </button>
        </div>
      </div>
    </div>
  )
}

/** Kemlock Server: the five words, shown while another signed-in device approves. */
export function ApprovalScreen({ state, dispatch }: Props) {
  const screen = state.screen
  const phrase = screen.name === 'approval' ? screen.phrase : []
  const requestId = screen.name === 'approval' ? screen.requestId : ''
  // The Recovery Kit's answer is on its way: the account can't be answered by an approval at the same time
  const [opening, setOpening] = useState(false)

  useEffect(() => {
    if (requestId === '' || opening) return
    let live = true
    let inFlight = false
    const poll = async () => {
      if (inFlight) return
      inFlight = true
      try {
        const step = await ask('answerStep', { answer: { step: 'approval', requestId } })
        if (live) dispatch({ type: 'step', step })
      } catch (error) {
        if (live) stepFailed(dispatch, error)
      } finally {
        inFlight = false
      }
    }
    const timer = setInterval(() => void poll(), 2000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [requestId, opening, dispatch])

  return (
    <Frame title={t('setup_approval_title')} lead={t('setup_approval_lead')} error={state.error}>
      <div class="words-block">
        <span id="words-label" class="legend">
          {t('setup_approval_words')}
        </span>
        <ol class="words" aria-labelledby="words-label">
          {phrase.map((word, i) => (
            <li key={`${i}-${word}`}>
              <span class="n mono" aria-hidden="true">
                {i + 1}
              </span>
              <span class="word mono">{word}</span>
            </li>
          ))}
        </ol>
      </div>
      <div class="panel slim">
        <Tile name="phone" size={36} />
        <span class="panel-text">{t('setup_approval_check')}</span>
      </div>
      <Status>{t('setup_approval_waiting')}</Status>
      <RecoveryKitOption dispatch={dispatch} onWorking={setOpening} />
      <Actions>
        <button type="button" class="secondary" onClick={() => dispatch({ type: 'back' })}>
          {t('setup_approval_cancel')}
        </button>
      </Actions>
    </Frame>
  )
}

/** How many digits the person types: the fingerprint's last group. */
const groupDigits = 5

/** After an approval: the person types the two groups of the fingerprint that are hidden here, from the other device. */
export function CompareScreen({ state, dispatch }: Props) {
  const screen = state.screen
  const groups = screen.name === 'compare' ? screen.fingerprint.split(' ') : []
  const asked = screen.name === 'compare' ? screen.asked : []
  const [typed, setTyped] = useState<string[]>([])
  const [busy, run] = useBusy(dispatch)
  const digits = asked.map((_, index) => (typed[index] ?? '').replace(/\s+/g, ''))
  const complete = digits.every((group) => group.length === groupDigits)

  const submit = (event: Event) => {
    event.preventDefault()
    if (busy || !complete) return
    void run(async () => {
      await answer(dispatch, { step: 'compare', groups: digits })
    })
  }

  const differ = () =>
    void run(async () => {
      await answer(dispatch, { step: 'rejectCompare' })
    })

  return (
    <Frame title={t('setup_compare_title')} lead={t('setup_compare_lead')} error={state.error}>
      <div class="words-block">
        <span id="fingerprint-label" class="legend">
          {t('setup_compare_label')}
        </span>
        <p class="mono fingerprint" aria-labelledby="fingerprint-label">
          {groups.join(' ')}
        </p>
      </div>
      <form onSubmit={submit} noValidate>
        <p class="hint">{t('setup_compare_type', asked[0] ?? 0, asked[1] ?? 0)}</p>
        {asked.map((number, index) => (
          <Field
            key={number}
            label={t('setup_compare_group', number)}
            value={typed[index] ?? ''}
            onInput={(value) =>
              setTyped((before) =>
                asked.map((_, at) => (at === index ? value : (before[at] ?? ''))),
              )
            }
            inputMode="numeric"
            code
            autoComplete="off"
            disabled={busy}
            required
          />
        ))}
        {busy ? <Status>{t('setup_compare_checking')}</Status> : null}
        <Actions>
          <button type="submit" class="primary" disabled={busy || !complete}>
            {t('setup_compare_match')}
          </button>
          <button type="button" class="secondary" disabled={busy} onClick={differ}>
            {t('setup_compare_differ')}
          </button>
        </Actions>
      </form>
    </Frame>
  )
}

/** Kemlock Server: the account's key opens with the master password (no trusted device). */
export function MasterPasswordScreen({ state, dispatch }: Props) {
  const [password, setPassword] = useState('')
  const [busy, run] = useBusy(dispatch, stepFailed)
  const submit = (event: Event) => {
    event.preventDefault()
    if (busy || password === '') return
    void run(async () => {
      await answer(dispatch, { step: 'masterPassword', password })
      setPassword('')
    })
  }
  return (
    <Frame title={t('setup_master_title')} lead={t('setup_master_lead')} error={state.error}>
      <form onSubmit={submit} noValidate>
        <PasswordField
          label={t('setup_form_master')}
          value={password}
          onInput={setPassword}
          autoComplete="current-password"
          disabled={busy}
          required
        />
        {busy ? <Status>{t('setup_form_busy')}</Status> : null}
        <Actions>
          <button type="submit" class="primary" disabled={busy || password === ''}>
            {t('setup_continue')}
          </button>
          <button
            type="button"
            class="secondary"
            disabled={busy}
            onClick={() => dispatch({ type: 'back' })}
          >
            {t('setup_back')}
          </button>
        </Actions>
      </form>
      {/* Its own form: a form can't hold another */}
      <RecoveryKitOption dispatch={dispatch} />
    </Frame>
  )
}

/** The sync passphrase of a WebDAV folder. */
export function PassphraseScreen({ state, dispatch }: Props) {
  const [passphrase, setPassphrase] = useState('')
  const [busy, run] = useBusy(dispatch, stepFailed)
  const wrong = state.error?.problem === 'key'
  const submit = (event: Event) => {
    event.preventDefault()
    if (busy || passphrase === '') return
    void run(async () => {
      await answer(dispatch, { step: 'passphrase', passphrase })
      setPassphrase('')
    })
  }
  return (
    <Frame
      title={t('setup_passphrase_title_folder')}
      lead={t('setup_passphrase_lead_folder')}
      error={state.error}
      hint={wrong ? t('setup_passphrase_nothing_stored') : null}
    >
      <form onSubmit={submit} noValidate>
        <PasswordField
          label={t('setup_form_passphrase')}
          value={passphrase}
          onInput={setPassphrase}
          disabled={busy}
          required
        />
        {busy ? <Status>{t('setup_passphrase_checking')}</Status> : null}
        <Actions>
          <button type="submit" class="primary" disabled={busy || passphrase === ''}>
            {t('setup_continue')}
          </button>
          <button
            type="button"
            class="secondary"
            disabled={busy}
            onClick={() => dispatch({ type: 'back' })}
          >
            {t('setup_back')}
          </button>
        </Actions>
      </form>
    </Frame>
  )
}

/** What the first sync will add and remove, before it runs. */
export function FirstSyncScreen({ state, dispatch }: Props) {
  const screen = state.screen
  const adds = screen.name === 'firstSync' ? screen.adds : 0
  const removes = screen.name === 'firstSync' ? screen.removes : 0
  const leaves = screen.name === 'firstSync' && screen.leaves === true
  const [busy, run] = useBusy(dispatch, stepFailed)

  const go = (yes: boolean) =>
    void run(async () => {
      if (yes) {
        await answer(dispatch, { step: 'firstSync', go: true })
        return
      }
      // The person is done with it: a sign-in that is gone already is cancelled too
      await ask('answerStep', { answer: { step: 'firstSync', go: false } }).catch(() => undefined)
      dispatch({ type: 'cancelled' })
    })

  return (
    <Frame
      title={t('setup_first_title')}
      lead={t('setup_first_lead', placeName(state.place))}
      error={state.error}
    >
      <ul class="counts">
        <li>
          <Tile name="arrowDown" accent />
          <span class="count-text">
            <strong class="mono">{adds}</strong>
            <span>{tCount('setup_first_adds', adds)}</span>
          </span>
        </li>
        <li>
          <Tile name="arrowUp" accent />
          <span class="count-text">
            <strong class="mono">{removes}</strong>
            <span>{tCount('setup_first_removes', removes)}</span>
          </span>
        </li>
      </ul>
      {removes > 0 ? <Alert tone="warn">{t('setup_first_removes_warning')}</Alert> : null}
      {removes === 0 ? <p class="hint">{t('setup_first_nothing')}</p> : null}
      {leaves ? <Alert tone="warn">{t('setup_first_leaves')}</Alert> : null}
      {busy ? <Status>{t('setup_first_busy')}</Status> : null}
      <Actions>
        <button type="button" class="primary" disabled={busy} onClick={() => go(true)}>
          {t('setup_first_button')}
        </button>
        <button type="button" class="secondary" disabled={busy} onClick={() => go(false)}>
          {t('setup_first_cancel')}
        </button>
      </Actions>
    </Frame>
  )
}

/** Leaving the Kemlock Server account: the shared items never sent, and what becomes of them. */
export function UnsentScreen({ state, dispatch }: Props) {
  const screen = state.screen
  const spaces = screen.name === 'unsent' ? screen.spaces : []
  const hidden = spaces.reduce((sum, space) => sum + (space.cannotKeep ?? 0), 0)
  const [busy, run] = useBusy(dispatch, stepFailed)

  const choose = (choice: 'keep' | 'leave') =>
    void run(async () => {
      await answer(dispatch, { step: 'unsent', choice })
    })

  const stay = () =>
    void run(async () => {
      // Staying ends the sign-in that would have left: one that is gone already is cancelled too
      await ask('answerStep', { answer: { step: 'unsent', choice: 'stay' } }).catch(() => undefined)
      dispatch({ type: 'cancelled' })
    })

  return (
    <Frame title={t('setup_unsent_title')} lead={t('setup_unsent_lead')} error={state.error}>
      <ul class="counts">
        {spaces.map((space) => (
          <li key={space.id}>
            <Tile name="arrowUp" accent />
            <span class="count-text">
              <strong>{space.name}</strong>
              <span>{tCount('setup_unsent_items', space.count)}</span>
            </span>
          </li>
        ))}
      </ul>
      {hidden > 0 ? <Alert tone="warn">{tCount('setup_unsent_hidden', hidden)}</Alert> : null}
      {busy ? <Status>{t('setup_first_busy')}</Status> : null}
      <Actions>
        <button type="button" class="primary" disabled={busy} onClick={stay}>
          {t('setup_unsent_stay')}
        </button>
        <button type="button" class="secondary" disabled={busy} onClick={() => choose('keep')}>
          {t('setup_unsent_keep')}
        </button>
        <button type="button" class="secondary" disabled={busy} onClick={() => choose('leave')}>
          {t('setup_unsent_leave')}
        </button>
      </Actions>
    </Frame>
  )
}
