// Settings: locking, the clipboard, pages, the security reports, sync, site access and removal.
import { useState } from 'preact/hooks'
import type { Settings as SettingsValue, TabView } from '../shared/api'
import { detect } from '../shared/capabilities'
import {
  Button,
  Group,
  Notice,
  PageHeader,
  Section,
  SelectField,
  Switch,
  useLoad,
  useToast,
} from '../shared/ui/components'
import { errorMessage, t } from '../shared/ui/i18n'
import type { Vault } from './data'
import { ExcludedSitesSection } from './excluded-sites'
import { openSetup } from './links'
import { PasskeySettings } from './passkeys'
import { ReportSettingsSection } from './report-settings'
import { RemoveKemlock } from './lock'
import { ask } from './send'
import { ShortcutsSection } from './shortcuts-settings'
import { SyncCard } from './sync-card'
import { TechnicalDetails } from './technical-details'
import { PinSection } from './pin'
import {
  AppearanceSection,
  AutoLockChoice,
  PasswordSection,
  passwordErrorText,
} from './shell-settings'
import { WindowSection } from './shell-buttons'
import { PasskeyUnlockCard } from './unlock-card'
import { TransferCard } from './transfer-card'

const allSites = { origins: ['<all_urls>'] }

const clipboardOptions = [10, 30, 60, 120] as const

export function SettingsPage(props: {
  vault: Vault
  /** The tab in front, for the settings of its site. */
  tab?: TabView
  onBack: () => void
  onRemoved: () => void
}) {
  const say = useToast()
  const [settings, setSettings] = useState<SettingsValue>(props.vault.settings)
  const [error, setError] = useState<string | undefined>()
  const granted = useLoad(() => ask('allSitesGranted'))
  const [grantedNow, setGrantedNow] = useState<boolean | undefined>()
  const hasAllSites = grantedNow ?? granted.value ?? false

  const save = async (patch: Partial<SettingsValue>, password?: string) => {
    try {
      const next = await ask('saveSettings', {
        settings: patch,
        ...(password === undefined ? {} : { password }),
      })
      setSettings(next)
      setError(undefined)
      await props.vault.reload()
    } catch (failure) {
      setError(password === undefined ? errorMessage(failure) : passwordErrorText(failure))
    }
  }

  // The browser asks for a permission only from the click that wants it, so this stays in the
  // switch's own turn: no await comes before `request`.
  const needsAllSites = (name: 'buttonsOnPages' | 'listOnFocus') => (on: boolean) => {
    if (!on) {
      void save({ [name]: false })
      return
    }
    chrome.permissions.request(allSites).then(
      (ok) => {
        setGrantedNow(ok)
        if (ok) void save({ [name]: true })
        else say(t('popup_accessRefused'))
      },
      (failure) => setError(errorMessage(failure)),
    )
  }

  const stopAllSites = async () => {
    try {
      await chrome.permissions.remove(allSites)
      setGrantedNow(false)
      await save({ buttonsOnPages: false, listOnFocus: false })
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }

  const can = detect()
  return (
    <div class="screen">
      <PageHeader title={t('popup_settings')} onBack={props.onBack} backLabel={t('popup_back')} />
      <div class="body">
        {error !== undefined && <Notice kind="error">{error}</Notice>}

        <Section title={t('popup_sectionLock')}>
          <Group>
            <AutoLockChoice
              value={settings.autoLockMinutes}
              onChange={(autoLockMinutes, password) => void save({ autoLockMinutes }, password)}
            />
            <Switch
              label={t('popup_lockOnSleep')}
              // Where the browser has an idle state that never says the screen is locked (Firefox), say what the switch does not do
              detail={can.idle && !can.idleReportsLocked ? t('popup_lockOnSleepOnly') : undefined}
              checked={settings.lockOnSleep}
              onChange={(lockOnSleep) => void save({ lockOnSleep })}
            />
            <SelectField
              label={t('popup_clipboardClear')}
              value={settings.clipboardSeconds}
              options={clipboardOptions.map((seconds) => ({
                value: seconds,
                label: t('popup_seconds', seconds),
              }))}
              onChange={(clipboardSeconds) => void save({ clipboardSeconds })}
            />
          </Group>
        </Section>

        <PasswordSection />

        <PinSection />

        <PasskeyUnlockCard />

        <AppearanceSection />

        <WindowSection />

        <Section title={t('popup_sectionPages')}>
          <Group>
            <Switch
              label={t('popup_buttonsOnPages')}
              detail={t('popup_buttonsOnPagesDetail')}
              checked={settings.buttonsOnPages && hasAllSites}
              onChange={needsAllSites('buttonsOnPages')}
            />
            <Switch
              label={t('popup_listOnFocus')}
              detail={t('popup_listOnFocusDetail')}
              checked={settings.listOnFocus && hasAllSites}
              onChange={needsAllSites('listOnFocus')}
            />
            <Switch
              label={t('popup_codeAfterPassword')}
              checked={settings.codeAfterPassword}
              onChange={(codeAfterPassword) => void save({ codeAfterPassword })}
            />
            <Switch
              label={t('popup_offerToSave')}
              checked={settings.offerToSave}
              onChange={(offerToSave) => void save({ offerToSave })}
            />
            <Switch
              label={t('fill_onLoad')}
              detail={t('fill_onLoadDetail')}
              checked={settings.fillOnLoad === true}
              onChange={(fillOnLoad) => void save({ fillOnLoad })}
            />
          </Group>
        </Section>

        <ExcludedSitesSection />

        <ShortcutsSection />

        <ReportSettingsSection vault={props.vault} />

        <PasskeySettings
          settings={settings}
          tab={props.tab}
          onSave={save}
          onGranted={() => setGrantedNow(true)}
        />

        <SyncCard />

        <TransferCard />

        <Section title={t('popup_siteAccess')}>
          <Group pad>
            <p class="muted">{t(hasAllSites ? 'popup_accessAll' : 'popup_accessClick')}</p>
            {hasAllSites && (
              <div class="actions start">
                <Button onClick={() => void stopAllSites()}>{t('popup_stopAllSites')}</Button>
              </div>
            )}
          </Group>
        </Section>

        <Section title={t('popup_sectionThisBrowser')}>
          <Group>
            <div class="this-browser">
              <div class="actions start">
                <Button icon="refresh" onClick={() => openSetup('again')}>
                  {t('popup_setUpAgain')}
                </Button>
              </div>
              <p class="muted small">{t('popup_setUpAgainNote')}</p>
            </div>
            <div class="remove-row">
              <RemoveKemlock onRemoved={props.onRemoved} />
            </div>
          </Group>
        </Section>

        <TechnicalDetails />
      </div>
    </div>
  )
}
