// Data breach by email in the Security hub (docs/security-reports.md of Klavidor-server, section 9; the web vault's
// `features/reports/BreachByEmail.tsx`): which known breaches an email address was in. Klavidor Server asks Have I Been Pwned on the
// operator's key, so the server and Have I Been Pwned see the address checked; the card says so before anything is sent and checks
// only the address the person picks. The account's address is always offered, the vault's logins' addresses only when the operator
// allows them. A server that can mail wants the account's address proven with a mailed code first. Nothing shows when the vault
// doesn't sync with Klavidor Server or the operator left the lookup off.
import { useEffect, useState } from 'preact/hooks'
import { account, codeOf } from '../account/send'
import type { BreachConfigView, BreachView } from '../shared/account'
import { Button, Group, Notice, Section, TextField } from '../shared/ui/components'
import { formatUtcDay, hasMessage, t } from '../shared/ui/i18n'

/** The words for a failure of the lookup, from `account_error_<code>`. */
function failure(error: unknown): string {
  const code = codeOf(error)
  const name = `account_error_${code}`
  return hasMessage(name) ? t(name) : t('account_error_failed')
}

type Result = { email: string; breaches: BreachView[] }

export function EmailBreach() {
  const [config, setConfig] = useState<BreachConfigView | null>(null)
  const [asked, setAsked] = useState<string | null>(null)
  const [result, setResult] = useState<Result | null>(null)
  const [error, setError] = useState('')
  const [needProof, setNeedProof] = useState(false)
  const [sent, setSent] = useState(false)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    account('breachConfig')
      .then((found) => {
        if (live) setConfig(found)
      })
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [])

  if (config === null || !config.enabled) return null

  const check = async (email: string) => {
    setBusy(true)
    setError('')
    setAsked(email)
    setResult(null)
    try {
      const found = await account('breachCheck', { email })
      setResult({ email, breaches: found.breaches })
      setNeedProof(false)
    } catch (caught) {
      if (codeOf(caught) === 'emailProofRequired') setNeedProof(true)
      else setError(failure(caught))
    } finally {
      setBusy(false)
    }
  }

  const mail = async () => {
    setBusy(true)
    setError('')
    try {
      await account('breachProofStart')
      setSent(true)
    } catch (caught) {
      setError(failure(caught))
    } finally {
      setBusy(false)
    }
  }

  const prove = async () => {
    setBusy(true)
    setError('')
    try {
      await account('breachProofFinish', { code: code.trim() })
      setCode('')
      setSent(false)
      setNeedProof(false)
      setConfig({ ...config, proven: true })
      if (asked !== null) {
        setBusy(false)
        await check(asked)
      }
    } catch (caught) {
      setError(failure(caught))
    } finally {
      setBusy(false)
    }
  }

  const addresses = [config.accountEmail, ...config.emails].filter((email) => email !== '')

  return (
    <Section title={t('account_breach_title')}>
      <Group pad>
        <p class="muted">{t('account_breach_lead')}</p>
        <div class="stack">
          {addresses.map((email) => (
            <div key={email} class="row">
              <span class="grow">{email}</span>
              <Button disabled={busy} onClick={() => void check(email)}>
                {t('account_breach_check')}
              </Button>
            </div>
          ))}
        </div>
        {error !== '' && <Notice kind="error">{error}</Notice>}
        {needProof && (
          <Notice kind="warn">
            <p>{t('account_breach_proofBody')}</p>
            <div class="actions start">
              <Button busy={busy} onClick={() => void mail()}>
                {sent ? t('account_proof_again') : t('account_proof_send')}
              </Button>
            </div>
            {sent && (
              <>
                <p>{t('account_proof_sent')}</p>
                <TextField
                  label={t('account_proof_label')}
                  value={code}
                  onInput={setCode}
                  autocomplete="one-time-code"
                />
                <div class="actions start">
                  <Button
                    kind="primary"
                    busy={busy}
                    disabled={code.trim() === ''}
                    onClick={() => void prove()}
                  >
                    {t('account_breach_proofGo')}
                  </Button>
                </div>
              </>
            )}
          </Notice>
        )}
        {result !== null && (
          <div class="breach-result" aria-live="polite">
            {result.breaches.length === 0 ? (
              <Notice kind="ok">{t('account_breach_none', result.email)}</Notice>
            ) : (
              <>
                <Notice kind="warn">
                  {t('account_breach_found', result.email, result.breaches.length)}
                </Notice>
                <div class="stack">
                  {result.breaches.map((breach) => (
                    <div key={breach.name}>
                      <strong>{breach.title !== '' ? breach.title : breach.name}</strong>
                      {breach.domain !== '' && <span class="muted"> · {breach.domain}</span>}
                      <div class="muted">
                        {formatUtcDay(breach.breachDate)}
                        {breach.dataClasses.length > 0 && ` · ${breach.dataClasses.join(', ')}`}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}
      </Group>
    </Section>
  )
}
