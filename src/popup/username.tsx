// The username generator in the popup (Kemlock-core docs/username-generator.md): a random word, a plus address, a catch-all
// address, or an alias a service makes. What it is set to, and each service's token, are kept in the vault by the core; a token
// goes in here and never comes back (a settings view says `hasToken` only).
import { useEffect, useRef, useState } from 'preact/hooks'
import {
  Button,
  Group,
  IconButton,
  Notice,
  SelectField,
  Switch,
  TextField,
  useToast,
  useToastBottom,
} from '../shared/ui/components'
import { errorMessage, t } from '../shared/ui/i18n'
import {
  forwarders,
  originsOf,
  usernameKinds,
  type ForwarderId,
  type ForwarderInfo,
  type UsernameKind,
  type UsernameSettings,
  type UsernameSettingsPatch,
} from '../shared/username-api'
import { useCopy } from './copy'
import { ask } from './send'

const kindNames: Record<UsernameKind, string> = {
  word: 'username_kindWord',
  plus: 'username_kindPlus',
  catchall: 'username_kindCatchall',
  forwarded: 'username_kindAlias',
}

/**
 * A username by the saved settings, for a login's own form. An alias is made by a service, so its origin needs the browser's
 * permission. The browser grants one only to a request made in the click's own turn (Firefox refuses it after an await), so the
 * caller loads the settings when its page opens and passes them: the request is then made before this function's first await. With
 * no settings given they are asked for first, and the request may be refused where the gesture is not carried over.
 */
export async function generateForLogin(
  website: string,
  loaded?: UsernameSettings,
): Promise<string> {
  const origins = (settings: UsernameSettings): string[] => {
    if (settings.type !== 'forwarded') return []
    const info = serviceOf(settings)
    return originsOf(info, settings.forwarders[info.id]?.baseUrl ?? '')
  }
  // `request` answers at once for an origin already held, so it is made first, with nothing awaited before it
  const wanted = loaded === undefined ? [] : origins(loaded)
  const early =
    wanted.length === 0
      ? undefined
      : Promise.resolve(chrome.permissions.request({ origins: wanted })).catch(() => false)
  const settings = loaded ?? (await ask('usernameSettings'))
  if (settings.type === 'forwarded') {
    const info = serviceOf(settings)
    const asked = origins(settings)
    const granted =
      early !== undefined
        ? await early
        : asked.length === 0 ||
          (await chrome.permissions.contains({ origins: asked })) ||
          (await Promise.resolve(chrome.permissions.request({ origins: asked })).catch(() => false))
    if (!granted) throw new Error(t('username_accessRefused', info.name))
  }
  const site = website.trim()
  return (await ask('generateUsername', site === '' ? {} : { website: site })).value
}

/** The name of the service that makes the alias, when the saved settings make one; undefined for any other kind. */
export function aliasServiceName(settings: UsernameSettings | undefined): string | undefined {
  return settings?.type === 'forwarded' ? serviceOf(settings).name : undefined
}

/** What the person typed that isn't saved yet: the words, the addresses, and a service's token, base URL and domain. */
interface Draft {
  baseEmail?: string
  catchAllDomain?: string
  token?: string
  baseUrl?: string
  domain?: string
  website: string
}

const emptyDraft: Draft = { website: '' }

function serviceOf(settings: UsernameSettings): ForwarderInfo {
  return forwarders.find((info) => info.id === settings.forwarder) ?? forwarders[0]!
}

/** The patch that saves what is typed (a token field left empty keeps the saved token). */
export function patchOf(settings: UsernameSettings, draft: Draft): UsernameSettingsPatch {
  const patch: UsernameSettingsPatch = {}
  if (draft.baseEmail !== undefined) patch.baseEmail = draft.baseEmail.trim()
  if (draft.catchAllDomain !== undefined) patch.catchAllDomain = draft.catchAllDomain.trim()
  const service: { token?: string; baseUrl?: string; domain?: string } = {}
  if (draft.token !== undefined && draft.token.trim() !== '') service.token = draft.token.trim()
  if (draft.baseUrl !== undefined) service.baseUrl = draft.baseUrl.trim()
  if (draft.domain !== undefined) service.domain = draft.domain.trim()
  if (Object.keys(service).length > 0) {
    const id = settings.forwarder ?? forwarders[0]!.id
    patch.forwarders = { [id]: service }
  }
  return patch
}

function isEmpty(patch: UsernameSettingsPatch): boolean {
  return Object.keys(patch).length === 0
}

export function UsernamePanel(props: { onRecent: () => void }) {
  const [settings, setSettings] = useState<UsernameSettings | null>(null)
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [value, setValue] = useState('')
  const [via, setVia] = useState<string | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [busy, setBusy] = useState(false)
  const [round, setRound] = useState(0)
  const copy = useCopy()
  const say = useToast()
  const recorded = useRef('')
  useToastBottom(76)

  useEffect(() => {
    let alive = true
    ask('usernameSettings').then(
      (loaded) => alive && setSettings(loaded),
      (failure) => alive && setError(errorMessage(failure)),
    )
    return () => {
      alive = false
    }
  }, [])

  const type = settings?.type ?? 'word'
  const service = settings === null ? forwarders[0]! : serviceOf(settings)
  const view = settings?.forwarders[service.id]

  // A word, a plus address and a catch-all address are made here, so they follow the choices at once. An alias is made by a
  // service, so it waits for the button.
  useEffect(() => {
    if (settings === null || type === 'forwarded') return
    if (type === 'plus' && settings.baseEmail === '') return
    if (type === 'catchall' && settings.catchAllDomain === '') return
    let alive = true
    ask('generateUsername').then(
      (made) => {
        if (!alive) return
        setValue(made.value)
        setVia(undefined)
        setError(undefined)
      },
      (failure) => alive && setError(errorMessage(failure)),
    )
    return () => {
      alive = false
    }
  }, [settings, round])

  /** Saves what changed. Settings with no secret go at once; text waits for the button. */
  const save = async (patch: UsernameSettingsPatch): Promise<UsernameSettings | null> => {
    if (isEmpty(patch)) return settings
    const saved = await ask('saveUsernameSettings', { patch })
    setSettings(saved)
    setDraft((now) => ({ website: now.website }))
    return saved
  }

  const change = (patch: UsernameSettingsPatch) => {
    void save(patch).catch((failure) => setError(errorMessage(failure)))
  }

  const text = (shown: string | undefined, saved: string): string => shown ?? saved

  /** A service's origin needs the browser's permission, asked from this press before anything awaits. */
  const access = (): Promise<boolean> => {
    if (settings === null || settings.type !== 'forwarded') return Promise.resolve(true)
    const origins = originsOf(service, draft.baseUrl ?? view?.baseUrl ?? '')
    if (origins.length === 0) return Promise.resolve(true)
    return Promise.resolve(chrome.permissions.request({ origins })).catch(() => false)
  }

  const run = async (mode: 'save' | 'generate') => {
    if (settings === null) return
    const granted = access()
    setBusy(true)
    setError(undefined)
    try {
      const saved = await save(patchOf(settings, draft))
      if (mode === 'save') {
        say(t('username_saved'))
        return
      }
      if (saved?.type !== 'forwarded') {
        setRound((n) => n + 1)
        return
      }
      if (!(await granted)) {
        setError(t('username_accessRefused', service.name))
        return
      }
      const site = draft.website.trim()
      const made = await ask('generateUsername', site === '' ? {} : { website: site })
      setValue(made.value)
      setVia(made.via)
    } catch (failure) {
      setError(errorMessage(failure))
    } finally {
      setBusy(false)
    }
  }

  const copyValue = async () => {
    if (value === '') return
    if (await copy('generatedUsername', 'username', value)) {
      // An alias was kept when the service made it. A word or an address is kept when it is copied, so a new one isn't kept at
      // every press.
      if (via === undefined && recorded.current !== value) {
        recorded.current = value
        const site = draft.website.trim()
        void ask('rememberGenerated', {
          value,
          what: 'username',
          ...(site === '' ? {} : { site }),
        }).catch(() => undefined)
      }
    }
  }

  return (
    <>
      <div class="body generator-body">
        {error !== undefined && <Notice kind="error">{error}</Notice>}
        <Group pad accent>
          <output
            class="generated mono username-output"
            aria-live="polite"
            aria-label={t('username_generated')}
          >
            {value === '' ? <span class="muted">{t('username_nothingYet')}</span> : value}
          </output>
          <div class="strength">
            <span class="grow note-faint">{via === undefined ? '' : t('username_via', via)}</span>
            <IconButton
              icon="copy"
              size={16}
              label={t('popup_copy')}
              disabled={value === ''}
              onClick={() => void copyValue()}
            />
          </div>
        </Group>

        <fieldset class="kind username-kind">
          <legend class="visually-hidden">{t('username_kindLabel')}</legend>
          {usernameKinds.map((kind) => (
            <label key={kind} class={type === kind ? 'choice on' : 'choice'}>
              <input
                type="radio"
                name="username-kind"
                value={kind}
                checked={type === kind}
                disabled={settings === null}
                onChange={() =>
                  change({
                    type: kind,
                    ...(kind === 'forwarded' && settings?.forwarder == null
                      ? { forwarder: service.id }
                      : {}),
                  })
                }
              />
              <span>{t(kindNames[kind])}</span>
            </label>
          ))}
        </fieldset>

        {settings !== null && (
          <Group pad={type !== 'word'}>
            {type === 'word' && (
              <>
                <Switch
                  label={t('username_capitalise')}
                  checked={settings.capitalise}
                  onChange={(capitalise) => change({ capitalise })}
                />
                <Switch
                  label={t('username_addNumber')}
                  checked={settings.includeNumber}
                  onChange={(includeNumber) => change({ includeNumber })}
                />
              </>
            )}
            {type === 'plus' && (
              <>
                <TextField
                  label={t('username_baseEmail')}
                  value={text(draft.baseEmail, settings.baseEmail)}
                  hint={t('username_baseEmailHint')}
                  autocomplete="email"
                  onInput={(baseEmail) => setDraft({ ...draft, baseEmail })}
                />
              </>
            )}
            {type === 'catchall' && (
              <>
                <TextField
                  label={t('username_catchAllDomain')}
                  value={text(draft.catchAllDomain, settings.catchAllDomain)}
                  hint={t('username_catchAllHint')}
                  placeholder="example.com"
                  onInput={(catchAllDomain) => setDraft({ ...draft, catchAllDomain })}
                />
              </>
            )}
            {type === 'forwarded' && (
              <>
                <SelectField
                  stacked
                  label={t('username_service')}
                  value={service.id}
                  options={forwarders.map((info) => ({ value: info.id, label: info.name }))}
                  onChange={(forwarder: ForwarderId) => {
                    setDraft({ website: draft.website })
                    change({ forwarder })
                  }}
                />
                <TextField
                  label={t('username_token')}
                  type="password"
                  mono
                  value={draft.token ?? ''}
                  autocomplete="off"
                  hint={view?.hasToken ? t('username_tokenSaved') : t('username_tokenNone')}
                  onInput={(token) => setDraft({ ...draft, token })}
                  trailing={
                    view?.hasToken ? (
                      <IconButton
                        icon="trash"
                        size={16}
                        label={t('username_tokenRemove')}
                        onClick={() =>
                          change({ forwarders: { [service.id]: { token: '' } } })
                        }
                      />
                    ) : undefined
                  }
                />
                {service.baseUrl && (
                  <TextField
                    label={t('username_baseUrl')}
                    type="url"
                    value={text(draft.baseUrl, view?.baseUrl ?? '')}
                    hint={t('username_baseUrlHint')}
                    placeholder="https://"
                    onInput={(baseUrl) => setDraft({ ...draft, baseUrl })}
                  />
                )}
                {service.domain && (
                  <TextField
                    label={t('username_domain')}
                    value={text(draft.domain, view?.domain ?? '')}
                    hint={t('username_domainHint')}
                    placeholder={service.defaultDomain ?? ''}
                    onInput={(domain) => setDraft({ ...draft, domain })}
                  />
                )}
                <TextField
                  label={t('username_website')}
                  type="url"
                  value={draft.website}
                  hint={t('username_websiteHint')}
                  placeholder="example.com"
                  onInput={(website) => setDraft({ ...draft, website })}
                />
              </>
            )}
          </Group>
        )}
        <p class="note-faint">
          {t(type === 'forwarded' ? 'username_noteAlias' : 'username_noteLocal')}
        </p>
      </div>
      <div class="foot-bar">
        {type === 'forwarded' && (
          <Button disabled={settings === null || busy} onClick={() => void run('save')}>
            {t('username_save')}
          </Button>
        )}
        <Button
          disabled={settings === null}
          busy={busy}
          onClick={() => void run('generate')}
        >
          {t(type === 'forwarded' ? 'username_createAlias' : 'username_generate')}
        </Button>
        <Button kind="primary" class="wide" onClick={props.onRecent}>
          {t('popup_recent')}
        </Button>
      </div>
    </>
  )
}
