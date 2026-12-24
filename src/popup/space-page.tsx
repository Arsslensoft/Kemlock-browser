// A space's page (docs/plans/add-spaces.md): its items by kind, its members, collections and grants, the policies and keys its chain
// records, and what the server holds back. Every action is offered where the verified chain says this account may make it, and
// the core checks it again: nothing here decides who may do what.
import { useState } from 'preact/hooks'
import type {
  CollectionPermission,
  HeldContentView,
  HeldItemView,
  HeldRow,
  SpaceCollectionView,
  SpaceItemKind,
  SpaceItemView,
  SpaceMemberView,
  SpaceRow,
  SpaceView,
} from '../shared/spaces-api'
import {
  Badge,
  Button,
  Confirm,
  Group,
  Notice,
  PageHeader,
  Section,
  SelectField,
  TextField,
  useLoad,
  useToast,
} from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import type { Vault } from './data'
import type { Route } from './route'
import { moveItem } from './move'
import { RowList } from './rows'
import { ask } from './send'
import { Digits } from './space-contact'
import { RestoreReview } from './space-restore'
import { MissingFileChoice } from './missing-file'
import { kindOrder, kindText, memberText, problemText, roleText, spaceError } from './spaces-ui'

const permissions: CollectionPermission[] = [
  'view',
  'view-hide-passwords',
  'edit',
  'edit-hide-passwords',
  'manage',
]
const permissionText: Record<CollectionPermission, string> = {
  view: 'spaces_permView',
  'view-hide-passwords': 'spaces_permViewHidden',
  edit: 'spaces_permEdit',
  'edit-hide-passwords': 'spaces_permEditHidden',
  manage: 'spaces_permManage',
}

/** What each confirmed action on a WebDAV space's copy asks of the background, and what it tells when done. */
const copyActions = {
  move: { kind: 'moveDavSpace', done: 'spaces_moved' },
  close: { kind: 'closeDavCopy', done: 'spaces_copyClosedDone' },
  merge: { kind: 'mergeDavSpace', done: 'spaces_mergeDone' },
  delete: { kind: 'deleteDavFile', done: 'spaces_copyDeleted' },
} as const

export function SpacePage(props: {
  id: string
  dav: boolean
  vault: Vault
  onBack: () => void
  onLeft: () => void
  onRoute: (route: Route) => void
  onContact: () => void
}) {
  // The server's copy ends before what this browser saw: it is read, and accepted or not, before anything else
  const [restored, setRestored] = useState(false)
  const loaded = useLoad<SpaceView | undefined>(async () => {
    if (props.dav) return undefined
    try {
      const space = await ask('space', { id: props.id })
      setRestored(false)
      return space
    } catch (error) {
      setRestored(error instanceof Error && error.message === 'space_sync_rolledBack')
      throw new Error(spaceError(error), { cause: error })
    }
  }, [props.id, props.dav])
  // The WebDAV space's own row, which says where its copy on Klavidor Server stands
  const davRow = useLoad<{ row?: SpaceRow; available: boolean }>(async () => {
    if (!props.dav) return { available: false }
    try {
      const spaces = await ask('spaces', { refresh: false })
      return { row: spaces.webdav.find((row) => row.id === props.id), available: spaces.available }
    } catch {
      return { available: false }
    }
  }, [props.id, props.dav])
  const say = useToast()
  const [busy, setBusy] = useState(false)
  const [asking, setAsking] = useState<keyof typeof copyActions | 'leave' | undefined>()
  const [confirming, setConfirming] = useState<SpaceMemberView | undefined>()
  // A change to a member that can't be taken back with one click waits for a yes
  const [changing, setChanging] = useState<{
    title: string
    body: string
    label: string
    run: () => void
  }>()
  const [inviting, setInviting] = useState(false)
  const [adding, setAdding] = useState(false)
  const view = loaded.value

  /** One change, then the page and the vault's lists again. */
  const act = async (work: () => Promise<unknown>, done?: string): Promise<boolean> => {
    setBusy(true)
    try {
      await work()
      await props.vault.reload()
      await loaded.reload()
      await davRow.reload()
      if (done !== undefined) say(done)
      return true
    } catch (error) {
      say(spaceError(error))
      return false
    } finally {
      setBusy(false)
    }
  }

  // The items of the space, from the vault's own lists when the space is a WebDAV one (it has no chain to ask)
  const davItems: SpaceItemView[] = props.dav
    ? [
        ...props.vault.logins
          .filter((login) => login.space?.id === props.id)
          .map((login) => ({
            id: login.id,
            kind: 'login' as const,
            name: login.name,
            canEdit: true,
          })),
        ...props.vault.codes
          .filter((code) => code.space?.id === props.id)
          .map((code) => ({
            id: code.id,
            kind: 'code' as const,
            name: code.issuer === '' ? code.account : code.issuer,
            canEdit: true,
          })),
        ...props.vault.backups
          .filter((backup) => backup.space?.id === props.id)
          .map((backup) => ({
            id: backup.serviceId,
            kind: 'backupCodes' as const,
            name: backup.issuer,
            canEdit: true,
          })),
      ]
    : []
  const items = props.dav ? davItems : (view?.items ?? [])
  const name =
    view?.name ??
    props.vault.logins.find((l) => l.space?.id === props.id)?.space?.name ??
    t('spaces_title')

  /** Items that don't open, which a replacement waits on the person's word to set aside. */
  const [unreadable, setUnreadable] = useState<{ id: string; name: string }[] | undefined>()

  /** The keys the chain marks, replaced and the items under them written again; a stopped run picks up where it left off when run again. */
  const replaceKeys = (hold?: string[]) =>
    void (async () => {
      setBusy(true)
      setUnreadable(undefined)
      try {
        const done = await ask('spaceReplaceKeys', { id: props.id, hold })
        if (done.unreadable !== undefined && done.unreadable.length > 0) {
          setUnreadable(done.unreadable)
          return
        }
        await loaded.reload()
        await props.vault.reload()
        say(
          [
            t(done.left > 0 ? 'spaces_keysPartly' : 'spaces_keysReplaced'),
            ...(done.reportStale ? [t('spaces_reportStale')] : []),
          ].join(' '),
        )
      } catch (error) {
        say(`${spaceError(error)} ${t('spaces_keysFailed')}`)
      } finally {
        setBusy(false)
      }
    })()

  /** One action on the WebDAV copy of a space, after the person confirmed it. */
  const copyAction = (
    kind: 'moveDavSpace' | 'closeDavCopy' | 'mergeDavSpace' | 'deleteDavFile',
    done: string,
  ) => {
    setAsking(undefined)
    void act(() => ask(kind, { id: props.id }), done)
  }

  const leave = () =>
    void (async () => {
      setBusy(true)
      try {
        await ask(props.dav ? 'leaveDavSpace' : 'spaceLeave', { id: props.id })
        props.onLeft()
      } catch (error) {
        say(spaceError(error))
        setBusy(false)
        setAsking(undefined)
      }
    })()

  return (
    <div class="screen">
      <PageHeader title={name} onBack={props.onBack} backLabel={t('popup_back')}>
        {view !== undefined && <Badge kind="accent">{roleText(view.role)}</Badge>}
      </PageHeader>
      {unreadable !== undefined && (
        <div class="login-confirm">
          <Confirm
            title={t('spaces_asideTitle', unreadable.length)}
            body={t('spaces_asideBody', asideNames(unreadable))}
            confirmLabel={t('spaces_asideConfirm')}
            cancelLabel={t('popup_cancel')}
            danger
            busy={busy}
            onCancel={() => setUnreadable(undefined)}
            onConfirm={() => replaceKeys(unreadable.map((item) => item.id))}
          />
        </div>
      )}
      {asking === 'leave' && (
        <div class="login-confirm">
          <Confirm
            title={t('spaces_leaveTitle', name)}
            body={t('spaces_leaveBody')}
            confirmLabel={t('spaces_leave')}
            cancelLabel={t('popup_cancel')}
            danger
            busy={busy}
            onCancel={() => setAsking(undefined)}
            onConfirm={leave}
          />
        </div>
      )}
      {davRow.value?.row !== undefined && asking !== undefined && asking !== 'leave' && (
        <div class="login-confirm">
          <DavConfirm
            action={asking}
            row={davRow.value.row}
            busy={busy}
            onCancel={() => setAsking(undefined)}
            onConfirm={() =>
              copyAction(
                copyActions[asking].kind,
                t(copyActions[asking].done, davRow.value?.row?.name ?? ''),
              )
            }
          />
        </div>
      )}
      <div class="body tight space-page">
        {restored ? (
          <RestoreReview id={props.id} onAccepted={() => void loaded.reload()} />
        ) : (
          loaded.error !== undefined && <Notice kind="error">{loaded.error}</Notice>
        )}
        {/* A moved space has no server page here: what a restore changed is read and accepted in the app */}
        {['spaceRolledBack', 'spaceMembersReturned'].includes(davRow.value?.row?.problem ?? '') && (
          <Notice kind="warn">{t('spaces_restored_inApp')}</Notice>
        )}
        {davRow.value?.row?.canRestartFile === true && (
          <>
            <Notice kind="warn">{problemText('missing')}</Notice>
            <MissingFileChoice
              busy={busy}
              onRestart={() => void act(() => ask('restartSyncFile', { space: props.id }))}
            />
          </>
        )}
        {loaded.loading && !props.dav && view === undefined && loaded.error === undefined && (
          <p class="muted" role="status">
            {t('popup_loading')}
          </p>
        )}

        {view !== undefined && (
          <>
            {view.homeAway !== undefined && (
              <Notice kind="warn">{t('spaces_homeAway', view.homeAway)}</Notice>
            )}
            {!view.compared && (
              <Notice kind="warn">
                {t('spaces_notCompared')}{' '}
                <button type="button" class="link-btn" onClick={props.onContact}>
                  {t('spaces_compareNow')}
                </button>
              </Notice>
            )}
            {view.memberStatus === 'invited' || view.memberStatus === 'accepted' ? (
              <Notice>{t('spaces_waiting')}</Notice>
            ) : null}
            {view.keys.needReplacing && (
              <Notice kind="warn">
                {view.keys.canReplace ? t('spaces_keysNeedYou') : t('spaces_keysNeed')}
              </Notice>
            )}
            {view.keys.itemsUnderOldKey > 0 && (
              <Notice kind="warn">{t('spaces_keysUnfinished')}</Notice>
            )}
            {view.keys.canReplace && (
              <div class="actions start">
                <Button kind="primary" busy={busy} onClick={() => replaceKeys()}>
                  {busy
                    ? t('spaces_keysReplacing')
                    : t(view.keys.needReplacing ? 'spaces_keysReplace' : 'spaces_keysFinish')}
                </Button>
              </div>
            )}
            {(view.returned ?? []).map((member) => (
              <Notice key={member.id} kind="warn">
                <p>
                  {t(
                    member.unchecked === true ? 'spaces_returnedUnchecked' : 'spaces_returned',
                    member.name,
                  )}
                </p>
                <div class="actions start">
                  <Button
                    busy={busy}
                    onClick={() =>
                      void act(() => ask('spaceKeepReturned', { id: props.id, member: member.id }))
                    }
                  >
                    {t('spaces_returnedKeep')}
                  </Button>
                </div>
              </Notice>
            ))}
            {view.accountRecovery && <Notice>{t('spaces_recoveryNotice')}</Notice>}
          </>
        )}

        {props.dav && davRow.value?.row?.status !== 'moved' && (
          <p class="muted">{t('spaces_davHelp')}</p>
        )}

        {(view?.compared === true || props.dav) && (
          <Section title={t('spaces_itemsTitle')}>
            <ItemsByKind
              items={items}
              busy={busy}
              onOpen={(item) =>
                props.onRoute(
                  item.kind === 'passkey'
                    ? { name: 'passkey', id: item.id }
                    : { name: 'login', id: item.id },
                )
              }
              onOut={(item) =>
                void act(
                  () => moveItem({ itemKind: item.kind, id: item.id, space: null }),
                  t('spaces_movedOut'),
                )
              }
            />
            <div class="actions start">
              <Button
                icon="plus"
                onClick={() =>
                  props.onRoute({
                    name: 'edit',
                    id: null,
                    prefill: { name: '', password: '', websites: [], space: props.id },
                  })
                }
              >
                {t('spaces_newLogin')}
              </Button>
              <Button icon="arrowRight" onClick={() => setAdding((value) => !value)}>
                {t('spaces_addExisting')}
              </Button>
            </div>
            {adding && (
              <AddExisting
                vault={props.vault}
                space={props.id}
                collections={view?.collections ?? []}
                busy={busy}
                onMove={(kind, id, collection) =>
                  void act(
                    () =>
                      moveItem({
                        itemKind: kind,
                        id,
                        space: props.id,
                        ...(collection === '' ? {} : { collection }),
                      }),
                    t('spaces_movedIn'),
                  ).then((ok) => ok && setAdding(false))
                }
              />
            )}
          </Section>
        )}

        {view !== undefined && view.compared && (
          <>
            <Section title={t('spaces_membersTitle')}>
              <Group>
                {view.members.map((member) => (
                  <MemberRow
                    key={member.id}
                    member={member}
                    busy={busy}
                    onConfirm={() => setConfirming(member)}
                    onRole={(role) => {
                      const change = () =>
                        void act(
                          () => ask('spaceRole', { id: props.id, member: member.id, role }),
                          t('spaces_roleChanged'),
                        )
                      if (role !== 'owner' && member.role !== 'owner') return change()
                      setChanging({
                        title: t('spaces_roleTitle', member.name, roleText(role)),
                        body: t(role === 'owner' ? 'spaces_roleOwnerBody' : 'spaces_roleDownBody'),
                        label: t('spaces_roleChange'),
                        run: change,
                      })
                    }}
                    onRemove={() => {
                      const pending = member.status === 'invited' || member.status === 'accepted'
                      setChanging({
                        title: t(
                          pending ? 'spaces_revokeTitle' : 'spaces_removeTitle',
                          member.name,
                        ),
                        body: t(pending ? 'spaces_revokeBody' : 'spaces_removeBody'),
                        label: t(pending ? 'spaces_revoke' : 'spaces_remove'),
                        run: () =>
                          void act(
                            () => ask('spaceRemove', { id: props.id, member: member.id }),
                            pending ? t('spaces_revoked') : t('spaces_removed'),
                          ),
                      })
                    }}
                    onResend={() =>
                      void act(
                        () => ask('spaceResend', { id: props.id, member: member.id }),
                        t('spaces_resent'),
                      )
                    }
                  />
                ))}
              </Group>
              {changing !== undefined && (
                <Confirm
                  title={changing.title}
                  body={changing.body}
                  confirmLabel={changing.label}
                  cancelLabel={t('popup_cancel')}
                  danger
                  busy={busy}
                  onCancel={() => setChanging(undefined)}
                  onConfirm={() => {
                    setChanging(undefined)
                    changing.run()
                  }}
                />
              )}
              {confirming !== undefined && confirming.digits !== undefined && (
                <Group pad>
                  <p>{t('spaces_confirmWith', confirming.name)}</p>
                  <Digits
                    digits={confirming.digits}
                    label={t('spaces_digitsOf', confirming.name)}
                  />
                  <p class="muted">{t('spaces_confirmHelp')}</p>
                  <div class="actions">
                    <Button onClick={() => setConfirming(undefined)}>{t('spaces_noMatch')}</Button>
                    <Button
                      kind="primary"
                      busy={busy}
                      onClick={() =>
                        void act(
                          () =>
                            ask('spaceConfirm', {
                              id: props.id,
                              member: confirming.id,
                              digits: confirming.digits ?? '',
                            }),
                          t('spaces_confirmed', confirming.name),
                        ).then((ok) => ok && setConfirming(undefined))
                      }
                    >
                      {t('spaces_itMatches')}
                    </Button>
                  </div>
                </Group>
              )}
              {view.canInvite && (
                <div class="actions start">
                  <Button icon="plus" onClick={() => setInviting((value) => !value)}>
                    {t('spaces_invite')}
                  </Button>
                </div>
              )}
              {inviting && (
                <InviteForm
                  busy={busy}
                  onInvite={(email, role) =>
                    void act(
                      () => ask('spaceInvite', { id: props.id, email, role }),
                      t('spaces_invited'),
                    ).then((ok) => ok && setInviting(false))
                  }
                />
              )}
            </Section>

            <Section title={t('spaces_collectionsTitle')}>
              {view.collections.map((collection) => (
                <CollectionCard
                  key={collection.id}
                  collection={collection}
                  busy={busy}
                  onGrant={(member, permission) =>
                    void act(() =>
                      ask('spaceGrant', {
                        id: props.id,
                        collection: collection.id,
                        member,
                        permission,
                      }),
                    )
                  }
                />
              ))}
            </Section>

            <Section title={t('spaces_policiesTitle')}>
              <Group pad>
                {view.policies.flags.length === 0 && view.policies.minLength === undefined && (
                  <p class="muted">{t('spaces_policyNone')}</p>
                )}
                {/* "Members can use shared passkeys" is on unless the space turned it off, so it is always said */}
                <p>
                  {view.policies.passkeyUse === false
                    ? t('spaces_policyPasskeysOff')
                    : t('spaces_policyPasskeysOn')}
                </p>
                {view.policies.flags.map((flag) => (
                  <p key={flag}>{t('spaces_policyOn', flag)}</p>
                ))}
                {view.policies.minLength !== undefined && (
                  <p>{t('spaces_policyMinLength', view.policies.minLength)}</p>
                )}
                <p class="muted">{t('spaces_policyKeys', view.keys.spaceKeyVersion)}</p>
              </Group>
            </Section>

            <Held id={props.id} onChanged={() => void act(async () => undefined)} />

            {view.canLeave && (
              <div class="actions start">
                <Button kind="danger" onClick={() => setAsking('leave')}>
                  {t('spaces_leave')}
                </Button>
              </div>
            )}
            {view.onlyOwner && <p class="muted">{t('spaces_onlyOwner')}</p>}
          </>
        )}

        {props.dav && davRow.value?.row !== undefined && (
          <DavCopy
            row={davRow.value.row}
            available={davRow.value.available}
            busy={busy}
            onAsk={setAsking}
          />
        )}

        {props.dav && (
          <div class="actions start">
            <Button kind="danger" onClick={() => setAsking('leave')}>
              {t('spaces_leave')}
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}

function ItemsByKind(props: {
  items: SpaceItemView[]
  busy: boolean
  onOpen: (item: SpaceItemView) => void
  onOut: (item: SpaceItemView) => void
}) {
  if (props.items.length === 0) return <p class="empty muted">{t('spaces_noItems')}</p>
  return (
    <>
      {kindOrder.map((kind: SpaceItemKind) => {
        const these = props.items.filter((item) => item.kind === kind)
        if (these.length === 0) return null
        return (
          <div key={kind} class="space-kind">
            <h3 class="label-caps list-title">{t(kindText[kind])}</h3>
            <ul class="list">
              {these.map((item) => (
                <li key={item.id} class="item">
                  <span class="item-main">
                    <span class="grow lines">
                      <span class="name ellipsis">{item.name}</span>
                      {item.collectionName !== undefined && (
                        <span class="label ellipsis">{item.collectionName}</span>
                      )}
                      {!item.canEdit && <span class="label">{t('spaces_readOnly')}</span>}
                      {item.kind === 'passkey' && item.passkeyUse === false && (
                        <span class="label">{t('spaces_passkeyNoUse')}</span>
                      )}
                    </span>
                  </span>
                  {(item.kind === 'login' || item.kind === 'passkey') && (
                    <button type="button" class="link-btn hov" onClick={() => props.onOpen(item)}>
                      {t('spaces_open')}
                    </button>
                  )}
                  {item.canEdit && item.passwordHidden !== true && item.keyHidden !== true && (
                    <button
                      type="button"
                      class="link-btn quiet"
                      disabled={props.busy}
                      onClick={() => props.onOut(item)}
                    >
                      {t('spaces_moveOut')}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )
      })}
    </>
  )
}

/** The vault's own items that can go in the space: a login, a code, a backup-code service or a passkey the person picks. */
function AddExisting(props: {
  vault: Vault
  space: string
  collections: SpaceCollectionView[]
  busy: boolean
  onMove: (kind: SpaceItemKind, id: string, collection: string) => void
}) {
  const [collection, setCollection] = useState('')
  // A passkey is moved only after the person has read who can then sign in as them
  const [asking, setAsking] = useState<{ id: string; site: string } | undefined>(undefined)
  const passkeys = useLoad(() => ask('passkeys'))
  const own = [
    ...props.vault.logins
      .filter((login) => login.space === undefined)
      .map((login) => ({ kind: 'login' as const, id: login.id, name: login.name })),
    ...props.vault.codes
      .filter((code) => code.space === undefined && !code.onSecurityKey)
      .map((code) => ({
        kind: 'code' as const,
        id: code.id,
        name: code.issuer === '' ? code.account : `${code.issuer} · ${code.account}`,
      })),
    ...props.vault.backups
      .filter((backup) => backup.space === undefined)
      .map((backup) => ({
        kind: 'backupCodes' as const,
        id: backup.serviceId,
        name: backup.issuer,
      })),
    ...(passkeys.value ?? [])
      .filter((passkey) => passkey.space === undefined)
      .map((passkey) => ({
        kind: 'passkey' as const,
        id: passkey.id,
        name: `${passkey.name} · ${passkey.userDisplayName ?? passkey.userName}`,
        site: passkey.rpId,
      })),
  ]
  const mine = props.collections.filter(
    (c) => c.myAccess !== undefined && !c.myAccess.startsWith('view'),
  )
  return (
    <Group pad>
      {mine.length > 1 && (
        <SelectField
          stacked
          label={t('spaces_collection')}
          value={collection}
          options={[
            { value: '', label: t('spaces_firstCollection') },
            ...mine.map((c) => ({ value: c.id, label: c.name ?? c.id.slice(0, 8) })),
          ]}
          onChange={setCollection}
        />
      )}
      {asking !== undefined && (
        <Confirm
          title={t('passkeys_shareTitle')}
          body={t('passkeys_shareWarning', asking.site)}
          confirmLabel={t('spaces_moveIn')}
          cancelLabel={t('popup_cancel')}
          danger
          busy={props.busy}
          onCancel={() => setAsking(undefined)}
          onConfirm={() => {
            props.onMove('passkey', asking.id, collection)
            setAsking(undefined)
          }}
        />
      )}
      {own.length === 0 ? (
        <p class="muted">{t('spaces_nothingToAdd')}</p>
      ) : (
        <RowList
          items={own}
          row={(item) => (
            <li key={`${item.kind}:${item.id}`} class="item">
              <span class="item-main">
                <span class="grow lines">
                  <span class="name ellipsis">{item.name}</span>
                  <span class="label">{t(kindText[item.kind])}</span>
                </span>
              </span>
              <button
                type="button"
                class="link-btn hov"
                disabled={props.busy}
                onClick={() =>
                  item.kind === 'passkey'
                    ? setAsking({ id: item.id, site: item.site })
                    : props.onMove(item.kind, item.id, collection)
                }
              >
                {t('spaces_moveIn')}
              </button>
            </li>
          )}
        />
      )}
    </Group>
  )
}

function MemberRow(props: {
  member: SpaceMemberView
  busy: boolean
  onConfirm: () => void
  onRole: (role: 'owner' | 'admin' | 'member') => void
  onRemove: () => void
  onResend: () => void
}) {
  const { member } = props
  const pending = member.status === 'invited' || member.status === 'accepted'
  return (
    <div class="detail-row member-row">
      <span class="grow lines">
        <span class="name ellipsis">{member.you ? t('spaces_you', member.name) : member.name}</span>
        <span class="label">
          {roleText(member.role)} · {memberText(member.status)}
        </span>
      </span>
      {member.canConfirm && (
        <button type="button" class="link-btn hov" disabled={props.busy} onClick={props.onConfirm}>
          {t('spaces_confirm')}
        </button>
      )}
      {member.canResend && (
        <button type="button" class="link-btn quiet" disabled={props.busy} onClick={props.onResend}>
          {t('spaces_resend')}
        </button>
      )}
      {member.roles.length > 0 && (
        <select
          class="role-select"
          aria-label={t('spaces_roleOf', member.name)}
          value=""
          disabled={props.busy}
          onChange={(event) => {
            const role = event.currentTarget.value
            if (role === 'owner' || role === 'admin' || role === 'member') props.onRole(role)
          }}
        >
          <option value="">{t('spaces_role')}</option>
          {member.roles.map((role) => (
            <option key={role} value={role}>
              {roleText(role)}
            </option>
          ))}
        </select>
      )}
      {member.canRemove && (
        <button type="button" class="link-btn quiet" disabled={props.busy} onClick={props.onRemove}>
          {pending ? t('spaces_revoke') : t('spaces_remove')}
        </button>
      )}
    </div>
  )
}

function InviteForm(props: {
  busy: boolean
  onInvite: (email: string, role: 'owner' | 'admin' | 'member') => void
}) {
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<'owner' | 'admin' | 'member'>('member')
  return (
    <Group pad>
      <form
        class="form"
        onSubmit={(event) => {
          event.preventDefault()
          if (email.trim() !== '') props.onInvite(email.trim(), role)
        }}
      >
        <TextField
          label={t('spaces_email')}
          value={email}
          type="text"
          autocomplete="off"
          onInput={setEmail}
        />
        <SelectField
          stacked
          label={t('spaces_role')}
          value={role}
          options={[
            { value: 'member', label: roleText('member') },
            { value: 'admin', label: roleText('admin') },
            { value: 'owner', label: roleText('owner') },
          ]}
          onChange={setRole}
        />
        <p class="muted">{t('spaces_inviteHelp')}</p>
        <div class="actions">
          <Button kind="primary" type="submit" busy={props.busy} disabled={email.trim() === ''}>
            {t('spaces_sendInvite')}
          </Button>
        </div>
      </form>
    </Group>
  )
}

function CollectionCard(props: {
  collection: SpaceCollectionView
  busy: boolean
  onGrant: (member: string, permission: CollectionPermission | null) => void
}) {
  const { collection } = props
  return (
    <Group pad class="collection">
      <p class={collection.name === undefined ? 'name mono' : 'name'}>
        {collection.name ?? collection.id.slice(0, 8)}
      </p>
      <p class="label">
        {t('spaces_keyVersion', collection.keyVersion)}
        {collection.marked ? ` · ${t('spaces_keyMarked')}` : ''}
      </p>
      {collection.grants.length === 0 && <p class="muted">{t('spaces_noGrants')}</p>}
      {collection.grants.map((grant) => (
        <div key={grant.grantee} class="grant-row">
          <span class="grow ellipsis">{grant.group ? t('spaces_group') : grant.name}</span>
          {collection.canGrant && !grant.group ? (
            <select
              aria-label={t('spaces_permissionOf', grant.name)}
              value={grant.permission}
              disabled={props.busy}
              onChange={(event) => {
                const next = event.currentTarget.value
                if (next === '') props.onGrant(grant.grantee.replace(/^user:/, ''), null)
                else if (permissions.includes(next as CollectionPermission))
                  props.onGrant(grant.grantee.replace(/^user:/, ''), next as CollectionPermission)
              }}
            >
              {permissions.map((permission) => (
                <option key={permission} value={permission}>
                  {t(permissionText[permission])}
                </option>
              ))}
              <option value="">{t('spaces_takeGrant')}</option>
            </select>
          ) : (
            <span class="label">{t(permissionText[grant.permission])}</span>
          )}
        </div>
      ))}
      {collection.canGrant && collection.withoutGrant.length > 0 && (
        <select
          aria-label={t('spaces_give')}
          value=""
          disabled={props.busy}
          onChange={(event) => {
            const member = event.currentTarget.value
            if (member !== '') props.onGrant(member, 'view')
          }}
        >
          <option value="">{t('spaces_give')}</option>
          {collection.withoutGrant.map((member) => (
            <option key={member.id} value={member.id}>
              {member.name}
            </option>
          ))}
        </select>
      )}
      {collection.myAccess?.endsWith('Hidden') === true && (
        <p class="muted">{t('spaces_hiddenHelp')}</p>
      )}
    </Group>
  )
}

/** The words for a value of a held item: a field this page knows, or the name it has in the item. */
function heldLabel(row: HeldRow): string {
  const known = {
    name: 'popup_fieldName',
    username: 'popup_fieldUsername',
    password: 'popup_fieldPassword',
    website: 'popup_fieldWebsite',
    note: 'popup_fieldNote',
    number: 'items_number',
    cardholder: 'items_cardholder',
    code: 'spaces_heldCode',
    pin: 'items_pinLabel',
    secret: 'spaces_heldSecret',
    file: 'spaces_heldFile',
  } as const
  if (row.field === 'field' || row.field === 'other') return row.label ?? ''
  return t(known[row.field])
}

/** What a held item holds, and who wrote it, before it may be kept. */
function HeldContent(props: { content: HeldContentView; onKeep: (seen: string) => void }) {
  const [shown, setShown] = useState<Record<number, boolean>>({})
  const { writer, rows, seen } = props.content
  return (
    <Group pad>
      <p class="muted">{t('spaces_heldCheck')}</p>
      <p>{writer === undefined ? t('spaces_heldWriterUnknown') : t('spaces_heldWriter', writer)}</p>
      {rows.map((row, index) => (
        <div key={index} class="grant-row">
          <span class="muted">{heldLabel(row)}</span>
          <span class="grow">
            {row.withheld === true
              ? t('spaces_heldWithheld')
              : row.secret === true && shown[index] !== true
                ? '••••••••'
                : row.value}
          </span>
          {row.secret === true && row.withheld !== true && (
            <button
              type="button"
              class="link-btn quiet"
              onClick={() => setShown((before) => ({ ...before, [index]: before[index] !== true }))}
            >
              {shown[index] === true ? t('popup_hide') : t('popup_show')}
            </button>
          )}
        </div>
      ))}
      <div class="actions start">
        <Button kind="primary" onClick={() => props.onKeep(seen)}>
          {t('spaces_heldKeep')}
        </Button>
      </div>
    </Group>
  )
}

/** The items the server holds back: kept (written again under the current key) or deleted, by someone who may edit. */
function Held(props: { id: string; onChanged: () => void }) {
  const [shown, setShown] = useState(false)
  // A deleted held item is gone for good, so it is asked about first
  const [deleting, setDeleting] = useState<HeldItemView | undefined>()
  const say = useToast()
  const held = useLoad<HeldItemView[]>(
    async () => (shown ? ask('spaceHeld', { id: props.id }) : []),
    [shown, props.id],
  )
  const items = held.value ?? []
  // What an item with no accepted copy holds, once the person asked to see it; null when nothing of it can be read
  const [looked, setLooked] = useState<{ id: string; content: HeldContentView | null }>()
  const look = async (item: HeldItemView) => {
    try {
      const content = await ask('spaceHeldContent', { id: props.id, item: item.id })
      setLooked({ id: item.id, content })
    } catch (error) {
      say(spaceError(error))
    }
  }
  const release = async (item: HeldItemView, keep: boolean, seen?: string) => {
    try {
      await ask(keep ? 'spaceKeepHeld' : 'spaceDeleteHeld', {
        id: props.id,
        item: item.id,
        ...(seen === undefined ? {} : { seen }),
      })
      setLooked(undefined)
      await held.reload()
      props.onChanged()
    } catch (error) {
      // The server serves another copy by now, or the item is no longer held: look again
      setLooked(undefined)
      say(spaceError(error))
    }
  }
  return (
    <Section title={t('spaces_heldTitle')}>
      {!shown ? (
        <div class="actions start">
          <Button onClick={() => setShown(true)}>{t('spaces_heldShow')}</Button>
        </div>
      ) : (
        <Group pad>
          {held.error !== undefined && <Notice kind="error">{held.error}</Notice>}
          {items.length === 0 && held.error === undefined && (
            <p class="muted">{t('spaces_heldNone')}</p>
          )}
          {items.length > 0 && <p class="muted">{t('spaces_heldHelp')}</p>}
          {deleting !== undefined && (
            <Confirm
              title={t('spaces_heldDeleteTitle', deleting.name || deleting.id.slice(0, 8))}
              body={t('spaces_heldDeleteBody')}
              confirmLabel={t('spaces_heldDelete')}
              cancelLabel={t('popup_cancel')}
              danger
              onCancel={() => setDeleting(undefined)}
              onConfirm={() => {
                setDeleting(undefined)
                void release(deleting, false)
              }}
            />
          )}
          {items.map((item) => (
            <div key={item.id}>
              <div class="grant-row">
                <span class="grow ellipsis">
                  {item.name === '' ? item.id.slice(0, 8) : item.name}
                </span>
                {item.canKeep ? (
                  <button
                    type="button"
                    class="link-btn hov"
                    onClick={() => void release(item, true)}
                  >
                    {t('spaces_heldKeep')}
                  </button>
                ) : (
                  <button type="button" class="link-btn hov" onClick={() => void look(item)}>
                    {t('spaces_heldLook')}
                  </button>
                )}
                <button type="button" class="link-btn quiet" onClick={() => setDeleting(item)}>
                  {t('spaces_heldDelete')}
                </button>
              </div>
              {looked?.id === item.id &&
                (looked.content === null ? (
                  <Notice kind="warn">{t('spaces_heldCantRead')}</Notice>
                ) : (
                  <HeldContent
                    content={looked.content}
                    onKeep={(seen) => void release(item, true, seen)}
                  />
                ))}
            </div>
          ))}
        </Group>
      )}
    </Section>
  )
}

/** Where a WebDAV space's copy on Klavidor Server stands, and what the person may do about it (the app's WebDAV space sheet). */
function DavCopy(props: {
  row: SpaceRow
  available: boolean
  busy: boolean
  onAsk: (action: keyof typeof copyActions) => void
}) {
  const { copy } = props.row
  const state = copy?.state
  // Moving needs an account on Klavidor Server, and a space that is not on it yet (or whose move stopped halfway)
  const canMove = props.available && (state === undefined || state === 'moving')
  if (!canMove && copy === undefined) return null
  return (
    <Section title={t('spaces_serverTitle')}>
      <Group pad>
        {copy !== undefined && <p>{t(`spaces_copy_${copy.state}`)}</p>}
        {state === 'closed' && copy?.reason !== undefined && (
          <p>{t(`spaces_closed_${copy.reason}`)}</p>
        )}
        {state === 'closed' && (
          <p class="muted">
            {copy?.fileDeleted === true ? t('spaces_copyGone') : t('spaces_copyKept')}
          </p>
        )}
        {state === 'offered' && <p>{t('spaces_mergeFound', copy?.owner ?? '')}</p>}
        {canMove && <p class="muted">{t('spaces_moveHelp')}</p>}
        <div class="actions start">
          {canMove && (
            <Button icon="arrowRight" disabled={props.busy} onClick={() => props.onAsk('move')}>
              {t('spaces_moveSpace')}
            </Button>
          )}
          {state === 'offered' && (
            <Button kind="primary" disabled={props.busy} onClick={() => props.onAsk('merge')}>
              {t('spaces_merge')}
            </Button>
          )}
          {state === 'bridged' && (
            <Button disabled={props.busy} onClick={() => props.onAsk('close')}>
              {t('spaces_copyClose')}
            </Button>
          )}
          {state === 'closed' && copy?.fileDeleted === false && (
            <Button kind="danger" disabled={props.busy} onClick={() => props.onAsk('delete')}>
              {t('spaces_copyDelete')}
            </Button>
          )}
        </div>
      </Group>
    </Section>
  )
}

/** The confirmation of an action on the WebDAV copy, in the words of the app's sheets. */
function DavConfirm(props: {
  action: keyof typeof copyActions
  row: SpaceRow
  busy: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  const { name, copy } = props.row
  const words = {
    move: ['spaces_moveTitle', 'spaces_moveBody', 'spaces_moveConfirm'],
    close: ['spaces_copyCloseTitle', 'spaces_copyCloseBody', 'spaces_copyCloseConfirm'],
    merge: ['spaces_mergeTitle', 'spaces_mergeBody', 'spaces_mergeConfirm'],
    delete: ['spaces_copyDeleteTitle', 'spaces_copyDeleteBody', 'spaces_copyDeleteConfirm'],
  }[props.action] as [string, string, string]
  return (
    <Confirm
      title={t(words[0], name)}
      body={t(words[1], copy?.owner ?? '', name)}
      confirmLabel={t(words[2])}
      cancelLabel={t('popup_cancel')}
      danger={props.action === 'delete' || props.action === 'close'}
      busy={props.busy}
      onCancel={props.onCancel}
      onConfirm={props.onConfirm}
    />
  )
}

/** The items that don't open, as the question names them: the ones this browser knows, then the others by their ids. */
function asideNames(items: { id: string; name: string }[]): string {
  const named = items.map((item) => item.name || item.id.slice(0, 8))
  return named.length <= 10
    ? named.join(', ')
    : `${named.slice(0, 10).join(', ')} … (+${named.length - 10})`
}
