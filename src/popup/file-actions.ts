// What the pages of files share: how a file is described (size, kind), saving one to the downloads, opening the files tab, and what is
// said when the core refuses. Files are kept by Klavidor Server, by the WebDAV folder or by this browser alone (`fileSync`).
import { useState } from 'preact/hooks'
import type { FileSync, ItemRef, SyncStatus } from '../shared/api'
import { holdBackground } from '../files/keepalive'
import { readFile, saveBlob } from '../sends/files'
import { fileNameOnly } from '../sends/links'
import { errorMessage, hasMessage, t } from '../shared/ui/i18n'
import { hashOf, previewKind, type PreviewTarget } from '../preview/kind'
import { ask } from './send'
import { useSyncStatus } from './sync-state'

/** The most a file holds, as the app limits it: 50 MiB. */
export const itemFileLimit = 50 * 1024 * 1024

/** How many files a note holds. */
export const noteFileLimit = 100

/** A file's size as the app shows it. */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return t('items_sizeBytes', bytes)
  if (bytes < 1024 * 1024) return t('items_sizeKb', Math.max(1, Math.round(bytes / 1024)))
  return t('items_sizeMb', (bytes / (1024 * 1024)).toFixed(1))
}

const kindsByExtension: Record<string, string> = {
  txt: 'text',
  md: 'text',
  pdf: 'pdf',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  mp3: 'audio',
  wav: 'audio',
  m4a: 'audio',
  flac: 'audio',
  mp4: 'video',
  mov: 'video',
  webm: 'video',
  mkv: 'video',
}

/**
 * What kind of file it is, in a word ("Text", "PDF", "Image", "Audio", "Video"); any other file by its extension in capitals ("ZIP"),
 * or by its media type's subtype when it has no extension. Empty when nothing says.
 */
export function fileKind(file: { name: string; type?: string }): string {
  const media = file.type ?? ''
  if (media === 'application/pdf') return 'PDF'
  if (media === 'text/plain') return t('files_kind_text')
  const family = media.split('/')[0] ?? ''
  if (family === 'image' || family === 'audio' || family === 'video')
    return t(`files_kind_${family}`)
  const extension = file.name.includes('.') ? (file.name.split('.').pop() ?? '').toLowerCase() : ''
  const known = kindsByExtension[extension]
  if (known === 'pdf') return 'PDF'
  if (known !== undefined) return t(`files_kind_${known}`)
  const subtype = media.split('/')[1]?.split(/[;+]/)[0] ?? ''
  const label = extension.length > 0 && extension.length <= 5 ? extension : subtype
  return label === '' ? '' : label.toUpperCase()
}

/** "PDF · 2.4 MB": the kind and the size, whichever are known. */
export function fileDetail(file: { name: string; type?: string; size?: number }): string {
  return [fileKind(file), file.size === undefined ? '' : fileSize(file.size)]
    .filter((part) => part !== '')
    .join(' · ')
}

/** What the core said when a file would not go, in words: its codes by name, anything else as the popup says errors. */
export function fileError(error: unknown): string {
  const code = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  if (code === 'unavailable') return t('files_needSync')
  const name = `files_error_${code}`
  return code !== '' && hasMessage(name) ? t(name) : errorMessage(error)
}

/**
 * Saves the file of [ref] (a File item, or a note's attachment) to the downloads: the background opens it, the pieces are read one at
 * a time into a blob, the browser saves the blob under the file's name, and the background lets the file go. A port is held open
 * to the background while it runs: the background closes what the file's pieces were read from if the popup goes away first.
 */
export async function downloadItemFile(
  ref: ItemRef,
  attachmentId: string | undefined,
  fallbackName: string,
): Promise<void> {
  const release = holdBackground()
  try {
    const opened = await ask(
      'openItemFile',
      attachmentId === undefined ? { ref } : { ref, attachmentId },
    )
    try {
      const blob = await readFile((index) => ask('readOpened', { handle: opened.handle, index }))
      saveBlob(blob, fileNameOnly(opened.name === '' ? fallbackName : opened.name))
    } finally {
      await ask('closeOpened', { handle: opened.handle }).catch(() => undefined)
    }
  } finally {
    release()
  }
}

/** Opens the preview tab on [target]'s file (an image, a PDF or text); the popup closes when it opens. */
export function openPreview(target: PreviewTarget): void {
  void chrome.tabs.create({
    url: chrome.runtime.getURL(`src/preview/index.html${hashOf(target)}`),
  })
}

/** Whether [file] can be previewed: it is an image, a PDF or plain text. */
export const canPreview = (file: { name: string; type?: string }): boolean =>
  previewKind(file) !== null

/** Opens the files tab, at its page by the hash (`newFile`, `replace/<id>`, `attach/<noteId>`); the popup closes when it opens. */
export function openFilesTab(hash: string): void {
  void chrome.tabs.create({ url: chrome.runtime.getURL(`src/files/index.html#${hash}`) })
}

/**
 * What files can do under [sync] (the sync status): where they are kept, or 'readOnly'. A vault that syncs nowhere (null) keeps them in
 * this browser ('local', as the core says): the pages that ask are the unlocked vault's, and a locked one has no status to read.
 */
export const fileSyncOf = (sync: SyncStatus | null): FileSync =>
  sync === null ? 'local' : (sync.fileSync ?? 'readOnly')

/** Whether files can be added, downloaded and removed: anywhere they are kept, which is every place but a locked vault's. */
export const filesWritable = (sync: FileSync | undefined): boolean =>
  sync !== undefined && sync !== 'readOnly'

/**
 * Whether a file can be tried now: anywhere the vault keeps files but a locked one. A file Klavidor Server doesn't hold yet may still be
 * held by this browser until it goes up, and the core opens it from there; one nothing holds fails with a message (`fileError`).
 */
export const fileReady = (sync: FileSync | undefined): boolean => filesWritable(sync)

/** Whether Klavidor Server holds the file, where the vault keeps its files there; anywhere else the question is not asked. */
export const fileUploaded = (sync: FileSync | undefined, onServer: boolean): boolean =>
  sync !== 'kemlock' || onServer

/**
 * Where files can be changed from here: 'kemlock', 'webdav' or 'local' by where the vault keeps them, 'readOnly' for a locked vault.
 * Undefined while it is still being asked.
 */
export function useFileSync(): FileSync | undefined {
  const [sync] = useSyncStatus()
  return sync === undefined ? undefined : fileSyncOf(sync)
}

/** Downloads for a page: [busy] is the attachment being fetched now ('' for a File item's own), [failed] why the last one did not. */
export function useDownload(ref: ItemRef) {
  const [busy, setBusy] = useState<string | undefined>()
  const [failed, setFailed] = useState<string | undefined>()
  const download = async (attachmentId: string | undefined, name: string) => {
    setBusy(attachmentId ?? '')
    setFailed(undefined)
    try {
      await downloadItemFile(ref, attachmentId, name)
    } catch (error) {
      setFailed(fileError(error))
    } finally {
      setBusy(undefined)
    }
  }
  return { busy, failed, download }
}
