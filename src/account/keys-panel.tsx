// The account's security keys (a second step) and passkeys (which sign in), beside the other second steps. Listing and removing are
// plain calls; adding one makes the credential in the server's own connector page, which opens in the browser's sign-in window
// (WebAuthn binds an answer to the origin of the page that asks, so an extension page can't make it: design 13 of add-browser-extension).
// The core keeps the PRF output that opens the vault and sends the server only the credential and the wrap of the root key.
import { useState } from 'preact/hooks'
import type { PasskeyView, SecurityKeyView } from '../shared/account'
import {
  Badge,
  Button,
  Confirm,
  Group,
  Notice,
  TextField,
  useLoad,
  useToast,
} from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import { described } from './errors'
import { emptyProof, proofArgs, proofGiven, type ProofState } from './model'
import { FreshProofField } from './step-proof'
import { account } from './send'
import { useRunner } from './use'

/** The most security keys and passkeys an account holds. */
export const keySlots = 5

export function SecurityKeysCard(props: { proofNeeded: boolean; onChanged: () => Promise<void> }) {
  const say = useToast()
  const keys = useLoad(async () => (await described(account('securityKeys'))).keys)
  const runner = useRunner()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [proof, setProof] = useState<ProofState>(emptyProof)
  const [removing, setRemoving] = useState<SecurityKeyView | null>(null)

  const close = () => {
    setAdding(false)
    setRemoving(null)
    setName('')
    setProof(emptyProof)
    runner.clear()
  }
  const add = () =>
    void runner.run(async () => {
      await account('securityKeyAdd', {
        name: name.trim() === '' ? t('account_keys_defaultName') : name.trim(),
        ...proofArgs(proof),
      })
      close()
      say(t('account_keys_added'))
      await keys.reload()
      await props.onChanged()
    })
  const remove = (key: SecurityKeyView) =>
    void runner.run(async () => {
      await account('securityKeyRemove', { slot: key.id, ...proofArgs(proof) })
      close()
      say(t('account_keys_removed', key.name))
      await keys.reload()
      await props.onChanged()
    })

  const list = keys.value ?? []
  return (
    <>
      <div class="item">
        <div class="grow">
          <div class="row names">
            <span class="strong">{t('account_keys_title')}</span>
            {list.length > 0 ? <Badge kind="accent">{t('account_steps_on')}</Badge> : null}
          </div>
          <div class="muted small">{t('account_keys_hint')}</div>
        </div>
        <Button
          disabled={runner.busy || keys.value === undefined || list.length >= keySlots}
          onClick={() => {
            close()
            setAdding(true)
          }}
        >
          {t('account_keys_add')}
        </Button>
      </div>
      {keys.error !== undefined ? <Notice kind="error">{keys.error}</Notice> : null}
      {runner.error !== null ? <Notice kind="error">{runner.error}</Notice> : null}
      {list.length > 0 ? (
        <Group>
          {list.map((key) => (
            <div class="item" key={key.id} data-testid="security-key">
              <div class="grow">{key.name}</div>
              <Button
                kind="danger"
                disabled={runner.busy}
                label={t('account_keys_removeFor', key.name)}
                onClick={() => {
                  close()
                  setRemoving(key)
                }}
              >
                {t('account_keys_remove')}
              </Button>
            </div>
          ))}
        </Group>
      ) : null}
      {adding ? (
        <Group pad>
          <p>{t('account_keys_addBody')}</p>
          <form
            class="stack-12"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              if (!runner.busy) add()
            }}
          >
            <TextField
              label={t('account_keys_name')}
              value={name}
              onInput={setName}
              placeholder={t('account_keys_defaultName')}
            />
            {props.proofNeeded ? <FreshProofField value={proof} onChange={setProof} /> : null}
            <div class="actions start">
              <Button
                type="submit"
                kind="primary"
                busy={runner.busy}
                disabled={props.proofNeeded && !proofGiven(proof)}
              >
                {t('account_keys_addGo')}
              </Button>
              <Button disabled={runner.busy} onClick={close}>
                {t('account_cancel')}
              </Button>
            </div>
          </form>
        </Group>
      ) : null}
      {removing !== null ? (
        <Group pad>
          <p>{t('account_keys_removeBody', removing.name)}</p>
          <FreshProofField value={proof} onChange={setProof} />
          <div class="actions start">
            <Button
              kind="danger"
              busy={runner.busy}
              disabled={!proofGiven(proof)}
              onClick={() => remove(removing)}
            >
              {t('account_keys_remove')}
            </Button>
            <Button disabled={runner.busy} onClick={close}>
              {t('account_cancel')}
            </Button>
          </div>
        </Group>
      ) : null}
    </>
  )
}

export function PasskeysCard(props: { proofNeeded: boolean }) {
  const say = useToast()
  const passkeys = useLoad(async () => (await described(account('passkeys'))).passkeys)
  const runner = useRunner()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [proof, setProof] = useState<ProofState>(emptyProof)
  const [removing, setRemoving] = useState<PasskeyView | null>(null)

  const close = () => {
    setAdding(false)
    setRemoving(null)
    setName('')
    setProof(emptyProof)
    runner.clear()
  }
  const add = () =>
    void runner.run(async () => {
      const { passkey } = await account('passkeyAdd', {
        name: name.trim() === '' ? t('account_passkeys_defaultName') : name.trim(),
        ...proofArgs(proof),
      })
      close()
      say(passkey.prf ? t('account_passkeys_added') : t('account_passkeys_addedNoPrf'))
      await passkeys.reload()
    })
  const remove = (passkey: PasskeyView) =>
    void runner.run(async () => {
      await account('passkeyRemove', { id: passkey.id })
      close()
      say(t('account_passkeys_removed', passkey.name))
      await passkeys.reload()
    })

  const list = passkeys.value ?? []
  return (
    <>
      <div class="item">
        <div class="grow">
          <div class="row names">
            <span class="strong">{t('account_passkeys_title')}</span>
            {list.length > 0 ? <Badge kind="accent">{t('account_steps_on')}</Badge> : null}
          </div>
          <div class="muted small">{t('account_passkeys_hint')}</div>
        </div>
        <Button
          disabled={runner.busy || passkeys.value === undefined || list.length >= keySlots}
          onClick={() => {
            close()
            setAdding(true)
          }}
        >
          {t('account_passkeys_add')}
        </Button>
      </div>
      {passkeys.error !== undefined ? <Notice kind="error">{passkeys.error}</Notice> : null}
      {runner.error !== null ? <Notice kind="error">{runner.error}</Notice> : null}
      {list.length > 0 ? (
        <Group>
          {list.map((passkey) => (
            <div class="item" key={passkey.id} data-testid="passkey">
              <div class="grow">
                <div class="row names">
                  <span class="strong">{passkey.name}</span>
                  {passkey.prf ? <Badge>{t('account_passkeys_opens')}</Badge> : null}
                </div>
              </div>
              <Button
                kind="danger"
                disabled={runner.busy}
                label={t('account_passkeys_removeFor', passkey.name)}
                onClick={() => {
                  close()
                  setRemoving(passkey)
                }}
              >
                {t('account_keys_remove')}
              </Button>
            </div>
          ))}
        </Group>
      ) : null}
      {adding ? (
        <Group pad>
          <p>{t('account_passkeys_addBody')}</p>
          <form
            class="stack-12"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              if (!runner.busy) add()
            }}
          >
            <TextField
              label={t('account_passkeys_name')}
              value={name}
              onInput={setName}
              placeholder={t('account_passkeys_defaultName')}
            />
            {props.proofNeeded ? <FreshProofField value={proof} onChange={setProof} /> : null}
            <div class="actions start">
              <Button
                type="submit"
                kind="primary"
                busy={runner.busy}
                disabled={props.proofNeeded && !proofGiven(proof)}
              >
                {t('account_passkeys_addGo')}
              </Button>
              <Button disabled={runner.busy} onClick={close}>
                {t('account_cancel')}
              </Button>
            </div>
          </form>
        </Group>
      ) : null}
      {removing !== null ? (
        <Confirm
          title={t('account_passkeys_removeTitle', removing.name)}
          body={t('account_passkeys_removeBody')}
          confirmLabel={t('account_keys_remove')}
          cancelLabel={t('account_cancel')}
          danger
          busy={runner.busy}
          onCancel={close}
          onConfirm={() => remove(removing)}
        />
      ) : null}
    </>
  )
}
