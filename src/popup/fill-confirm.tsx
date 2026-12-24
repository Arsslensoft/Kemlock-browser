// The question the popup asks before it fills a page that is not the plain case: an http page, a frame inside the page (a payment
// provider's), another site than the login's, or an address that looks like another site's. `fillChecked` asks the background what
// the fill would reach (`fillPlan`), asks the person if it must, and fills only the frame they were shown.
import { useEffect, useState } from 'preact/hooks'
import type { FillPlan } from '../shared/fill-api'
import { Confirm } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import './fill.css'
import { ask } from './send'

/** What the popup fills with: a login, a code, a card or an identity. */
export type FillItem = { loginId?: string; codeId?: string; cardId?: string; identityId?: string }

type Wait = NonNullable<FillPlan['confirm']>

interface Pending {
  wait: Wait
  done: (yes: boolean) => void
}

let pending: Pending | undefined
const listeners = new Set<() => void>()
const notify = () => listeners.forEach((listener) => listener())

/** Shows the question and answers with the person's word; a second question cancels the first. */
export function askToFill(wait: Wait): Promise<boolean> {
  pending?.done(false)
  return new Promise((resolve) => {
    pending = {
      wait,
      done: (yes) => {
        if (pending?.wait === wait) pending = undefined
        notify()
        resolve(yes)
      },
    }
    notify()
  })
}

/**
 * Fills the tab with the item, after asking when the fill would reach an http page, a frame inside the page, or another site;
 * false when the person said no. A refused or failed plan does not stop the fill: the background checks the same things again and
 * refuses what needs a yes (`blocked`) on its own.
 */
export async function fillChecked(tabId: number, item: FillItem): Promise<boolean> {
  let wait: FillPlan['confirm']
  try {
    wait = (await ask('fillPlan', { tabId, ...item })).confirm
  } catch {
    wait = null
  }
  if (wait === null) {
    await ask('fill', { tabId, ...item })
    return true
  }
  if (!(await askToFill(wait))) return false
  // The address the person said yes to goes with it: the frame may have gone elsewhere while they read it
  await ask('fill', {
    tabId,
    ...item,
    frameId: wait.frameId,
    confirmed: true,
    shownOrigin: wait.origin,
  })
  return true
}

/** Where the question shows; the popup renders it once, over every page. */
export function FillConfirmHost() {
  const [, setTick] = useState(0)
  useEffect(() => {
    const listener = () => setTick((tick) => tick + 1)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      // The popup closed with the question open: it is answered no
      pending?.done(false)
    }
  }, [])
  if (pending === undefined) return null
  const { wait, done } = pending
  const body =
    wait.reason === 'lookAlike'
      ? t('fill_confirm_lookAlike', wait.origin, wait.lookAlikeOf ?? '')
      : t(`fill_confirm_${wait.reason}`, wait.origin)
  return (
    <div class="fill-confirm">
      <Confirm
        title={t(`fill_confirm_${wait.reason}_title`)}
        body={body}
        confirmLabel={t('fill_confirm_yes')}
        cancelLabel={t('popup_cancel')}
        danger
        onCancel={() => done(false)}
        onConfirm={() => done(true)}
      />
    </div>
  )
}
