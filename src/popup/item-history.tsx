// The History section of an item's page (kemlock-core docs/item-history.md): the earlier versions the item keeps inside its own
// encrypted body, newest first, each with its date, what differs from the item now, and Restore. A version that lost a sync reads
// "Changed on two devices at once". A secret in a version is dots until Show asks the background for it (one call each), and a space
// that hides passwords hides them for good. Nothing shows while the item has no earlier version.
import { useState } from 'preact/hooks'
import type { HistoryChangeView, HistoryVersionView, ItemRef } from '../shared/api'
import {
  Badge,
  Button,
  Confirm,
  Group,
  Notice,
  Section,
  useLoad,
  useToast,
} from '../shared/ui/components'
import { errorMessage, formatDateTime, t } from '../shared/ui/i18n'
import { DetailRow, SecretRow } from './items-ui'
import { ask } from './send'

/** The messages of the fields a version names; any other key (a field another app wrote) shows as it is written. */
const fieldNames: Record<string, string> = {
  name: 'itemhist_field_name',
  title: 'itemhist_field_title',
  username: 'itemhist_field_username',
  password: 'itemhist_field_password',
  websites: 'itemhist_field_websites',
  uris: 'itemhist_field_websites',
  urls: 'itemhist_field_websites',
  note: 'itemhist_field_note',
  notes: 'itemhist_field_note',
  text: 'itemhist_field_text',
  accountId: 'itemhist_field_accountId',
  piv: 'itemhist_field_piv',
  cardholder: 'itemhist_field_cardholder',
  number: 'itemhist_field_number',
  brand: 'itemhist_field_brand',
  expMonth: 'itemhist_field_expMonth',
  expYear: 'itemhist_field_expYear',
  code: 'itemhist_field_code',
  pin: 'itemhist_field_pin',
  validFromMonth: 'itemhist_field_validFromMonth',
  validFromYear: 'itemhist_field_validFromYear',
  givenName: 'itemhist_field_givenName',
  middleName: 'itemhist_field_middleName',
  familyName: 'itemhist_field_familyName',
  company: 'itemhist_field_company',
  email: 'itemhist_field_email',
  phone: 'itemhist_field_phone',
  birthDate: 'itemhist_field_birthDate',
  address: 'itemhist_field_address',
  documents: 'itemhist_field_documents',
  public: 'itemhist_field_public',
  file: 'itemhist_field_file',
}

/** What a field is called: its message, a custom field's own name (`fields:<name>`, or `fields:<name>#<n>` for a repeat), or the key. */
export function historyFieldName(key: string): string {
  if (key.startsWith('fields:')) {
    const name = key.slice('fields:'.length)
    const hash = name.lastIndexOf('#')
    // A repeat's number follows the name as it is; a name that has a number of its own ("Room #5") is kept
    return hash > 0 && !/\s/.test(name[hash - 1]!) && /^\d+$/.test(name.slice(hash + 1))
      ? name.slice(0, hash)
      : name
  }
  const message = fieldNames[key]
  return message === undefined ? key : t(message)
}

const dots = '••••••••'

function Change(props: {
  item: ItemRef
  version: HistoryVersionView
  change: HistoryChangeView
  hidden: boolean
}) {
  const say = useToast()
  const { item, version, change } = props
  const name = historyFieldName(change.key)
  const then =
    change.before === undefined || change.before === '' ? t('itemhist_empty') : change.before
  const now =
    change.kind === 'removed'
      ? t('itemhist_removed')
      : change.secret
        ? t('itemhist_secretNow')
        : change.after === undefined || change.after === ''
          ? t('itemhist_empty')
          : change.after
  const copy = async () => {
    try {
      await ask('copy', {
        what: 'history',
        id: item.id,
        ref: item,
        index: version.index,
        key: change.key,
      })
      say(t('itemhist_copied', name))
    } catch (error) {
      say(errorMessage(error))
    }
  }
  return (
    <div class="history-change" data-key={change.key}>
      <p class="label history-field">{name}</p>
      {change.secret && change.kind !== 'added' ? (
        props.hidden ? (
          <DetailRow label={t('itemhist_then')} value={dots} mono />
        ) : (
          <SecretRow
            label={t('itemhist_then')}
            hidden={dots}
            load={() =>
              ask('revealHistoryValue', { ref: item, index: version.index, key: change.key })
            }
            showLabel={t('itemhist_showSecret', name)}
            hideLabel={t('itemhist_hideSecret', name)}
            copyLabel={t('itemhist_copySecret', name)}
            onCopy={() => void copy()}
          />
        )
      ) : (
        <DetailRow
          label={t('itemhist_then')}
          value={change.kind === 'added' ? t('itemhist_empty') : then}
        />
      )}
      <DetailRow label={t('itemhist_now')} value={now} />
    </div>
  )
}

function Version(props: {
  item: ItemRef
  version: HistoryVersionView
  hidden: boolean
  readOnly: boolean
  open: boolean
  onToggle: () => void
  onRestored: () => void
}) {
  const say = useToast()
  const { version } = props
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const date = formatDateTime(version.at)
  const restore = async () => {
    setBusy(true)
    try {
      await ask('restoreHistory', { ref: props.item, index: version.index, at: version.at })
      say(t('itemhist_restored'))
      props.onRestored()
    } catch (error) {
      say(errorMessage(error))
      setAsking(false)
      props.onRestored()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div class="history-version" data-index={version.index}>
      <button
        type="button"
        class="history-head hov"
        aria-expanded={props.open ? 'true' : 'false'}
        aria-label={t('itemhist_open', date)}
        onClick={props.onToggle}
      >
        <span class="grow lines">
          <span class="name">{date}</span>
          {version.conflict && <span class="label warn-text">{t('itemhist_conflict')}</span>}
        </span>
        {version.conflict && <Badge kind="warn">{t('itemhist_conflictTag')}</Badge>}
      </button>
      {props.open && (
        <div class="history-body">
          <p class="label">
            {version.changes.length === 0 ? t('itemhist_same') : t('itemhist_differs')}
          </p>
          {version.changes.map((change) => (
            <Change
              key={change.key}
              item={props.item}
              version={version}
              change={change}
              hidden={props.hidden}
            />
          ))}
          {!props.readOnly &&
            (asking ? (
              <Confirm
                title={t('itemhist_restoreTitle')}
                body={t('itemhist_restoreBody')}
                confirmLabel={t('itemhist_restoreConfirm')}
                cancelLabel={t('itemhist_cancel')}
                busy={busy}
                onConfirm={() => void restore()}
                onCancel={() => setAsking(false)}
              />
            ) : (
              <Button icon="refresh" onClick={() => setAsking(true)}>
                {t('itemhist_restore')}
              </Button>
            ))}
        </div>
      )}
    </div>
  )
}

/**
 * The earlier versions of [item], on its page. Nothing shows when there are none. [onChanged] runs after a restore, so the page
 * loads its lists again; [readOnly] is an item the person can't change (a read-only space's): the versions show, with no Restore.
 */
export function HistorySection(props: {
  item: ItemRef
  onChanged?: () => void
  readOnly?: boolean
}) {
  const loaded = useLoad(
    () => ask('itemHistory', { ref: props.item }),
    [props.item.kind, props.item.id],
  )
  const [open, setOpen] = useState<number | null>(null)
  const history = loaded.value
  if (history === undefined || history.versions.length === 0) return null
  return (
    <Section title={t('itemhist_title')}>
      <p class="label history-intro">{t('itemhist_versions', history.versions.length)}</p>
      {history.passwordsHidden && <Notice kind="info">{t('itemhist_hiddenNote')}</Notice>}
      <Group class="history-versions">
        {history.versions.map((version) => (
          <Version
            key={version.index}
            item={props.item}
            version={version}
            hidden={history.passwordsHidden}
            readOnly={props.readOnly === true}
            open={open === version.index}
            onToggle={() => setOpen(open === version.index ? null : version.index)}
            onRestored={() => {
              setOpen(null)
              void loaded.reload()
              props.onChanged?.()
            }}
          />
        ))}
      </Group>
    </Section>
  )
}
