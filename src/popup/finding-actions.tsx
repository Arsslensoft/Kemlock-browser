// The actions a finding offers, shared by the Security page and a login's page: switching a login's `http://` addresses to
// `https://` after the person confirms, a link to the site's two-step documentation, and "Change on site" and "Open site" for a
// password finding.
import { useState } from 'preact/hooks'
import type { LoginView } from '../shared/api'
import type { SiteLinks } from '../shared/reports-api'
import { Confirm, useToast } from '../shared/ui/components'
import { errorMessage, t } from '../shared/ui/i18n'
import { safeDocsUrl } from './format'
import { ask } from './send'

/**
 * Dismisses a finding and says so with an Undo, which brings it back (`restoreFinding`). [onChanged] reloads what shows findings, after
 * the dismissal and after the Undo. [onDevice] is for a finding on logins the person may not edit: only this browser then holds it.
 */
export function useDismissFinding(onChanged: () => void | Promise<void>) {
  const say = useToast()
  const restore = async (findingId: string) => {
    try {
      await ask('restoreFinding', { findingId })
      await onChanged()
    } catch (error) {
      say(errorMessage(error))
    }
  }
  return async (findingId: string, onDevice: boolean): Promise<void> => {
    try {
      await ask('dismissFinding', { findingId })
      await onChanged()
    } catch (error) {
      say(errorMessage(error))
      return
    }
    say(t(onDevice ? 'reports_dismissedDevice' : 'reports_dismissedDone'), undefined, {
      label: t('tools_undo'),
      run: () => void restore(findingId),
    })
  }
}

/** "Switch to https": asks first, since the site might not offer https, then rewrites only the login's `http://` addresses. */
export function SwitchToHttps(props: {
  login: LoginView
  /** In a login's note, where the link looks like the note's others. */
  note?: boolean
  onDone: () => void | Promise<void>
}) {
  const say = useToast()
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const switchNow = async () => {
    setBusy(true)
    try {
      await ask('switchToHttps', { loginId: props.login.id })
      setConfirming(false)
      say(t('reports_switchedDone', props.login.name))
      await props.onDone()
    } catch (error) {
      say(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }
  // A login of a shared space the person may only read can't be rewritten: the core would refuse, so the link isn't offered
  if (props.login.space?.canEdit === false) return null
  return (
    <>
      <button
        type="button"
        class={props.note === true ? 'note-link' : 'link-btn hov health-ignore'}
        aria-label={t('reports_switchToHttpsOf', props.login.name)}
        onClick={() => setConfirming(true)}
      >
        {t('reports_switchToHttps')}
      </button>
      {confirming && (
        <Confirm
          title={t('reports_switchTitle', props.login.name)}
          body={t('reports_switchBody')}
          confirmLabel={t('reports_switchToHttps')}
          cancelLabel={t('popup_cancel')}
          busy={busy}
          onConfirm={() => void switchNow()}
          onCancel={() => setConfirming(false)}
        />
      )}
    </>
  )
}

/** A link to a page that explains two-step sign-in at the site: only an `https://` address becomes one. */
export function DocsLink(props: { address: string | null | undefined; site: string }) {
  const href = safeDocsUrl(props.address)
  if (href === undefined) return null
  return (
    <a
      class="link-btn hov health-ignore"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={t('reports_docsOf', props.site)}
    >
      {t('reports_docs')}
    </a>
  )
}

/**
 * "Change on site" and "Open site" for a login with a password finding. The addresses are the core's, built from a public hostname of
 * the login (none for an IP address, a local name or a host with a port or a path), so a login without one has no links. Nothing is
 * asked of the site first: they are plain links, opened in a new tab without the opener or the referrer.
 */
export function SiteActions(props: { name: string; links: SiteLinks | undefined }) {
  if (props.links === undefined) return null
  const change = safeDocsUrl(props.links.change)
  const site = safeDocsUrl(props.links.site)
  return (
    <>
      {change !== undefined && (
        <a
          class="link-btn hov health-ignore"
          href={change}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t('reports_changeOnSiteOf', props.name)}
        >
          {t('reports_changeOnSite')}
        </a>
      )}
      {site !== undefined && (
        <a
          class="link-btn hov health-ignore"
          href={site}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t('reports_openSiteOf', props.name)}
        >
          {t('reports_openSite')}
        </a>
      )}
    </>
  )
}
