// The popup: the lock screen while the vault is locked, otherwise a stack of pages over Home.
import type { ComponentChild } from 'preact'
import { useCallback, useEffect, useRef, useState } from 'preact/hooks'
import type { PopupView } from '../shared/api'
import { Notice, useLoad, useOnReturn } from '../shared/ui/components'
import { errorMessage, t } from '../shared/ui/i18n'
import { useVaultLock } from '../shared/vault-lock'
import { AddCode } from './add-code'
import { BackupCodesPage } from './backup-codes'
import { CardPage, EditCard } from './card-page'
import { BackupEditPage, CodeEditPage } from './code-edit'
import { rememberClipboardSeconds } from './copy'
import { loadVault, type Vault } from './data'
import { EditLogin } from './edit'
import { EditFile } from './file-edit'
import { FillConfirmHost } from './fill-confirm'
import { FilePage } from './file-page'
import { Generator } from './generator'
import { HealthPage } from './health'
import { Home, homeStart, type HomeUi } from './home'
import { EditIdentity, IdentityPage } from './identity-page'
import { KeysScreen } from './keys'
import { LockScreen } from './lock'
import { requestedTab, returnsAfterUnlock } from './links'
import { LoginPage } from './login-page'
import { EditNote, NotePage } from './note-page'
import { PasskeyPage } from './passkeys'
import { Recent } from './recent'
import { dropDraft, readDraft, type DraftForm, type FormDraft } from '../shared/drafts'
import type { Route } from './route'
import { ask, lockedEvent, notStoredEvent } from './send'
import { SendPage } from './send-page'
import { SendsPage } from './sends'
import { SettingsPage } from './settings'
import { SpacesPage } from './spaces'
import { returnToPage, surface, useFrontTabChanges, useWide } from './surface'
import { isToolsRoute } from './tools/routes'
import { ToolsRouter } from './tools/router'
import { TrashPage } from './trash'

/** `popup` as the background will take it: `PageApi.popup(args?: { tabId?: number })`. */

function Unlocked(props: {
  view: PopupView
  notice?: string
  onLocked: () => void
  onRemoved: () => void
  /** The browser didn't store a change: the state is asked for again, for Home to say so. */
  onNotStored: () => void
}) {
  const loaded = useLoad(loadVault)
  // The vault again when the person comes back to this page: another tab may have changed it meanwhile
  useOnReturn(() => void loaded.reload())
  const [stack, setStack] = useState<Route[]>([{ name: 'home' }])
  const [homeUi, setHomeUi] = useState<HomeUi>(homeStart)
  // Bumped by each choice made on Home in the two panes: the page it opens is mounted afresh, as a page that keeps what it was given
  // when it mounted (the keys screens' start, an edit page's fields) would otherwise stay as the last one left it
  const [choice, setChoice] = useState(0)
  const route = stack[stack.length - 1] ?? { name: 'home' }
  const go = (next: Route) => setStack((previous) => [...previous, next])
  // A move gave the item of a page a new id: the pages on the old one go on under it, wherever the person is by now
  const follow = (from: string, next: Route) =>
    setStack((previous) =>
      previous.map((at) => (at.name === next.name && 'id' in at && at.id === from ? next : at)),
    )
  const back = () =>
    setStack((previous) => (previous.length > 1 ? previous.slice(0, -1) : previous))
  const { tab } = props.view
  // A tab or a panel with room shows the list and the item side by side (shell.css)
  const wide = useWide()

  // A code an image's right-click menu read waits for the vault to open: it opens Add a code as found (a migration goes to the
  // transfer tab instead, which asks for it itself)
  useEffect(() => {
    ask('takeImageCode', { which: 'link' }).then(
      (taken) => {
        if (taken !== null && taken.kind === 'link')
          setStack((previous) => [...previous, { name: 'addCode', prefill: taken.preview }])
      },
      () => undefined,
    )
  }, [])

  // A form the popup closed on, offered again while Home shows
  const atHome = route.name === 'home'
  const [kept, setKept] = useState<FormDraft | null>(null)
  useEffect(() => {
    if (!atHome) return
    let alive = true
    void readDraft().then((draft) => alive && setKept(draft))
    return () => {
      alive = false
    }
  }, [atHome])

  // The disk is full: the change is in the vault but not stored. What made it closes, so that a second press can't make the item
  // again, and Home shows it with what happened
  useEffect(() => {
    const onNotStored = () => {
      setStack([{ name: 'home' }])
      void loaded.reload()
      props.onNotStored()
    }
    window.addEventListener(notStoredEvent, onNotStored)
    return () => window.removeEventListener(notStoredEvent, onNotStored)
  }, [])

  if (loaded.value === undefined) {
    return loaded.error !== undefined ? (
      <main class="screen pad">
        <Notice kind="error">{loaded.error}</Notice>
      </main>
    ) : (
      <div class="screen pad muted" role="status">
        {t('popup_loading')}
      </div>
    )
  }

  const vault: Vault = { ...loaded.value, reload: loaded.reload }
  rememberClipboardSeconds(vault.settings.clipboardSeconds)

  const lock = () =>
    void ask('lock').then(props.onLocked, () => {
      props.onLocked()
    })

  /** What Home offers of a form left half filled; nothing for an entry that is gone or may no longer be edited. */
  const draftOffer = (onRoute: (next: Route) => void) => {
    if (kept === null || !atHome) return {}
    const { form, id, values: restore } = kept
    const lists: Record<DraftForm, readonly { id: string; space?: object }[]> = {
      login: vault.logins,
      note: vault.notes,
      card: vault.cards,
      identity: vault.identities,
      // Only ever a new service's codes: there is no entry to look for
      backup: [],
    }
    const editable = (entry: { space?: object }) =>
      (entry.space as { canEdit?: boolean } | undefined)?.canEdit !== false
    if (id !== null && !lists[form].some((entry) => entry.id === id && editable(entry))) return {}
    const names = {
      login: 'edit',
      note: 'noteEdit',
      card: 'cardEdit',
      identity: 'identityEdit',
    } as const
    const route: Route =
      form === 'backup' ? { name: 'addBackup', restore } : { name: names[form], id, restore }
    return {
      draft: {
        form,
        onContinue: () => {
          setKept(null)
          onRoute(route)
        },
        onDiscard: () => {
          setKept(null)
          void dropDraft(form, id)
        },
      },
    }
  }

  // The list: Home, over which `onRoute` opens a page
  const home = (onRoute: (next: Route) => void) => (
    <Home
      vault={vault}
      tab={tab}
      ui={homeUi}
      onUi={setHomeUi}
      notice={
        props.view.state.storageFailed === true
          ? t('popup_notStored')
          : (props.notice ??
            (props.view.state.syncNotice === undefined ? undefined : t('popup_syncRemoved')))
      }
      onRoute={onRoute}
      onLock={lock}
      {...draftOffer(onRoute)}
    />
  )

  // A page over Home, or Home itself for a route with none
  const page = (route: Route): ComponentChild => {
    // Added by tools: the vault tools' pages
    if (isToolsRoute(route))
      return <ToolsRouter route={route} vault={vault} onBack={back} go={go} />

    switch (route.name) {
      case 'login':
        return (
          <LoginPage
            key={route.id}
            id={route.id}
            vault={vault}
            tab={tab}
            onBack={back}
            onRoute={go}
            onMoved={(id) => follow(route.id, { name: 'login', id })}
          />
        )
      case 'passkey':
        return (
          <PasskeyPage
            key={route.id}
            id={route.id}
            vault={vault}
            onBack={back}
            onRoute={go}
            onMoved={(id) => follow(route.id, { name: 'passkey', id })}
          />
        )
      case 'edit':
        return (
          <EditLogin
            id={route.id}
            {...(route.restore === undefined ? {} : { restore: route.restore })}
            prefill={route.prefill}
            vault={vault}
            onBack={back}
            onSaved={(id) => setStack([{ name: 'home' }, { name: 'login', id }])}
          />
        )
      case 'addCode':
        // Reading a code from the page in front needs the page to be what the window shows: not from a tab of the vault's own
        return (
          <AddCode
            vault={vault}
            tab={surface() === 'tab' ? undefined : tab}
            onBack={back}
            // Home opens on Logins: the list the new code is in is the one to come back to
            onAdded={() => setHomeUi({ ...homeStart, list: 'codes' })}
            prefill={route.prefill}
          />
        )
      case 'health':
        return (
          <HealthPage
            vault={vault}
            onBack={back}
            onOpenLogin={(id) => go({ name: 'login', id })}
            onOpenKey={(start) => go({ name: 'keys', start })}
            onOpenCard={(id) => go({ name: 'card', id })}
            onOpenIdentity={(id) => go({ name: 'identity', id })}
            onSettings={() => go({ name: 'settings' })}
            onBreaches={() => go({ name: 'breaches' })}
          />
        )
      case 'backupCodes':
        return <BackupCodesPage vault={vault} onBack={back} onRoute={go} />
      case 'generator':
        return <Generator onBack={back} onRecent={() => go({ name: 'recent' })} />
      case 'recent':
        return (
          <Recent onBack={back} onSave={(prefill) => go({ name: 'edit', id: null, prefill })} />
        )
      case 'trash':
        return <TrashPage vault={vault} onBack={back} />
      case 'settings':
        return <SettingsPage vault={vault} tab={tab} onBack={back} onRemoved={props.onRemoved} />
      case 'spaces':
        return <SpacesPage vault={vault} open={route.open} onBack={back} onRoute={go} />
      // Added by sends (begin)
      case 'sends':
        return <SendsPage onBack={back} onRoute={go} />
      case 'send':
        return <SendPage id={route.id} vault={vault} onBack={back} />
      // Added by sends (end)
      case 'keys':
        return <KeysScreen start={route.start} onBack={back} />
      // Notes, cards and identities: after a save the new page replaces the edit page over Home
      case 'note':
        return <NotePage id={route.id} vault={vault} onBack={back} onRoute={go} />
      case 'noteEdit':
        return (
          <EditNote
            id={route.id}
            {...(route.restore === undefined ? {} : { restore: route.restore })}
            vault={vault}
            onBack={back}
            onSaved={(id) => setStack([{ name: 'home' }, { name: 'note', id }])}
          />
        )
      case 'card':
        return <CardPage id={route.id} vault={vault} tab={tab} onBack={back} onRoute={go} />
      case 'cardEdit':
        return (
          <EditCard
            id={route.id}
            {...(route.restore === undefined ? {} : { restore: route.restore })}
            vault={vault}
            onBack={back}
            onSaved={(id) => setStack([{ name: 'home' }, { name: 'card', id }])}
          />
        )
      case 'identity':
        return <IdentityPage id={route.id} vault={vault} tab={tab} onBack={back} onRoute={go} />
      case 'identityEdit':
        return (
          <EditIdentity
            id={route.id}
            {...(route.restore === undefined ? {} : { restore: route.restore })}
            vault={vault}
            onBack={back}
            onSaved={(id) => setStack([{ name: 'home' }, { name: 'identity', id }])}
          />
        )
      // Files: after a save the file's page replaces the edit page over Home
      case 'file':
        return <FilePage id={route.id} onBack={back} onRoute={go} />
      case 'fileEdit':
        return (
          <EditFile
            id={route.id}
            onBack={back}
            onSaved={(id) => setStack([{ name: 'home' }, { name: 'file', id }])}
          />
        )
      // The edit pages of an MFA code and of a service's backup codes
      case 'codeEdit':
        return <CodeEditPage id={route.id} vault={vault} onBack={back} onSaved={back} />
      case 'backupEdit':
        return <BackupEditPage id={route.id} vault={vault} onBack={back} onSaved={back} />
      default:
        return home(go)
    }
  }

  if (wide) {
    // Home is the list and stays; what it opens replaces the item beside it, and the item's own pages stack over it
    return (
      <div class="two-pane">
        <div class="pane-list">
          {home((next) => {
            setChoice((previous) => previous + 1)
            setStack([{ name: 'home' }, next])
          })}
        </div>
        <div class="pane-detail" key={choice}>
          {route.name === 'home' ? (
            <div class="pane-empty" role="status">
              {t('shell_pickItem')}
            </div>
          ) : (
            page(route)
          )}
        </div>
      </div>
    )
  }
  return page(route)
}

export function App() {
  const [view, setView] = useState<PopupView | undefined>()
  const [error, setError] = useState<string | undefined>()
  const [notice, setNotice] = useState<string | undefined>()

  const refresh = useCallback(async () => {
    try {
      const tabId = requestedTab()
      const where = surface()
      // Opened as a tab (the browser tests): the background answers for that tab, not the one in front. A vault page in a tab or
      // the side panel says so, and is answered for the page beside it.
      setView(
        await ask('popup', {
          ...(tabId === undefined ? {} : { tabId }),
          ...(where === 'popup' ? {} : { surface: where }),
        }),
      )
      setError(undefined)
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }, [])

  // The vault locked (auto-lock, sleep, the lock button in another window): the lock screen replaces the pages at once, before the
  // background has answered again, so nothing decrypted stays on screen. The check is for a popup that missed the message.
  useVaultLock(
    () => {
      setNotice(undefined)
      setView((previous) =>
        previous === undefined
          ? previous
          : { ...previous, state: { ...previous.state, unlocked: false } },
      )
      void refresh()
    },
    async () => (await ask('pageState')).unlocked,
  )

  // A tab or a panel is about the page beside it: when another comes to the front, the view follows (not a use of Klavidor, so the idle
  // time doesn't start over)
  useFrontTabChanges(
    useCallback(() => {
      const tabId = requestedTab()
      const where = surface()
      ask('popup', {
        ...(tabId === undefined ? {} : { tabId }),
        surface: where,
        refresh: true,
      }).then(setView, () => undefined)
    }, []),
  )

  // The vault opened in another page (the toolbar popup) while this tab or panel showed the lock screen: it shows the vault once the
  // person comes back to it
  useOnReturn(() => {
    if (view !== undefined && !view.state.unlocked) void refresh()
  })

  useEffect(() => {
    void refresh()
    // A call the background refused because the vault locked meanwhile (auto-lock, sleep).
    const onLocked = () => {
      setNotice(undefined)
      void refresh()
    }
    window.addEventListener(lockedEvent, onLocked)
    return () => window.removeEventListener(lockedEvent, onLocked)
  }, [refresh])

  // Opened in a tab to unlock for a page's list: once the vault opens, the person goes back to that page
  const sawLocked = useRef(false)
  const opened = view?.state.exists === true && view.state.unlocked
  useEffect(() => {
    if (view === undefined || !returnsAfterUnlock()) return
    if (!opened) sawLocked.current = true
    else if (sawLocked.current) {
      sawLocked.current = false
      const tabId = requestedTab()
      if (tabId !== undefined) void returnToPage(tabId)
    }
  }, [view, opened])

  if (view === undefined) {
    return error !== undefined ? (
      <main class="screen pad">
        <Notice kind="error">{error}</Notice>
      </main>
    ) : (
      <div class="screen pad muted" role="status">
        {t('popup_loading')}
      </div>
    )
  }

  if (!view.state.exists || !view.state.unlocked) {
    return (
      <LockScreen
        state={view.state}
        onUnlocked={(wrongBefore) => {
          setNotice(wrongBefore > 0 ? t('popup_wrongBefore', wrongBefore) : undefined)
          void refresh()
        }}
        onRemoved={() => void refresh()}
      />
    )
  }

  return (
    <>
      <Unlocked
        view={view}
        notice={notice}
        onLocked={() => {
          setNotice(undefined)
          void refresh()
        }}
        onRemoved={() => void refresh()}
        onNotStored={() => void refresh()}
      />
      <FillConfirmHost />
    </>
  )
}
