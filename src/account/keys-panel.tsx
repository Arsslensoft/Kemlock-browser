// The account's security keys (a second step) and passkeys (which sign in), beside the other second steps. Listing and removing are
// plain calls; adding one makes the credential in the server's own connector page, which opens in the browser's sign-in window
// (WebAuthn binds an answer to the origin of the page that asks, so an extension page can't make it: design 13 of add-browser-extension).
// The core keeps the PRF output that opens the vault and sends the server only the credential and the wrap of the root key. The server
// asks a fresh proof for every add and for removing a passkey (the master password while no second step is on, else a code of one that
// is), and for removing a key.
import { useState } from 'preact/hooks'
import type { PasskeyView, SecurityKeyView } from '../shared/account'
import {
  Badge,
  Button,
  Group,
  Notice,
  TextField,
  useLoad,
  useToast,
  type Loaded,
} from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import { described } from './errors'
import {
  emptyProof,
  proofArgs,
  proofGiven,
  settleProof,
  startProof,
  type ProofPlan,
  type ProofState,
} from './model'
import { FreshProofField } from './step-proof'
import { account } from './send'
import { useRunner } from './use'

/** The most security keys and passkeys an account holds. */
export const keySlots = 5

export function SecurityKeysCard(props: {
  plan: ProofPlan
  /** The plan is known: the profile it reads has loaded. */
  ready: boolean
  /** A passwordless account with no second step must add a passkey before turning on a second step. */
  needsPasskeyFirst?: boolean
  onChanged: () => Promise<void>
}) {
  const say = useToast()
  const keys = useLoad(async () => (await described(account('securityKeys'))).keys)
  const runner = useRunner()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [proof, setProof] = useState<ProofState>(emptyProof)
  const [removing, setRemoving] = useState<SecurityKeyView | null>(null)
  const { plan } = props
  // What the add form shows and sends, and what the remove form does (a code or key, never the password)
  const addProof = settleProof(proof, plan.password, plan.webauthn)
  const removal = settleProof(proof, false, plan.webauthn)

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
        ...proofArgs(addProof),
      })
      close()
      say(t('account_keys_added'))
      await keys.reload()
      await props.onChanged()
    })
  const remove = (key: SecurityKeyView) =>
    void runner.run(async () => {
      await account('securityKeyRemove', { slot: key.id, ...proofArgs(removal) })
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
          disabled={
            runner.busy ||
            !props.ready ||
            props.needsPasskeyFirst === true ||
            keys.value === undefined ||
            list.length >= keySlots
          }
          onClick={() => {
            close()
            setProof(startProof(plan.password))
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
            {plan.needed ? (
              <FreshProofField
                value={addProof}
                onChange={setProof}
                password={plan.password}
                webauthn={plan.webauthn}
              />
            ) : null}
            <div class="actions start">
              <Button
                type="submit"
                kind="primary"
                busy={runner.busy}
                disabled={plan.needed && !proofGiven(addProof)}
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
          <FreshProofField
            value={removal}
            onChange={setProof}
            password={false}
            webauthn={plan.webauthn}
          />
          <div class="actions start">
            <Button
              kind="danger"
              busy={runner.busy}
              disabled={!proofGiven(removal)}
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

/** The account's passkeys, loaded by the panel that holds the cards: whether it has one decides who may skip the proof. */
export function usePasskeys(): Loaded<PasskeyView[]> {
  return useLoad(async () => (await described(account('passkeys'))).passkeys)
}

export function PasskeysCard(props: {
  plan: ProofPlan
  ready: boolean
  passkeys: Loaded<PasskeyView[]>
}) {
  const say = useToast()
  const { passkeys } = props
  const runner = useRunner()
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [proof, setProof] = useState<ProofState>(emptyProof)
  const [removing, setRemoving] = useState<PasskeyView | null>(null)

  const list = passkeys.value ?? []
  // The plan counts the passkeys the account holds: it has something to prove with
  const { needed, password, webauthn } = props.plan
  const held = settleProof(proof, password, webauthn)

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
        ...proofArgs(held),
      })
      close()
      say(passkey.prf ? t('account_passkeys_added') : t('account_passkeys_addedNoPrf'))
      await passkeys.reload()
    })
  const remove = (passkey: PasskeyView) =>
    void runner.run(async () => {
      await account('passkeyRemove', { id: passkey.id, ...proofArgs(held) })
      close()
      say(t('account_passkeys_removed', passkey.name))
      await passkeys.reload()
    })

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
          disabled={
            runner.busy || !props.ready || passkeys.value === undefined || list.length >= keySlots
          }
          onClick={() => {
            close()
            setProof(startProof(password))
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
                disabled={runner.busy || !props.ready}
                label={t('account_passkeys_removeFor', passkey.name)}
                onClick={() => {
                  close()
                  setProof(startProof(password))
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
            {needed ? (
              <FreshProofField
                value={held}
                onChange={setProof}
                password={password}
                webauthn={webauthn}
              />
            ) : null}
            <div class="actions start">
              <Button
                type="submit"
                kind="primary"
                busy={runner.busy}
                disabled={needed && !proofGiven(held)}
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
        <Group pad>
          <p>
            <span class="strong">{t('account_passkeys_removeTitle', removing.name)}</span>{' '}
            {t('account_passkeys_removeBody')}
          </p>
          <FreshProofField
            value={held}
            onChange={setProof}
            password={password}
            webauthn={webauthn}
          />
          <div class="actions start">
            <Button
              kind="danger"
              busy={runner.busy}
              disabled={!proofGiven(held)}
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
