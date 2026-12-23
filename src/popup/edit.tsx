// Editing a login in the browser, or starting one from a recently generated password.
import { useEffect, useRef, useState } from 'preact/hooks'
import type { LoginInput } from '../shared/api'
import {
  Button,
  Confirm,
  IconButton,
  Notice,
  PageHeader,
  SelectField,
  TextField,
} from '../shared/ui/components'
import { errorMessage, t } from '../shared/ui/i18n'
import { loadChoices, toOptions } from './choices'
import { codeName } from './codes'
import type { Vault } from './data'
import { hostOf } from './format'
import { FieldsEditor, LinkPicker, useItemExtras, type ExtrasDraft } from './item-extras'
import { moveItem } from './move'
import type { Prefill } from './route'
import { ask } from './send'
import {
  SitesEditor,
  sameSites,
  siteRowsOf,
  siteRulesOf,
  sitesProblem,
  type SiteRow,
} from './site-rules'
import { SpaceField } from './spaces'
import type { UsernameSettings } from '../shared/username-api'
import { changedFrom, overNow, useDraft } from './use-draft'
import { aliasServiceName, generateForLogin } from './username'

export function EditLogin(props: {
  /** The login to change, or null for a new one. */
  id: string | null
  prefill?: Prefill
  vault: Vault
  onBack: () => void
  /** After saving: the saved login's id. */
  onSaved: (id: string) => void
  /** What was typed before the popup closed on this form. */
  restore?: Record<string, unknown>
}) {
  const { vault } = props
  const login = props.id === null ? undefined : vault.logins.find((item) => item.id === props.id)
  // The login as the form started from it: a sync may change `login` while the form is open
  const [opened] = useState(() => login)
  const openedPassword = useRef('')
  // A new login once a save made it, and the space it was put in
  const created = useRef<string | null>(null)
  const placed = useRef('')
  // The form as it starts, and over it what was typed before the popup closed
  const [start] = useState(() => ({
    name: login?.name ?? props.prefill?.name ?? '',
    username: login?.username ?? '',
    password: props.prefill?.password ?? '',
    // A login whose websites are all regular expressions or "never" has rules and no hosts: the rules are what the form starts from
    sites:
      login !== undefined
        ? siteRowsOf(login)
        : siteRowsOf(undefined, props.prefill?.websites ?? []),
    note: login?.note ?? '',
    codeId: login?.codeId ?? '',
    space: props.prefill?.space ?? '',
  }))
  const [kept] = useState(
    () => (props.restore ?? {}) as Partial<typeof start> & { sitesBase?: SiteRow[] } & ExtrasDraft,
  )
  const [name, setName] = useState(kept.name ?? start.name)
  const [username, setUsername] = useState(kept.username ?? start.username)
  const [password, setPassword] = useState(kept.password ?? start.password)
  // Websites from a draft, over those the login holds by now: one added elsewhere stays, one removed there goes
  const [sites, setSites] = useState<SiteRow[]>(() => {
    if (kept.sites === undefined) return start.sites
    const same = (a: SiteRow, b: SiteRow) => a.uri === b.uri && a.match === b.match
    const base = kept.sitesBase ?? start.sites
    return overNow(kept.sites, base, start.sites, {
      made: (mine) => base.find((row) => same(row, mine)),
      held: (was) => start.sites.find((row) => same(row, was)),
      changed: () => false,
      moved: (mine) => mine,
    })
  })
  const extras = useItemExtras(
    'login',
    login === undefined ? null : { kind: 'login', id: login.id },
    login?.fields,
    kept,
  )
  const [note, setNote] = useState(kept.note ?? start.note)
  const [codeId, setCodeId] = useState(kept.codeId ?? start.codeId)
  const [reveal, setReveal] = useState(false)
  // The username settings are loaded when the form opens, so that an alias service's permission can be asked in the click's own turn
  const [usernameSettings, setUsernameSettings] = useState<UsernameSettings>()
  const [confirmAlias, setConfirmAlias] = useState(false)
  useEffect(() => {
    void ask('usernameSettings')
      .then(setUsernameSettings)
      .catch(() => undefined)
  }, [])
  const aliasService = aliasServiceName(usernameSettings)
  // Saving an unread password would erase it, so an existing login saves only once it is read.
  // A password a grant hides is never read here: the form keeps it as it is (docs/plans/add-spaces.md)
  const hidden = login?.space?.passwordHidden === true
  const [space, setSpace] = useState(kept.space ?? start.space)
  const [loaded, setLoaded] = useState(login === undefined || hidden)
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (login === undefined || hidden) return
    let alive = true
    ask('showPassword', { id: login.id }).then(
      (current) => {
        if (!alive) return
        openedPassword.current = current
        if (kept.password === undefined) setPassword(current)
        setLoaded(true)
      },
      (failure) => alive && setError(errorMessage(failure)),
    )
    return () => {
      alive = false
    }
  }, [login?.id])

  const typed = changedFrom(
    { name, username, password, sites, note, codeId, space },
    // A saved login's password is compared with the one read; before it is read, only what was typed differs
    { ...start, password: login === undefined ? start.password : openedPassword.current },
  )
  if (!loaded && kept.password === undefined) delete typed.password
  const endDraft = useDraft('login', props.id ?? created.current, {
    ...typed,
    ...(typed.sites === undefined ? {} : { sitesBase: start.sites }),
    ...extras.changes,
  })
  const cancel = () => {
    endDraft()
    props.onBack()
  }

  if (props.id !== null && login === undefined) {
    return (
      <div class="screen">
        <PageHeader
          title={t('popup_editLogin')}
          onBack={props.onBack}
          backLabel={t('popup_back')}
        />
        <div class="body">
          <Notice>{t('popup_loginGone')}</Notice>
        </div>
      </div>
    )
  }

  const generate = async () => {
    try {
      const made = await ask('generate', { options: toOptions(await loadChoices()) })
      setPassword(made)
      setReveal(true)
      // A form left before Save is gone with the popup: the password it made, and the person may have pasted, is kept
      const first = siteRulesOf(sites).find((rule) => rule.match !== 'regex')
      const site = first === undefined ? '' : hostOf(first.uri)
      void ask('rememberGenerated', {
        value: made,
        what: 'password',
        ...(site === '' ? {} : { site }),
      }).catch(() => undefined)
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }

  const generateUsername = async () => {
    try {
      const first = siteRulesOf(sites).find((rule) => rule.match !== 'regex')
      setUsername(
        await generateForLogin(first === undefined ? '' : hostOf(first.uri), usernameSettings),
      )
      setError(undefined)
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }

  /** What a save sends for these values of the form. */
  const inputFrom = (form: {
    name: string
    username: string
    password: string
    sites: SiteRow[]
    note: string
  }): LoginInput => {
    const rules = siteRulesOf(form.sites)
    return {
      name:
        form.name.trim() !== ''
          ? form.name.trim()
          : rules[0] !== undefined
            ? hostOf(rules[0].uri)
            : form.username.trim(),
      username: form.username.trim(),
      password: hidden ? '' : form.password,
      ...(hidden ? { keepPassword: true } : {}),
      // Websites nobody changed are not sent again (the login keeps its rules as they are); changed ones go as rules, and a regular
      // expression is no address to match a host with: only the rules carry it
      ...(opened !== undefined && sameSites(form.sites, opened)
        ? { websites: opened.websites }
        : {
            websites: rules.filter((rule) => rule.match !== 'regex').map((rule) => rule.uri),
            websiteRules: rules,
          }),
      note: form.note.trim() === '' ? undefined : form.note,
      // The vault's tags are shown, never changed: they go back as they came.
      tags: opened?.tags,
    }
  }

  const save = async () => {
    if (username.trim() === '' && password === '' && !hidden) {
      setError(t('popup_needsSecret'))
      return
    }
    const problem = sitesProblem(sites) ?? extras.problem
    if (problem !== undefined) {
      setError(problem)
      return
    }
    const input: LoginInput = {
      ...inputFrom({ name, username, password, sites, note }),
      ...(opened === undefined
        ? {}
        : {
            base: inputFrom({
              name: opened.name,
              username: opened.username,
              password: openedPassword.current,
              sites: siteRowsOf(opened),
              note: opened.note ?? '',
            }),
          }),
      ...extras.members(),
    }
    setBusy(true)
    setError(undefined)
    try {
      // A new login that was saved but not placed is the one a second try changes, not another copy
      const saved = await ask('saveLogin', { id: props.id ?? created.current, input })
      // Placing it in a space may give it a new id
      let id = saved.id
      if (props.id === null) {
        created.current = id
        if (space !== placed.current) {
          const target = space === '' ? null : space
          id = await moveItem({ itemKind: 'login', id, space: target })
          created.current = id
          placed.current = space
        }
      }
      // A code link nobody changed here is left as it is now
      const before = login?.codeId ?? ''
      if ((opened?.codeId ?? '') !== codeId && before !== codeId) {
        if (before !== '') await ask('linkCode', { codeId: before, loginId: null })
        if (codeId !== '') await ask('linkCode', { codeId, loginId: id })
      }
      endDraft()
      await vault.reload()
      props.onSaved(id)
    } catch (failure) {
      // Held in the vault until the browser takes it: typing it again would make it twice
      if (failure instanceof Error && failure.message === 'notStored') endDraft()
      setError(errorMessage(failure))
      setBusy(false)
    }
  }

  const choices = vault.codes.filter(
    (code) => code.loginId === undefined || code.loginId === login?.id,
  )

  return (
    <div class="screen">
      <PageHeader
        title={props.id === null ? t('popup_newLogin') : t('popup_editLogin')}
        onBack={cancel}
        backLabel={t('popup_back')}
      />
      <form
        class="form"
        onSubmit={(event) => {
          event.preventDefault()
          void save()
        }}
      >
        <div class="body form-body">
          {error !== undefined && <Notice kind="error">{error}</Notice>}
          <TextField label={t('popup_fieldName')} value={name} onInput={setName} />
          <SitesEditor value={sites} onChange={setSites} />
          <TextField
            label={t('popup_fieldUsername')}
            value={username}
            autocomplete="off"
            onInput={setUsername}
            trailing={
              <IconButton
                icon={aliasService === undefined ? 'refresh' : 'link'}
                size={16}
                label={
                  aliasService === undefined ? t('username_generateFor') : t('username_createAlias')
                }
                onClick={() =>
                  aliasService === undefined ? void generateUsername() : setConfirmAlias(true)
                }
              />
            }
          />
          {!hidden && (
            <div class="password-edit">
              <TextField
                class="grow"
                label={t('popup_fieldPassword')}
                value={password}
                mono
                type={reveal ? 'text' : 'password'}
                autocomplete="new-password"
                readOnly={!loaded}
                onInput={setPassword}
                trailing={
                  <IconButton
                    icon={reveal ? 'eyeOff' : 'eye'}
                    label={reveal ? t('popup_hide') : t('popup_show')}
                    pressed={reveal}
                    onClick={() => setReveal((value) => !value)}
                  />
                }
              />
              <Button class="tall" disabled={!loaded} onClick={() => void generate()}>
                {t('popup_generate')}
              </Button>
            </div>
          )}
          {hidden && <p class="muted">{t('spaces_passwordHiddenEdit')}</p>}
          <TextField label={t('popup_fieldNote')} value={note} multiline onInput={setNote} />
          <FieldsEditor {...extras.fieldsProps} secretsHidden={hidden} />
          {props.id === null && <SpaceField value={space} onChange={setSpace} />}
          <SelectField
            stacked
            label={t('popup_twoStepCode')}
            value={codeId}
            options={[
              { value: '', label: t('popup_noCodeLinked') },
              ...choices.map((code) => ({
                value: code.id,
                label: `${codeName(code)} · ${code.account}`,
              })),
            ]}
            onChange={setCodeId}
          />
          <LinkPicker {...extras.linkProps} />
        </div>
        <div class="foot-bar">
          <Button tall onClick={cancel}>
            {t('popup_cancel')}
          </Button>
          <Button
            kind="primary"
            tall
            type="submit"
            busy={busy}
            disabled={!loaded || extras.loading}
          >
            {t('popup_save')}
          </Button>
        </div>
      </form>
      {confirmAlias && aliasService !== undefined && (
        <Confirm
          title={t('username_aliasConfirmTitle')}
          body={t('username_aliasConfirmBody', aliasService)}
          confirmLabel={t('username_aliasConfirmYes')}
          cancelLabel={t('popup_cancel')}
          onCancel={() => setConfirmAlias(false)}
          onConfirm={() => {
            setConfirmAlias(false)
            void generateUsername()
          }}
        />
      )}
    </div>
  )
}
