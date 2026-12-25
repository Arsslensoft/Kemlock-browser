// The browser's own vault: its password (typed twice, with the strength meter), unlocking it
// to set up again, removing Klavidor from the browser, and the end of setup.
import { useEffect, useState } from 'preact/hooks'
import type { SyncStatus } from '../shared/api'
import type { FlowState } from './flow'
import { t } from './i18n'
import { Glyph } from './icons'
import { ask } from './send'
import { bars, canMakeVault, longEnough, useStrength } from './strength'
import {
  Actions,
  Alert,
  Frame,
  Note,
  PasswordField,
  Status,
  Tile,
  useBusy,
  type Dispatch,
} from './ui'

interface Props {
  state: FlowState
  dispatch: Dispatch
}

const levels = ['veryweak', 'weak', 'fair', 'strong', 'verystrong']

/** The meter: five bars, and the level in words read out as it changes, from the estimator's score; and the length rule beside it. */
export function Strength({ password, score }: { password: string; score: number | undefined }) {
  const lit = bars(password, score)
  const level = Math.max(0, Math.min(4, score ?? 0))
  const met = longEnough(password)
  return (
    <div class="strength">
      <div class="meter">
        <div class="bars" aria-hidden="true">
          {[0, 1, 2, 3, 4].map((bar) => (
            <span key={bar} class={bar < lit ? `bar on level-${level}` : 'bar'} />
          ))}
        </div>
        <p class={`level-name level-${level}`} role="status" aria-live="polite">
          {password === '' || score === undefined ? '' : t(`setup_strength_${levels[level]}`)}
        </p>
      </div>
      <ul class="checks">
        <li class={met ? 'met' : undefined}>
          <span class="tick" aria-hidden="true">
            <Glyph name="check" size={10} weight={3} />
          </span>
          <span>{t('setup_check_length')}</span>
          <span class="sr-only">{met ? t('setup_check_met') : t('setup_check_unmet')}</span>
        </li>
      </ul>
    </div>
  )
}

/** First run: "A password for this browser", and the vault made under it. */
export function PasswordScreen({ state, dispatch }: Props) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, run] = useBusy(dispatch)
  const mismatch = confirm !== '' && password !== confirm
  const score = useStrength(password)

  const submit = (event: Event) => {
    event.preventDefault()
    if (busy || !canMakeVault(password, confirm, score)) return
    void run(async () => {
      await ask('createVault', { password })
      setPassword('')
      setConfirm('')
      dispatch({ type: 'created' })
    })
  }

  return (
    <Frame title={t('setup_password_title')} lead={t('setup_password_lead')} error={state.error}>
      <form onSubmit={submit} noValidate>
        <div class="stack">
          <PasswordField
            label={t('setup_password_field')}
            value={password}
            onInput={setPassword}
            autoComplete="new-password"
            disabled={busy}
            required
          />
          <Strength password={password} score={score} />
          <PasswordField
            label={t('setup_password_confirm')}
            value={confirm}
            onInput={setConfirm}
            autoComplete="new-password"
            disabled={busy}
            required
            error={mismatch ? t('setup_password_mismatch') : null}
          />
          {confirm !== '' && !mismatch ? (
            <p class="match" role="status" aria-live="polite">
              {t('setup_password_match')}
            </p>
          ) : null}
        </div>
        <p class="hint">{t('setup_password_forgot')}</p>
        <p class="hint">{t('setup_password_footnote')}</p>
        {busy ? <Status>{t('setup_password_sealing')}</Status> : null}
        <Actions>
          <button
            type="submit"
            class="primary"
            disabled={busy || !canMakeVault(password, confirm, score)}
          >
            {t('setup_password_button')}
          </button>
        </Actions>
      </form>
    </Frame>
  )
}

/** Setting up again with the browser's vault locked: its password first. */
export function UnlockScreen({ state, dispatch }: Props) {
  const [password, setPassword] = useState('')
  const [busy, run] = useBusy(dispatch)
  const wrong = state.screen.name === 'unlock' ? state.screen.wrongPasswords : 0

  const submit = (event: Event) => {
    event.preventDefault()
    if (busy || password === '') return
    void run(async () => {
      const result = await ask('unlock', { password })
      setPassword('')
      if (result.ok) dispatch({ type: 'unlocked' })
      else dispatch({ type: 'wrongPassword', wrongPasswords: result.wrongPasswords })
    })
  }

  return (
    <Frame title={t('setup_unlock_title')} lead={t('setup_unlock_lead')} error={state.error}>
      <form onSubmit={submit} noValidate>
        <PasswordField
          label={t('setup_unlock_field')}
          value={password}
          onInput={setPassword}
          autoComplete="current-password"
          disabled={busy}
          required
        />
        {wrong > 0 ? <Alert>{t('setup_unlock_wrong', wrong)}</Alert> : null}
        <Actions>
          <button type="submit" class="primary" disabled={busy || password === ''}>
            {t('setup_unlock_button')}
          </button>
        </Actions>
      </form>
    </Frame>
  )
}

/** "Remove Klavidor from this browser", with its confirmation. */
export function RemoveScreen({ state, dispatch }: Props) {
  const [busy, run] = useBusy(dispatch)
  const remove = () =>
    void run(async () => {
      await ask('removeVault')
      dispatch({ type: 'removed' })
    })
  return (
    <Frame title={t('setup_remove_title')} lead={t('setup_remove_lead')} error={state.error}>
      <ul class="facts">
        <li>
          <Tile name="trash" size={24} tone="danger" />
          <span class="strong">{t('setup_remove_deletes')}</span>
        </li>
        <li>
          <Tile name="trash" size={24} tone="danger" />
          <span class="strong">{t('setup_remove_forgets')}</span>
        </li>
        <li>
          <Tile name="shieldCheck" size={24} />
          <span>{t('setup_remove_keeps')}</span>
        </li>
        <li>
          <Tile name="shieldCheck" size={24} />
          <span>{t('setup_remove_recover')}</span>
        </li>
      </ul>
      <Actions>
        <button type="button" class="danger" disabled={busy} onClick={remove}>
          {t('setup_remove_button')}
        </button>
        <button type="button" class="secondary" disabled={busy} onClick={() => window.close()}>
          {t('setup_remove_cancel')}
        </button>
      </Actions>
      {busy ? <Status>{t('setup_remove_busy')}</Status> : null}
    </Frame>
  )
}

/** After removing: the browser is empty, and setup can start over. */
export function RemovedScreen({ dispatch }: Props) {
  return (
    <Frame title={t('setup_removed_title')} lead={t('setup_removed_lead')}>
      <Actions>
        <button type="button" class="primary" onClick={() => dispatch({ type: 'restart' })}>
          {t('setup_removed_again')}
        </button>
      </Actions>
    </Frame>
  )
}

function Summary({ status }: { status: SyncStatus }) {
  const places = {
    kemlock: 'setup_place_kemlock',
    webdav: 'setup_place_webdav',
  } as const
  return (
    <dl class="summary">
      <dt>{t('setup_done_place')}</dt>
      <dd class="strong">{t(places[status.place] ?? 'setup_place_kemlock')}</dd>
      <dt>{t('setup_done_server')}</dt>
      <dd class="mono">{status.server}</dd>
      {status.account ? (
        <>
          <dt>{t('setup_done_account')}</dt>
          <dd>{status.account}</dd>
        </>
      ) : null}
      {status.deviceName ? (
        <>
          <dt>{t('setup_done_device')}</dt>
          <dd>{status.deviceName}</dd>
        </>
      ) : null}
    </dl>
  )
}

/**
 * Access to all sites, asked on the last step (spec browser-autofill, "Buttons on pages need the person's permission"): without it
 * pages get no script, so no button and no list on focus. Refusing, or leaving it, still finishes setup: the popup and the
 * right-click menu fill the tab in front.
 */
function SiteAccess() {
  const [state, setState] = useState<'unknown' | 'asking' | 'granted' | 'refused' | 'skipped'>(
    'unknown',
  )
  // Already held (set up again): nothing to ask
  useEffect(() => {
    let live = true
    void (async () => {
      try {
        if ((await ask('allSitesGranted')) && live) setState('granted')
        else if (live) setState((now) => (now === 'unknown' ? 'asking' : now))
      } catch {
        if (live) setState((now) => (now === 'unknown' ? 'asking' : now))
      }
    })()
    return () => {
      live = false
    }
  }, [])

  const allow = () => {
    // The browser's prompt needs this click, so it is asked before anything awaits
    const request = chrome.permissions.request({ origins: ['<all_urls>'] })
    void Promise.resolve(request)
      .then(
        (ok) => ok,
        () => false,
      )
      .then(async (ok) => {
        setState(ok ? 'granted' : 'refused')
        // The background registers the content script as the access arrives; this makes sure of it where the browser doesn't say
        if (ok) {
          try {
            await ask('allSitesGranted')
          } catch {
            // The background registers the script on its own as the access arrives
          }
        }
      })
  }

  if (state === 'unknown' || state === 'skipped') return null
  if (state === 'granted') return <Note status>{t('setup_site_granted')}</Note>
  return (
    <div class="next-block site-access">
      <h2>{t('setup_site_title')}</h2>
      <p>{t('setup_site_lead')}</p>
      {state === 'refused' ? (
        <Alert tone="warn">{t('setup_site_refused')}</Alert>
      ) : (
        <p class="hint">{t('setup_site_note')}</p>
      )}
      <Actions>
        <button type="button" class="primary" onClick={allow}>
          {t('setup_site_allow')}
        </button>
        <button type="button" class="secondary" onClick={() => setState('skipped')}>
          {t('setup_site_skip')}
        </button>
      </Actions>
    </div>
  )
}

/** The end: what is synced, access to all sites, and what to do next (pin the extension, open the popup). */
export function DoneScreen({ state }: Props) {
  const status = state.screen.name === 'done' ? state.screen.status : null
  const [hint, setHint] = useState(false)

  const open = () => {
    try {
      const opened = chrome.action.openPopup()
      Promise.resolve(opened).catch(() => setHint(true))
    } catch {
      setHint(true)
    }
  }

  return (
    <Frame
      title={status ? t('setup_done_title') : t('setup_done_title_alone')}
      lead={status ? t('setup_done_lead') : t('setup_done_lead_alone')}
      badge={
        <span class="ready">
          <Glyph name="check" size={26} weight={2.4} />
        </span>
      }
    >
      {status ? <Summary status={status} /> : null}
      <SiteAccess />
      <div class="next-block">
        <h2>{t('setup_next_title')}</h2>
        <ol class="next">
          <li>{t('setup_next_pin')}</li>
          <li>{t('setup_next_open')}</li>
          {status ? (
            <li>{t(status.place === 'kemlock' ? 'setup_next_sync_live' : 'setup_next_sync')}</li>
          ) : null}
        </ol>
      </div>
      <Actions>
        <button type="button" class="primary" onClick={open}>
          {t('setup_next_button')}
        </button>
        <button type="button" class="secondary" onClick={() => window.close()}>
          {t('setup_next_close')}
        </button>
      </Actions>
      {hint ? <Status>{t('setup_next_hint')}</Status> : null}
    </Frame>
  )
}
