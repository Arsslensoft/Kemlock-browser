// The preview tab's page: it asks the background to open the file the address names, reads it a piece at a time, and shows it as an
// image or as a PDF (each from a blob address that is let go when the page goes or the vault locks; a PDF is in the browser's own viewer,
// in a frame of this page, so that the page stays here to take it away on a lock), or as plain text. Download stays: it is the only way to read any other kind. Nothing is kept: the file is closed in the
// core as soon as it is read, and what the page holds goes when the vault locks.
import { useCallback, useEffect, useState } from 'preact/hooks'
import type { Opened } from '../shared/api'
import { Wordmark } from '../shared/brand/brand'
import { Button, Notice } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'
import { useVaultLock } from '../shared/vault-lock'
import { holdBackground } from '../files/keepalive'
import { fileError } from '../popup/file-actions'
import { ask, lockedEvent } from '../popup/send'
import { fileNameOnly } from '../sends/links'
import { fromBase64, saveBlob } from '../sends/files'
import { blobType, previewKind, targetFromHash, textOf, type PreviewTarget } from './kind'

/** What the page shows once the file is open. */
type Shown =
  | { phase: 'loading' }
  | { phase: 'locked' }
  | { phase: 'bad' }
  | { phase: 'failed'; message: string }
  | { phase: 'unsupported'; name: string; blob: Blob }
  | { phase: 'image'; name: string; url: string; blob: Blob }
  | { phase: 'pdf'; name: string; url: string; blob: Blob }
  | { phase: 'text'; name: string; text: string; truncated: boolean; blob: Blob }

const argsOf = (target: PreviewTarget) =>
  target.kind === 'note'
    ? { ref: { kind: 'note' as const, id: target.id }, attachmentId: target.attachmentId }
    : { ref: { kind: 'file' as const, id: target.id } }

/** Opens the file of [target], reads it into a blob, and lets the core's copy go. */
async function load(
  target: PreviewTarget,
): Promise<{ opened: Opened; blob: Blob; parts: Uint8Array<ArrayBuffer>[] }> {
  const release = holdBackground()
  try {
    const opened = await ask('openItemFile', argsOf(target))
    try {
      const kind = previewKind(opened)
      // The blob's type is the one the kind fixes, so that what the file claims to be decides nothing
      const parts: Uint8Array<ArrayBuffer>[] = []
      for (let index = 0; ; index += 1) {
        const data = await ask('readOpened', { handle: opened.handle, index })
        if (data === '') break
        parts.push(fromBase64(data))
      }
      const type = kind === null ? 'application/octet-stream' : blobType(kind, opened)
      return { opened, blob: new Blob(parts, { type }), parts }
    } finally {
      await ask('closeOpened', { handle: opened.handle }).catch(() => undefined)
    }
  } finally {
    release()
  }
}

/** The pieces as one run of bytes. */
function joined(parts: readonly Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of parts) {
    whole.set(part, at)
    at += part.length
  }
  return whole
}

function Head(props: { title: string }) {
  return (
    <header class="preview-head">
      <Wordmark height={20} />
      <h1>{props.title}</h1>
    </header>
  )
}

export function PreviewTab() {
  const [shown, setShown] = useState<Shown>({ phase: 'loading' })
  const [target, setTarget] = useState<PreviewTarget | null>(() => targetFromHash(location.hash))

  // The blob address of a shown image or PDF is let go whenever what is shown changes (a lock, another file), and when the page goes
  useEffect(() => {
    const url = shown.phase === 'image' || shown.phase === 'pdf' ? shown.url : undefined
    return () => {
      if (url !== undefined) URL.revokeObjectURL(url)
    }
  }, [shown])

  const run = useCallback(async (which: PreviewTarget) => {
    setShown({ phase: 'loading' })
    try {
      const { opened, blob: bytes, parts } = await load(which)
      const kind = previewKind(opened)
      const name = opened.name
      if (kind === 'image') {
        setShown({ phase: 'image', name, url: URL.createObjectURL(bytes), blob: bytes })
      } else if (kind === 'pdf') {
        setShown({ phase: 'pdf', name, url: URL.createObjectURL(bytes), blob: bytes })
      } else if (kind === 'text') {
        const { text, truncated } = textOf(joined(parts))
        setShown({ phase: 'text', name, text, truncated, blob: bytes })
      } else {
        setShown({ phase: 'unsupported', name, blob: bytes })
      }
    } catch (failure) {
      const code = failure instanceof Error ? failure.message : ''
      setShown(
        code === 'locked' ? { phase: 'locked' } : { phase: 'failed', message: fileError(failure) },
      )
    }
  }, [])

  // The vault locked: what was decrypted goes before anything else is asked
  useVaultLock(
    () => setShown({ phase: 'locked' }),
    async () => (await ask('pageState')).unlocked,
  )

  useEffect(() => {
    // A hashchange that names the file already shown (one the browser repeats) leaves it as it is, rather than reading it again
    const onHash = () =>
      setTarget((now) => {
        const next = targetFromHash(location.hash)
        return JSON.stringify(next) === JSON.stringify(now) ? now : next
      })
    window.addEventListener('hashchange', onHash)
    // A call the background refused because the vault locked meanwhile (auto-lock, sleep)
    const onLocked = () => setShown({ phase: 'locked' })
    window.addEventListener(lockedEvent, onLocked)
    return () => {
      window.removeEventListener('hashchange', onHash)
      window.removeEventListener(lockedEvent, onLocked)
    }
  }, [])

  useEffect(() => {
    if (target === null) setShown({ phase: 'bad' })
    else void run(target)
  }, [target, run])

  const name =
    shown.phase === 'image' ||
    shown.phase === 'pdf' ||
    shown.phase === 'text' ||
    shown.phase === 'unsupported'
      ? shown.name
      : ''
  useEffect(() => {
    document.title = name === '' ? t('files_previewTab') : `${name} · ${t('files_previewTab')}`
  }, [name])

  const save = (blob: Blob, fileName: string) => saveBlob(blob, fileNameOnly(fileName))

  return (
    <main class="preview-tab">
      <Head title={name === '' ? t('files_previewTab') : name} />
      {shown.phase === 'loading' && (
        <p class="muted" role="status">
          {t('files_previewLoading')}
        </p>
      )}
      {shown.phase === 'locked' && (
        <Notice kind="warn">
          <strong>{t('files_lockedTitle')}</strong> {t('files_previewLocked')}
        </Notice>
      )}
      {shown.phase === 'bad' && <Notice kind="error">{t('files_previewBadAddress')}</Notice>}
      {shown.phase === 'failed' && <Notice kind="error">{shown.message}</Notice>}
      {shown.phase === 'image' && (
        <img class="preview-image" src={shown.url} alt={shown.name} draggable={false} />
      )}
      {shown.phase === 'pdf' && (
        <>
          <p class="muted">{t('files_previewPdf')}</p>
          <iframe class="preview-pdf" src={shown.url} title={shown.name} />
        </>
      )}
      {shown.phase === 'text' && (
        <>
          {shown.truncated && <Notice kind="info">{t('files_previewTruncated')}</Notice>}
          <pre class="preview-text">{shown.text}</pre>
        </>
      )}
      {shown.phase === 'unsupported' && <Notice>{t('files_previewUnsupported')}</Notice>}
      {(shown.phase === 'image' ||
        shown.phase === 'pdf' ||
        shown.phase === 'text' ||
        shown.phase === 'unsupported') && (
        <div class="actions start">
          <Button
            kind="primary"
            label={t('files_downloadNamed', shown.name)}
            onClick={() => save(shown.blob, shown.name)}
          >
            {t('files_download')}
          </Button>
        </div>
      )}
    </main>
  )
}
