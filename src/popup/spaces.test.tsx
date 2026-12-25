// @vitest-environment jsdom
import { h } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from './send'
import type { LoginView } from '../shared/api'
import type { PasskeyView } from '../shared/passkeys'
import type { SpaceContactView, SpaceRow, SpaceView, SpacesView } from '../shared/spaces-api'
import { ToastProvider } from '../shared/ui/components'
import { App } from './app'
import {
  background,
  button,
  change,
  click,
  input,
  installChrome,
  login,
  message,
  mount,
  submit,
  text,
  unlockedHandlers,
  unmountAll,
  type World,
} from './testing'

vi.mock('./send', async (importActual) => {
  const actual = await importActual<typeof Send>()
  const { background } = await import('./testing')
  return {
    ...actual,
    ask: (...args: [string, Record<string, unknown>?]) => background.ask(...args),
  }
})

const openPopup = () => mount(h(ToastProvider, null, h(App, null)))

const digits = '12345 67890 11111 22222 33333 44444 55555 66666 77777 88888 99999 00000'

const row = (over: Partial<SpaceRow> = {}): SpaceRow => ({
  id: 's1',
  kind: 'server',
  name: 'Example Co',
  status: 'admin',
  compared: true,
  role: 'admin',
  members: 4,
  items: 3,
  ...over,
})

const listing = (rows: SpaceRow[], over: Partial<SpacesView> = {}): SpacesView => ({
  available: true,
  server: rows,
  webdav: [],
  ...over,
})

const spaceView = (over: Partial<SpaceView> = {}): SpaceView => ({
  id: 's1',
  name: 'Example Co',
  status: 'admin',
  compared: true,
  role: 'admin',
  memberStatus: 'confirmed',
  members: [
    {
      id: 'u1',
      name: 'Sam',
      role: 'admin',
      status: 'confirmed',
      you: true,
      canRemove: false,
      roles: [],
      canConfirm: false,
      canResend: false,
    },
    {
      id: 'u2',
      name: 'Theo',
      role: 'member',
      status: 'accepted',
      you: false,
      canRemove: true,
      roles: [],
      canConfirm: true,
      canResend: false,
      digits,
    },
  ],
  collections: [],
  items: [
    { id: 'l1', kind: 'login', name: 'Orbit', canEdit: true },
    { id: 'n1', kind: 'note', name: 'Wi-Fi', canEdit: false },
  ],
  policies: { flags: [] },
  accountRecovery: false,
  keys: { spaceKeyVersion: 1, needReplacing: false, itemsUnderOldKey: 0, canReplace: false },
  canInvite: true,
  canLeave: true,
  onlyOwner: false,
  ...over,
})

const world = (over: Partial<World> = {}): World => ({ codes: [], logins: [], ...over })

/** Opens the spaces' list from Home's card. */
async function openList(root: HTMLElement): Promise<void> {
  await click(root.querySelector('.spaces-card'))
}

beforeEach(() => {
  installChrome()
})

afterEach(() => {
  unmountAll()
  background.reset()
})

describe('the spaces list', () => {
  it('says on Home what waits for the person, and lists each space with its role and counts', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () =>
        listing([
          row(),
          row({
            id: 's2',
            name: 'Studio',
            status: 'invited',
            compared: false,
            role: undefined,
            members: 1,
            items: 1,
          }),
        ]),
    })
    const root = await openPopup()
    expect(text(root.querySelector('.spaces-card')!)).toContain('2 spaces · 1 needs you')
    await openList(root)
    expect(text(root)).toContain('Example Co')
    expect(text(root)).toContain('Admin · 4 members · 3 items')
    expect(text(root)).toContain('1 member · 1 item')
    expect(text(root)).toContain('Invited')
  })

  it('does not say that there is no space when the server has not answered', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([], { problem: 'network' }),
    })
    const root = await openPopup()
    expect(text(root.querySelector('.spaces-card')!)).not.toContain('No space yet')
  })

  it('shows no card for a vault with no space and no Klavidor Server', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => ({ available: false, server: [], webdav: [] }) satisfies SpacesView,
    })
    const root = await openPopup()
    expect(root.querySelector('.spaces-card')).toBeNull()
  })

  it('shows the problem the last run of a space met, in the app’s words', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([row({ status: 'cantBeChecked', problem: 'spaceCantBeChecked' })]),
    })
    const root = await openPopup()
    await openList(root)
    expect(text(root)).toContain('Can’t be checked')
  })
})

describe('first contact', () => {
  const contact = (over: Partial<SpaceContactView> = {}): SpaceContactView => ({
    id: 's2',
    name: 'Studio',
    kind: 'compare',
    invited: true,
    person: 'u9',
    personName: 'Ana',
    digits,
    bundleSigned: true,
    candidates: [],
    ownKeyMismatch: false,
    members: 3,
    accountRecovery: false,
    ...over,
  })
  const invited = row({
    id: 's2',
    name: 'Studio',
    status: 'invited',
    compared: false,
    role: undefined,
  })

  it('opens an invitation compared already, but not answered, where it can be answered', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([row({ ...invited, compared: true })]),
      spaceContact: () => contact(),
    })
    const root = await openPopup()
    await openList(root)
    await click(root.querySelector('.item-main'))
    expect(button(root, 'Accept')).toBeDefined()
    expect(button(root, 'Decline')).toBeDefined()
  })

  it('shows no count of items before the space has synced, and says it is syncing', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([row({ items: 0, lastSync: undefined })]),
    })
    const root = await openPopup()
    await openList(root)
    expect(text(root)).toContain('Syncing')
    expect(text(root)).not.toContain('0 items')
  })

  it('stores nothing until the digits match, and accepts only after', async () => {
    const trust = vi.fn()
    const answer = vi.fn()
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([invited]),
      spaceContact: () => contact(),
      spaceTrust: trust as never,
      spaceAnswer: answer as never,
    })
    const root = await openPopup()
    await openList(root)
    await click(root.querySelector('.item-main'))
    expect(text(root)).toContain('12345')
    expect(trust).not.toHaveBeenCalled()
    expect(button(root, 'Accept')?.disabled).toBe(true)
    await click(button(root, 'It matches'))
    expect(trust).toHaveBeenCalledWith({ id: 's2', digits })
    expect(button(root, 'Accept')?.disabled).toBe(false)
    await click(button(root, 'Accept'))
    expect(answer).toHaveBeenCalledWith({ id: 's2', accept: true })
  })

  it('says that the name is locked, not the start of an id, on a new browser of a member', async () => {
    const unnamed = { name: '7a1f0c22', unnamed: true } as const
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([row({ id: 's2', status: 'compare', compared: false, ...unnamed })]),
      spaceContact: () => contact({ ...unnamed, invited: false }),
    })
    const root = await openPopup()
    await openList(root)
    expect(text(root)).toContain('Space (name locked)')
    await click(root.querySelector('.item-main'))
    expect(text(root)).toContain('Before this space holds anything here, compare a fingerprint.')
    expect(text(root)).toContain('Ana’s Klavidor shows')
    expect(text(root)).not.toContain('7a1f0c22')
  })

  it('names who invited you, as the space’s own name opens only once you are confirmed', async () => {
    const inviter = 'ana@example.com'
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([{ ...invited, name: '7a1f0c22', inviter }]),
      spaceContact: () => contact({ name: '7a1f0c22', inviter, personName: inviter }),
    })
    const root = await openPopup()
    await openList(root)
    expect(text(root)).toContain('Invitation from ana@example.com')
    await click(root.querySelector('.item-main'))
    expect(text(root)).toContain('You are invited to a space with 3 members, by ana@example.com.')
    expect(text(root)).not.toContain('7a1f0c22')
  })

  it('stores nothing when the digits differ', async () => {
    const trust = vi.fn()
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([invited]),
      spaceContact: () => contact(),
      spaceTrust: trust as never,
    })
    const root = await openPopup()
    await openList(root)
    await click([...root.querySelectorAll<HTMLElement>('.item-main')][0] ?? null)
    await click(button(root, 'Not now'))
    expect(trust).not.toHaveBeenCalled()
    expect(text(root)).toContain('Nothing was stored')
  })

  it('refuses a space the chain records another key of this account for', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([invited]),
      spaceContact: () => contact({ ownKeyMismatch: true }),
    })
    const root = await openPopup()
    await openList(root)
    await click([...root.querySelectorAll<HTMLElement>('.item-main')][0] ?? null)
    expect(text(root)).toContain('another key for your account')
    expect(button(root, 'It matches')).toBeNull()
  })
})

describe('a space’s page', () => {
  const open = async (view: SpaceView, extra: Parameters<typeof background.set>[0] = {}) => {
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([row()]),
      space: () => view,
      ...extra,
    })
    const root = await openPopup()
    await openList(root)
    await click([...root.querySelectorAll<HTMLElement>('.item-main')][0] ?? null)
    return root
  }

  it('lists the items by kind, and marks the ones the person may only view', async () => {
    const root = await open(spaceView())
    expect(text(root)).toContain('Logins')
    expect(text(root)).toContain('Orbit')
    expect(text(root)).toContain('Notes')
    expect(text(root)).toContain('Wi-Fi')
    expect(text(root)).toContain('View only')
  })

  it('confirms a member only over the digits that were compared', async () => {
    const confirm = vi.fn()
    const root = await open(spaceView(), { spaceConfirm: confirm as never })
    await click(button(root, 'Confirm'))
    expect(text(root)).toContain('12345')
    expect(confirm).not.toHaveBeenCalled()
    await click(button(root, 'It matches'))
    expect(confirm).toHaveBeenCalledWith({ id: 's1', member: 'u2', digits })
  })

  it('offers no action the chain doesn’t allow', async () => {
    const root = await open(
      spaceView({
        role: 'member',
        canInvite: false,
        members: [
          {
            id: 'u2',
            name: 'Theo',
            role: 'member',
            status: 'accepted',
            you: false,
            canRemove: false,
            roles: [],
            canConfirm: false,
            canResend: false,
          },
        ],
      }),
    )
    expect(button(root, 'Invite')).toBeNull()
    expect(button(root, 'Confirm')).toBeNull()
    expect(button(root, 'Remove')).toBeNull()
    expect(button(root, 'Revoke')).toBeNull()
  })

  it('asks before it removes a member', async () => {
    const remove = vi.fn()
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([row()]),
      space: () => spaceView(),
      spaceRemove: remove as never,
    })
    const root = await openPopup()
    await openList(root)
    await click([...root.querySelectorAll<HTMLElement>('.item-main')][0] ?? null)
    await click(button(root, 'Revoke'))
    expect(remove).not.toHaveBeenCalled()
    expect(text(root)).toContain('Revoke the invitation of Theo?')
    await click([...root.querySelectorAll<HTMLButtonElement>('.confirm .btn.danger')][0] ?? null)
    expect(remove).toHaveBeenCalledWith({ id: 's1', member: 'u2' })
  })

  it('puts a new login in the space on a second try, without saving another copy', async () => {
    const save = vi.fn((args: { id: string | null }) => login({ id: args.id ?? 'new' }))
    let refused = true
    const move = vi.fn(() => {
      if (!refused) return undefined
      refused = false
      throw new Error('space_notChecked')
    })
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([row()]),
      space: () => spaceView(),
      saveLogin: save as never,
      moveItem: move as never,
    })
    const root = await openPopup()
    await openList(root)
    await click([...root.querySelectorAll<HTMLElement>('.item-main')][0] ?? null)
    await click(button(root, 'New login'))
    await change(input(root, 'Username or email'), 'sam')
    await submit(root.querySelector('form'))
    await submit(root.querySelector('form'))
    expect(save.mock.calls.map(([args]) => args.id)).toEqual([null, 'new'])
    expect(move).toHaveBeenCalledTimes(2)
    expect(move).toHaveBeenLastCalledWith({ itemKind: 'login', id: 'new', space: 's1' })
  })

  it('shows what the chain’s check found instead of the space', async () => {
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([row()]),
      space: () => {
        throw new Error('space_sync_cantBeChecked')
      },
    })
    const root = await openPopup()
    await openList(root)
    await click([...root.querySelectorAll<HTMLElement>('.item-main')][0] ?? null)
    expect(text(root)).toContain('can’t be checked')
    expect(root.querySelector('.member-row')).toBeNull()
  })

  it('leaves after a question, and says when the keys need replacing', async () => {
    const leave = vi.fn()
    const root = await open(
      spaceView({
        keys: { spaceKeyVersion: 2, needReplacing: true, itemsUnderOldKey: 0, canReplace: false },
      }),
      { spaceLeave: leave as never },
    )
    expect(text(root)).toContain('Keys need replacing')
    expect(button(root, 'Replace keys')).toBeNull()
    await click(button(root, 'Leave the space'))
    expect(leave).not.toHaveBeenCalled()
    await click([...root.querySelectorAll<HTMLButtonElement>('.confirm .btn.danger')][0] ?? null)
    expect(leave).toHaveBeenCalledWith({ id: 's1' })
  })
})

describe('replacing the keys of a space', () => {
  const open = async (view: SpaceView, extra: Parameters<typeof background.set>[0] = {}) => {
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([row()]),
      space: () => view,
      ...extra,
    })
    const root = await openPopup()
    await openList(root)
    await click([...root.querySelectorAll<HTMLElement>('.item-main')][0] ?? null)
    return root
  }

  it('offers it to who may, runs it once, and says it is done', async () => {
    const replace = vi.fn(() => ({
      rotated: 1,
      rewritten: 3,
      held: 0,
      left: 0,
      reportStale: false,
    }))
    const root = await open(
      spaceView({
        keys: { spaceKeyVersion: 2, needReplacing: true, itemsUnderOldKey: 0, canReplace: true },
      }),
      { spaceReplaceKeys: replace as never },
    )
    expect(text(root)).toContain('you may do it')
    await click(button(root, 'Replace keys'))
    expect(replace).toHaveBeenCalledOnce()
    expect(replace).toHaveBeenCalledWith({ id: 's1' })
    expect(text(root)).toContain('The keys were replaced.')
  })

  it('says why a stopped run stopped, and that running it again carries on', async () => {
    const root = await open(
      spaceView({
        keys: { spaceKeyVersion: 2, needReplacing: true, itemsUnderOldKey: 0, canReplace: true },
      }),
      {
        spaceReplaceKeys: (() => {
          throw new Error('space_keys_busy')
        }) as never,
      },
    )
    await click(button(root, 'Replace keys'))
    expect(text(root)).toContain('The space kept changing')
    expect(text(root)).toContain('carries on where it stopped')
    expect(button(root, 'Replace keys')).not.toBeNull()
  })

  it('offers to finish a replacement that stopped with items under the old key', async () => {
    const replace = vi.fn(() => ({
      rotated: 0,
      rewritten: 2,
      held: 0,
      left: 0,
      reportStale: true,
    }))
    const root = await open(
      spaceView({
        keys: { spaceKeyVersion: 2, needReplacing: false, itemsUnderOldKey: 2, canReplace: true },
      }),
      { spaceReplaceKeys: replace as never },
    )
    expect(text(root)).toContain('still use the old keys')
    await click(button(root, 'Finish replacing keys'))
    expect(replace).toHaveBeenCalledWith({ id: 's1' })
    expect(text(root)).toContain('An admin has to enter it again')
  })

  it('asks before it sets aside items that don’t open, then replaces the keys without them', async () => {
    const replace = vi.fn((args: { id: string; hold?: string[] }) => ({
      rotated: args.hold === undefined ? 0 : 1,
      rewritten: 0,
      held: args.hold?.length ?? 0,
      left: 0,
      reportStale: false,
      ...(args.hold === undefined ? { unreadable: [{ id: 'i1', name: 'Router' }] } : {}),
    }))
    const root = await open(
      spaceView({
        keys: { spaceKeyVersion: 2, needReplacing: true, itemsUnderOldKey: 0, canReplace: true },
      }),
      { spaceReplaceKeys: replace as never },
    )
    await click(button(root, 'Replace keys'))
    expect(text(root)).toContain('Router')
    expect(text(root)).not.toContain('The keys were replaced.')
    await click(button(root, 'Set aside and replace keys'))
    expect(replace).toHaveBeenLastCalledWith({ id: 's1', hold: ['i1'] })
    expect(text(root)).toContain('The keys were replaced.')
  })

  it('offers nothing when no key waits', async () => {
    const root = await open(spaceView())
    expect(button(root, 'Replace keys')).toBeNull()
  })
})

describe('the names of collections', () => {
  const open = async (view: SpaceView) => {
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([row()]),
      space: () => view,
    })
    const root = await openPopup()
    await openList(root)
    await click([...root.querySelectorAll<HTMLElement>('.item-main')][0] ?? null)
    return root
  }
  const collection = (id: string, name?: string) => ({
    id,
    ...(name === undefined ? {} : { name }),
    keyVersion: 1,
    marked: false,
    myAccess: 'manage',
    canGrant: false,
    grants: [],
    withoutGrant: [],
  })

  it('shows the name the chain opened, and the start of the id for one it didn’t', async () => {
    const root = await open(
      spaceView({
        collections: [collection('c0ffee00-aaaa', 'Finance'), collection('deadbeef-bbbb')],
        items: [
          {
            id: 'l1',
            kind: 'login',
            name: 'Orbit',
            canEdit: true,
            collection: 'c0ffee00-aaaa',
            collectionName: 'Finance',
          },
        ],
      }),
    )
    const cards = [...root.querySelectorAll('.collection .name')].map((el) => el.textContent)
    expect(cards).toEqual(['Finance', 'deadbeef'])
    expect(text(root.querySelector('.space-kind')!)).toContain('Finance')
  })

  it('names the collections a login can be added to', async () => {
    const root = await open(
      spaceView({
        collections: [collection('c0ffee00-aaaa', 'Finance'), collection('deadbeef-bbbb', 'Ops')],
      }),
    )
    await click(button(root, 'Add one of yours'))
    const options = [...root.querySelectorAll('select option')].map((el) => el.textContent)
    expect(options).toContain('Finance')
    expect(options).toContain('Ops')
  })
})

describe('a WebDAV space and its copy on Klavidor Server', () => {
  const dav = (over: Partial<SpaceRow> = {}): SpaceRow => ({
    id: 'd1',
    kind: 'webdav',
    name: 'Shared folder',
    status: 'webdav',
    compared: true,
    items: 2,
    ...over,
  })
  const open = async (
    rows: SpaceRow[],
    extra: Parameters<typeof background.set>[0] = {},
    over: Partial<SpacesView> = {},
  ) => {
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([], { webdav: rows, ...over }),
      ...extra,
    })
    const root = await openPopup()
    await openList(root)
    await click([...root.querySelectorAll<HTMLElement>('.item-main')][0] ?? null)
    return root
  }
  /** The Confirm's own button, which is the last of the page's. */
  const confirm = (root: HTMLElement) =>
    [...root.querySelectorAll<HTMLButtonElement>('.confirm .btn')].at(-1) ?? null

  it('starts a missing sync file again after a question, where the run can', async () => {
    const restart = vi.fn()
    const root = await open([dav({ problem: 'missing', canRestartFile: true })], {
      restartSyncFile: restart as never,
    })
    await click(button(root, message('en', 'sync_missing_restart')))
    expect(restart).not.toHaveBeenCalled()
    await click(confirm(root))
    expect(restart).toHaveBeenCalledWith({ space: 'd1' })
  })

  it('offers no new file where the run beside a server copy could not write it', async () => {
    const root = await open([dav({ problem: 'missing' })])
    expect(text(root)).not.toContain(message('en', 'sync_missing_body'))
  })

  it('moves after a question, and only when there is an account on the server', async () => {
    const move = vi.fn()
    const root = await open([dav()], { moveDavSpace: move as never })
    await click(button(root, 'Move to Klavidor Server'))
    expect(move).not.toHaveBeenCalled()
    await click(confirm(root))
    expect(move).toHaveBeenCalledWith({ id: 'd1' })
  })

  it('offers no move without an account on Klavidor Server', async () => {
    const root = await open([dav()], {}, { available: false })
    expect(button(root, 'Move to Klavidor Server')).toBeNull()
    expect(text(root)).not.toContain('Klavidor Server')
  })

  it('closes the WebDAV copy of a bridged space only after a question', async () => {
    const close = vi.fn()
    const root = await open(
      [
        dav({
          status: 'moved',
          copy: { state: 'bridged', serverId: 'a1b2', fileDeleted: false },
        }),
      ],
      { closeDavCopy: close as never },
    )
    expect(text(root)).toContain('On Klavidor Server, and still through WebDAV')
    expect(button(root, 'Move to Klavidor Server')).toBeNull()
    await click(button(root, 'Close WebDAV copy'))
    expect(close).not.toHaveBeenCalled()
    await click(confirm(root))
    expect(close).toHaveBeenCalledWith({ id: 'd1' })
  })

  it('merges into the server space found for it, naming its owner, only on the person’s word', async () => {
    const merge = vi.fn()
    const root = await open(
      [
        dav({
          copy: { state: 'offered', serverId: 'a1b2', owner: 'Sam', fileDeleted: false },
        }),
      ],
      { mergeDavSpace: merge as never },
    )
    expect(text(root)).toContain('Its Owner is Sam')
    expect(button(root, 'Move to Klavidor Server')).toBeNull()
    await click(button(root, 'Merge into it'))
    expect(text(root)).toContain('Sam owns that space')
    expect(merge).not.toHaveBeenCalled()
    await click(confirm(root))
    expect(merge).toHaveBeenCalledWith({ id: 'd1' })
  })

  it('says why a copy closed, and deletes its file after a question', async () => {
    const remove = vi.fn()
    const root = await open(
      [
        dav({
          status: 'moved',
          copy: { state: 'closed', serverId: 'a1b2', reason: 'removal', fileDeleted: false },
        }),
      ],
      { deleteDavFile: remove as never },
    )
    expect(text(root)).toContain('A member was removed, so the WebDAV copy is closed.')
    await click(button(root, 'Delete the file'))
    expect(remove).not.toHaveBeenCalled()
    await click(confirm(root))
    expect(remove).toHaveBeenCalledWith({ id: 'd1' })
  })

  it('offers no deletion once the file is gone', async () => {
    const root = await open([
      dav({
        status: 'moved',
        copy: { state: 'closed', serverId: 'a1b2', reason: 'owner', fileDeleted: true },
      }),
    ])
    expect(button(root, 'Delete the file')).toBeNull()
    expect(text(root)).toContain('The file was deleted from the folder.')
  })

  it('words a refused move', async () => {
    const root = await open([dav()], {
      moveDavSpace: (() => {
        throw new Error('space_move_notOwner')
      }) as never,
    })
    await click(button(root, 'Move to Klavidor Server'))
    await click(confirm(root))
    expect(text(root)).toContain('Only the space’s Owner can move it.')
  })
})

describe('passkeys in a space', () => {
  const open = async (view: SpaceView, extra: Parameters<typeof background.set>[0] = {}) => {
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([row()]),
      space: () => view,
      ...extra,
    })
    const root = await openPopup()
    await openList(root)
    await click([...root.querySelectorAll<HTMLElement>('.item-main')][0] ?? null)
    return root
  }

  const own: PasskeyView = {
    id: 'k1',
    credentialId: 'AAECAwQFBgcICQoLDA0ODw',
    rpId: 'orbit-cloud.com',
    userName: 'sam@example.com',
    name: 'Orbit Cloud',
    createdAt: 1,
    changedAt: 1,
    order: 0,
  }

  it('lists them under Passkeys, says which the person can’t sign in with, and which key can’t come out', async () => {
    const root = await open(
      spaceView({
        items: [
          { id: 'k1', kind: 'passkey', name: 'Orbit Cloud', canEdit: true, passkeyUse: true },
          {
            id: 'k2',
            kind: 'passkey',
            name: 'Harbor',
            canEdit: true,
            passkeyUse: false,
            keyHidden: true,
          },
        ],
      }),
    )
    expect(text(root)).toContain('Passkeys')
    expect(text(root)).toContain('Orbit Cloud')
    expect(text(root)).toContain('Can’t be used here')
    // One "Take out" only: the key of the other stays in the space
    expect(root.querySelectorAll('.space-kind .link-btn.quiet')).toHaveLength(1)
  })

  it('says whether members can use shared passkeys, which is on unless the space turned it off', async () => {
    const on = await open(spaceView({ policies: { flags: [] } }))
    expect(text(on)).toContain('Members can use shared passkeys: on')
    unmountAll()
    const off = await open(spaceView({ policies: { flags: [], passkeyUse: false } }))
    expect(text(off)).toContain('Members can use shared passkeys: off')
  })

  it('moves one in only after the warning that everyone who sees it can sign in as the person', async () => {
    const move = vi.fn()
    const root = await open(spaceView(), {
      passkeys: (() => [own]) as never,
      moveItem: move as never,
    })
    await click(button(root, 'Add one of yours'))
    await click(button(root, 'Add'))
    expect(text(root)).toContain(
      'Everyone in this space who can see this item can sign in as you on orbit-cloud.com.',
    )
    expect(move).not.toHaveBeenCalled()
    await click([...root.querySelectorAll<HTMLButtonElement>('.confirm .btn.danger')][0] ?? null)
    expect(move).toHaveBeenCalledWith({ itemKind: 'passkey', id: 'k1', space: 's1' })
  })

  it('moves nothing when the person cancels the warning', async () => {
    const move = vi.fn()
    const root = await open(spaceView(), {
      passkeys: (() => [own]) as never,
      moveItem: move as never,
    })
    await click(button(root, 'Add one of yours'))
    await click(button(root, 'Add'))
    await click(button(root, 'Cancel'))
    expect(move).not.toHaveBeenCalled()
    expect(root.querySelector('.confirm')).toBeNull()
  })
})

describe('items of a space', () => {
  const hidden: LoginView = login({
    id: 'l1',
    space: { id: 's1', name: 'Example Co', canEdit: true, passwordHidden: true },
  })
  const viewOnly: LoginView = login({
    id: 'l2',
    name: 'Docs',
    space: { id: 's1', name: 'Example Co', canEdit: false },
  })

  it('wears the space’s name in the list', async () => {
    background.reset(unlockedHandlers(world({ logins: [hidden] })))
    const root = await openPopup()
    await click(button(root, 'Logins 1'))
    expect(text(root)).toContain('Example Co')
  })

  it('hides a password a grant hides: no Show and no Copy', async () => {
    background.reset(unlockedHandlers(world({ logins: [hidden] })))
    const root = await openPopup()
    await click(button(root, 'Logins 1'))
    await click(button(root, 'Open Orbit Cloud'))
    expect(text(root)).toContain('hidden by this space')
    expect(root.querySelector('[aria-label^="Show the password"]')).toBeNull()
    expect(button(root, 'Copy the password of Orbit Cloud')).toBeNull()
  })

  it('goes on with a login under the id a move to another owner gave it', async () => {
    let logins: LoginView[] = [login({ id: 'l3', name: 'Mail' })]
    const move = vi.fn(async () => {
      logins = [
        login({
          id: 'l9',
          name: 'Mail',
          space: { id: 's1', name: 'Example Co', canEdit: true },
        }),
      ]
      return 'l9'
    })
    background.reset({
      ...unlockedHandlers(world()),
      logins: (() => logins) as never,
      spaces: () => listing([row()]),
      space: () => spaceView(),
      moveItem: move as never,
    })
    const root = await openPopup()
    await click(button(root, 'Logins 1'))
    await click(button(root, 'Open Mail'))
    await click(button(root, 'Move'))
    const select = root.querySelector<HTMLSelectElement>('.space-move select')!
    await act(() => {
      select.value = 's1'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await click(
      [...root.querySelectorAll<HTMLButtonElement>('.space-move button')].find(
        (b) => b.textContent?.trim() === 'Move',
      ) ?? null,
    )
    expect(move).toHaveBeenCalledWith({ itemKind: 'login', id: 'l3', space: 's1' })
    // The page is the same login's still, not the one that says it is gone
    expect(text(root)).not.toContain(message('en', 'popup_loginGone', []))
    expect(text(root)).toContain('Example Co')
  })

  describe('between the collections of its space (SP-L1)', () => {
    const inTeam: LoginView = login({
      id: 'l1',
      space: {
        id: 's1',
        name: 'Example Co',
        canEdit: true,
        passwordHidden: true,
        collection: 'c1',
        collectionName: 'Team',
      },
    })
    const collection = (id: string, name: string, myAccess: string, marked = false) => ({
      id,
      name,
      keyVersion: 1,
      marked,
      myAccess,
      canGrant: false,
      grants: [],
      withoutGrant: [],
    })

    it('moves a login whose password is hidden to another collection it may edit, in the same space', async () => {
      const move = vi.fn()
      background.reset({
        ...unlockedHandlers(world({ logins: [inTeam] })),
        spaces: () => listing([row()]),
        space: () =>
          spaceView({
            collections: [
              collection('c1', 'Team', 'editHidden'),
              collection('c2', 'Finance', 'editHidden'),
              collection('c3', 'Archive', 'view'),
              collection('c4', 'Waiting', 'edit', true),
            ],
          }),
        moveItem: move as never,
      })
      const root = await openPopup()
      await click(button(root, 'Logins 1'))
      await click(button(root, 'Open Orbit Cloud'))
      expect(text(root)).toContain('Team')
      // The hidden password keeps it out of other spaces: the only Move is the collection's
      const moves = () =>
        [...root.querySelectorAll<HTMLButtonElement>('button')].filter(
          (b) => b.textContent?.trim() === 'Move',
        )
      expect(moves()).toHaveLength(1)
      await click(moves()[0]!)
      // Only a collection the person may edit and that takes writes is offered: not the view-only one, nor the one whose key waits
      const options = [...root.querySelectorAll('.space-move option')].map((o) => o.textContent)
      expect(options).toEqual(['Finance'])
      await click(moves().at(-1)!)
      expect(move).toHaveBeenCalledWith({
        itemKind: 'login',
        id: 'l1',
        space: 's1',
        collection: 'c2',
      })
    })

    it('offers nothing when the space has no other collection to go to', async () => {
      background.reset({
        ...unlockedHandlers(world({ logins: [inTeam] })),
        spaces: () => listing([row()]),
        space: () => spaceView({ collections: [collection('c1', 'Team', 'edit')] }),
      })
      const root = await openPopup()
      await click(button(root, 'Logins 1'))
      await click(button(root, 'Open Orbit Cloud'))
      expect(button(root, 'Move')).toBeNull()
    })
  })

  it('offers no Edit or Delete on a login the person may only view', async () => {
    background.reset(unlockedHandlers(world({ logins: [viewOnly] })))
    const root = await openPopup()
    await click(button(root, 'Logins 1'))
    await click(button(root, 'Open Docs'))
    expect(button(root, 'Edit')).toBeNull()
    expect(button(root, 'Delete login')).toBeNull()
  })
})

describe('a held item this browser accepted no copy of', () => {
  it('is kept only after its content and writer were shown, naming what was seen', async () => {
    const keep = vi.fn()
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([row()]),
      space: () => spaceView(),
      spaceHeld: () => [{ id: 'h1', kind: 'login', name: '', canKeep: false }],
      spaceHeldContent: () => ({
        writer: 'Theo (u2)',
        seen: 'c2Vlbg',
        rows: [
          { field: 'name', value: 'Door' },
          { field: 'password', value: 'open-sesame', secret: true },
        ],
      }),
      spaceKeepHeld: keep as never,
    })
    const root = await openPopup()
    await openList(root)
    await click([...root.querySelectorAll<HTMLElement>('.item-main')][0] ?? null)
    await click(button(root, 'Show held items'))
    expect(button(root, 'Keep')).toBeNull()
    await click(button(root, 'Look at it'))
    expect(text(root)).toContain('Written by Theo (u2)')
    expect(text(root)).toContain('Door')
    expect(text(root)).not.toContain('open-sesame')
    await click(button(root, 'Show'))
    expect(text(root)).toContain('open-sesame')
    await click(button(root, 'Keep'))
    expect(keep).toHaveBeenCalledWith({ id: 's1', item: 'h1', seen: 'c2Vlbg' })
  })
})

describe('a space whose server was restored from a backup', () => {
  const preview = {
    head: 'aGVhZA',
    complete: false,
    returning: ['Theo (u2)'],
    widened: [],
    missing: [],
    keysRolledBack: true,
    canAccept: true,
  }
  const open = async (handlers: Parameters<typeof background.set>[0]) => {
    background.reset({
      ...unlockedHandlers(world()),
      spaces: () => listing([row({ status: 'cantBeChecked', problem: 'spaceRolledBack' })]),
      spaceRestorePreview: () => preview,
      ...handlers,
    })
    const root = await openPopup()
    await openList(root)
    await click([...root.querySelectorAll<HTMLElement>('.item-main')][0] ?? null)
    return root
  }
  const rolledBack = () => {
    throw new Error('space_sync_rolledBack')
  }

  it('shows what accepting would change, and accepts only what was read, after a second yes', async () => {
    let accepted = false
    const accept = vi.fn(() => {
      accepted = true
    })
    const root = await open({
      space: () => (accepted ? spaceView({ compared: false }) : rolledBack()),
      spaceRestoreAccept: accept as never,
    })
    expect(text(root)).toContain('Removed before, and back in the space: Theo (u2)')
    expect(text(root)).toContain('can’t list everything that changed')
    expect(text(root)).toContain('Keys that were replaced since')

    await click(button(root, 'Accept the server’s copy'))
    expect(accept).not.toHaveBeenCalled()
    await click([...root.querySelectorAll<HTMLButtonElement>('.confirm .btn.danger')][0] ?? null)
    expect(accept).toHaveBeenCalledWith({ id: 's1', head: 'aGVhZA' })
    expect(button(root, 'Accept the server’s copy')).toBeNull()
  })

  it('reads the copy again when it changed, and accepts nothing by itself', async () => {
    let reads = 0
    const accept = vi.fn(() => {
      throw new Error('space_restore_changed')
    })
    const root = await open({
      space: rolledBack,
      spaceRestorePreview: () => ({ ...preview, head: `head${++reads}` }),
      spaceRestoreAccept: accept as never,
    })
    await click(button(root, 'Accept the server’s copy'))
    await click([...root.querySelectorAll<HTMLButtonElement>('.confirm .btn.danger')][0] ?? null)
    expect(accept).toHaveBeenCalledOnce()
    expect(reads).toBe(2)
    expect(text(root)).toContain('changed while you were reading')
  })

  it('offers no acceptance to someone who is not a confirmed member of the copy', async () => {
    const root = await open({
      space: rolledBack,
      spaceRestorePreview: () => ({ ...preview, canAccept: false }),
    })
    expect(text(root)).toContain('not a confirmed member of the server’s copy')
    expect(button(root, 'Accept the server’s copy')).toBeNull()
  })

  it('asks about a member a restore brought back, and keeps them only on request', async () => {
    const keep = vi.fn()
    const root = await open({
      spaces: () => listing([row()]),
      space: () => spaceView({ returned: [{ id: 'u2', name: 'Theo' }] }),
      spaceKeepReturned: keep as never,
    })
    expect(text(root)).toContain('Theo had been removed and is back')
    expect(keep).not.toHaveBeenCalled()
    await click(button(root, 'Keep in the space'))
    expect(keep).toHaveBeenCalledWith({ id: 's1', member: 'u2' })
  })

  it('words a member it can’t say was removed as a doubt, before and after accepting', async () => {
    let root = await open({
      space: rolledBack,
      spaceRestorePreview: () => ({ ...preview, returning: [], unchecked: ['Ana (u3)'] }),
    })
    expect(text(root)).toContain('May have been removed since the backup: Ana (u3)')
    root = await open({
      spaces: () => listing([row()]),
      space: () => spaceView({ returned: [{ id: 'u3', name: 'Ana', unchecked: true }] }),
    })
    expect(text(root)).toContain('Ana may have been removed before')
    expect(text(root)).not.toContain('had been removed and is back')
  })

  it('sends a moved space, which has no server page here, to the app', async () => {
    const root = await open({
      spaces: () =>
        listing([], {
          webdav: [row({ id: 'd1', kind: 'webdav', status: 'moved', problem: 'spaceRolledBack' })],
        }),
    })
    expect(text(root)).toContain('Review the space in the Klavidor app')
    expect(button(root, 'Accept the server’s copy')).toBeNull()
    expect(background.of('spaceRestorePreview')).toHaveLength(0)
  })
})
