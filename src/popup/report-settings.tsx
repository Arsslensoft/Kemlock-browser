// The security reports' settings: the password check and the daily refresh of the lists, which sync with the vault, and this
// device's own answer about the password check. A device that picks up a synced "on" sends nothing until the person says so here
// once (`LeakBanner`), and turning the check on here shows what it sends first. The age at which a password is old (90 days to 2 years,
// or never) syncs too.
import { useState } from 'preact/hooks'
import type { ReportSettingsView } from '../shared/reports-api'
import {
  Button,
  Confirm,
  Group,
  Notice,
  Section,
  SelectField,
  Switch,
  useToast,
} from '../shared/ui/components'
import { errorMessage, t } from '../shared/ui/i18n'
import type { Vault } from './data'
import { ask } from './send'

/** The ages, in days, at which a password is old that the setting offers; 0 turns the old-password report off. */
export const oldPasswordChoices = [90, 180, 365, 730, 0] as const

/** Whether the synced password check is on while this device has not agreed to it. */
export const needsLeakAnswer = (settings: ReportSettingsView): boolean =>
  settings.leakCheck && settings.leakDevice === 'unasked'

/** The check really runs on this device: on in the synced settings, and agreed to here. */
export const leakCheckRuns = (settings: ReportSettingsView): boolean =>
  settings.leakCheck && settings.leakDevice === 'confirmed'

/**
 * The banner of a synced password check this device has not agreed to: "Turn on here" starts the lookups on this device,
 * "Not on this device" records a refusal here and leaves the synced setting (and the other devices) as they are.
 */
export function LeakBanner(props: { settings: ReportSettingsView; onChanged: () => void }) {
  const say = useToast()
  const [busy, setBusy] = useState(false)
  if (!needsLeakAnswer(props.settings)) return null
  const decide = async (confirmed: boolean) => {
    setBusy(true)
    try {
      await ask('decideLeakCheck', { confirmed })
      props.onChanged()
    } catch (error) {
      say(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Notice kind="warn" class="leak-banner">
      <p class="strong">{t('reports_bannerTitle')}</p>
      <p>{t('reports_bannerBody')}</p>
      <div class="actions start">
        <Button kind="primary" busy={busy} onClick={() => void decide(true)}>
          {t('reports_turnOnHere')}
        </Button>
        <Button busy={busy} onClick={() => void decide(false)}>
          {t('reports_notOnThisDevice')}
        </Button>
      </div>
    </Notice>
  )
}

/** The Settings page's card for the reports. */
export function ReportSettingsSection(props: { vault: Vault }) {
  const say = useToast()
  const [settings, setSettings] = useState<ReportSettingsView>(props.vault.reports)
  const [asking, setAsking] = useState(false)

  const save = async (patch: {
    leakCheck?: boolean
    listRefresh?: boolean
    oldPasswordDays?: number
  }) => {
    try {
      setSettings(await ask('saveReportSettings', { settings: patch }))
      await props.vault.reload()
    } catch (error) {
      say(errorMessage(error))
    }
  }
  /** Takes the settings [work] answers, and asks the vault again (the rows' tags follow the check). */
  const take = async (work: () => Promise<ReportSettingsView>) => {
    try {
      setSettings(await work())
      await props.vault.reload()
    } catch (error) {
      say(errorMessage(error))
    }
  }

  return (
    <Section title={t('reports_settingsTitle')}>
      <Group>
        <Switch
          label={t('popup_breachCheck')}
          detail={t('popup_breachCheckDetail')}
          checked={settings.leakCheck}
          onChange={(on) => (on ? setAsking(true) : void save({ leakCheck: false }))}
        />
        <Switch
          label={t('tools_refreshSwitch')}
          detail={t('tools_refreshDetail')}
          checked={settings.listRefresh}
          onChange={(listRefresh) => void save({ listRefresh })}
        />
        <SelectField
          label={t('reports_oldPasswords')}
          value={settings.oldPasswordDays}
          options={[
            ...oldPasswordChoices,
            // An age another device chose is listed as it is, so the select never shows one that isn't the setting
            ...(oldPasswordChoices.some((days) => days === settings.oldPasswordDays)
              ? []
              : [settings.oldPasswordDays]),
          ].map((days) => ({
            value: days,
            label: days === 0 ? t('reports_oldOff') : t('reports_oldAfter', days),
          }))}
          onChange={(oldPasswordDays) => void save({ oldPasswordDays })}
        />
      </Group>
      {asking && (
        <Confirm
          title={t('reports_notice_title')}
          body={t('reports_notice_body')}
          confirmLabel={t('reports_notice_turnOn')}
          cancelLabel={t('popup_cancel')}
          onConfirm={() => {
            setAsking(false)
            void save({ leakCheck: true })
          }}
          onCancel={() => setAsking(false)}
        />
      )}
      <LeakBanner settings={settings} onChanged={() => void take(() => ask('reportSettings'))} />
      {settings.leakCheck && settings.leakDevice === 'declined' && (
        <Group pad>
          <p class="muted">{t('reports_declinedHere')}</p>
          <div class="actions start">
            <Button onClick={() => void take(() => ask('decideLeakCheck', { confirmed: true }))}>
              {t('reports_turnOnHere')}
            </Button>
          </div>
        </Group>
      )}
      <p class="note-faint">{t('reports_networkCalls')}</p>
    </Section>
  )
}
