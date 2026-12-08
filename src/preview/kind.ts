// What a file may be previewed as, and how: images, PDFs and plain text, decided by the file's name and media type, and shown from a
// blob whose type is one this file picks, never the type the file claims (a file named `a.html` that says `text/html` is shown as
// nothing). Pure: the page's side effects are in app.tsx.

export type PreviewKind = 'image' | 'pdf' | 'text'

/** The image types that are shown, by file extension. An SVG is shown through an image, which runs none of its scripts. */
const imageByExtension: ReadonlyMap<string, string> = new Map([
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['gif', 'image/gif'],
  ['webp', 'image/webp'],
  ['bmp', 'image/bmp'],
  ['avif', 'image/avif'],
  ['svg', 'image/svg+xml'],
])

const imageTypes = new Set(imageByExtension.values())

/** The extensions of files read as plain text. */
const textExtensions = new Set([
  'txt',
  'md',
  'log',
  'csv',
  'json',
  'xml',
  'yaml',
  'yml',
  'ini',
  'conf',
  'toml',
])

/** The most of a text file that is shown, in bytes. */
export const maxTextBytes = 1024 * 1024

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot < 0 ? '' : name.slice(dot + 1).toLowerCase()
}

/** The media type without its parameters, in lower case. */
function bareType(type: string | undefined): string {
  return (type ?? '').split(';')[0]!.trim().toLowerCase()
}

/** What [file] is previewed as, or null when it is not one of the kinds that are. */
export function previewKind(file: { name: string; type?: string }): PreviewKind | null {
  const type = bareType(file.type)
  const extension = extensionOf(file.name)
  if (type === 'application/pdf' || extension === 'pdf') return 'pdf'
  if (imageTypes.has(type) || imageByExtension.has(extension)) return 'image'
  if (type === 'text/plain' || textExtensions.has(extension)) return 'text'
  return null
}

/**
 * The type of the blob a file is shown from: fixed by its kind, and for an image one of the listed image types (the file's own, when it
 * names one, else the one its extension names). Never `text/html` or anything a browser would run.
 */
export function blobType(kind: PreviewKind, file: { name: string; type?: string }): string {
  switch (kind) {
    case 'pdf':
      return 'application/pdf'
    case 'text':
      return 'text/plain;charset=utf-8'
    case 'image': {
      const type = bareType(file.type)
      return imageTypes.has(type)
        ? type
        : (imageByExtension.get(extensionOf(file.name)) ?? 'image/png')
    }
  }
}

/** The text of [bytes] as UTF-8, at most [maxTextBytes] of it, and whether more was left out. */
export function textOf(bytes: Uint8Array): { text: string; truncated: boolean } {
  const truncated = bytes.length > maxTextBytes
  const shown = truncated ? bytes.subarray(0, maxTextBytes) : bytes
  return { text: new TextDecoder('utf-8', { fatal: false }).decode(shown), truncated }
}

/** What the preview tab's address names: a note's attachment, or a File item. */
export type PreviewTarget =
  | { kind: 'note'; id: string; attachmentId: string }
  | { kind: 'file'; id: string }

// An entry's id: a UUID or the app's own (base64url), never longer than the core takes
const idPattern = '([A-Za-z0-9_.-]{1,100})'

/** The file [hash] names: `#note/<note id>/<attachment id>` or `#file/<file id>`; null for anything else. */
export function targetFromHash(hash: string): PreviewTarget | null {
  const note = new RegExp(`^#note/${idPattern}/${idPattern}$`).exec(hash)
  if (note !== null) return { kind: 'note', id: note[1]!, attachmentId: note[2]! }
  const file = new RegExp(`^#file/${idPattern}$`).exec(hash)
  return file === null ? null : { kind: 'file', id: file[1]! }
}

/** The hash that names [target]. */
export function hashOf(target: PreviewTarget): string {
  return target.kind === 'note' ? `#note/${target.id}/${target.attachmentId}` : `#file/${target.id}`
}
