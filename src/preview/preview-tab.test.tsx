// @vitest-environment jsdom
import { h } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Send from '../popup/send'
import { filesMessage, installFilesChrome } from '../popup/files-testing'
import {
  background,
  button,
  click,
  mount,
  settle,
  text,
  unmountAll,
  vaultState,
} from '../popup/testing'
import { ToastProvider } from '../shared/ui/components'
import { toBase64 } from '../sends/files'
import { PreviewTab } from './app'

vi.mock('../popup/send', async (importActual) => {
  const actual = await importActual<typeof Send>()
  const { background } = await import('../popup/testing')
  return {
    ...actual,
    ask: (...args: [string, Record<string, unknown>?]) => background.ask(...args),
  }
})

const t = (name: string, ...subs: (string | number)[]) => filesMessage('en', name, subs)
const mountTab = () => mount(h(ToastProvider, null, h(PreviewTab, null)))

let fake: ReturnType<typeof installFilesChrome>
let created: Blob[]
let revoked: string[]
let downloads: string[]

beforeEach(() => {
  fake = installFilesChrome()
  background.reset()
  created = []
  revoked = []
  downloads = []
  location.hash = ''
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: (blob: Blob) => {
        created.push(blob)
        return `blob:kemlock/${created.length}`
      },
      revokeObjectURL: (url: string) => {
        revoked.push(url)
      },
    }),
  )
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download)
  })
})

afterEach(() => {
  unmountAll()
  location.hash = ''
  vi.restoreAllMocks()
})

const bytesOf = (value: string) => new TextEncoder().encode(value)

/** The handlers of a vault that holds a file of [name] and [type] with [content], read in two pieces. */
function holding(
  name: string,
  type: string,
  content: Uint8Array,
  over: Record<string, unknown> = {},
) {
  const half = Math.ceil(content.length / 2)
  const pieces = [content.subarray(0, half), content.subarray(half)].filter(
    (piece) => piece.length > 0,
  )
  return {
    pageState: () => vaultState({ fileSync: 'kemlock' }),
    openItemFile: () => ({ handle: 'o1', size: content.length, name, type }),
    readOpened: (args: { index: number }) =>
      pieces[args.index] === undefined ? '' : toBase64(pieces[args.index]!),
    closeOpened: () => undefined,
    ...over,
  } as never
}

describe('the preview tab', () => {
  it('shows an image from a blob of an image type, and lets the address go with the page', async () => {
    location.hash = '#file/f1'
    background.reset(holding('cat.png', 'image/png', bytesOf('not really a png')))
    const root = await mountTab()
    const image = root.querySelector('img.preview-image')!
    expect(image.getAttribute('src')).toBe('blob:kemlock/1')
    expect(image.getAttribute('alt')).toBe('cat.png')
    expect(created[0]?.type).toBe('image/png')
    expect(background.of('openItemFile')[0]?.args).toEqual({ ref: { kind: 'file', id: 'f1' } })
    expect(background.of('closeOpened')).toHaveLength(1)
    expect(revoked).toEqual([])
    unmountAll()
    expect(revoked).toEqual(['blob:kemlock/1'])
  })

  it('shows a note’s attachment of any claimed type as the type its kind fixes, never as HTML', async () => {
    location.hash = '#note/n1/a1'
    background.reset(holding('trick.svg', 'text/html', bytesOf('<svg onload=alert(1)/>')))
    const root = await mountTab()
    expect(background.of('openItemFile')[0]?.args).toEqual({
      ref: { kind: 'note', id: 'n1' },
      attachmentId: 'a1',
    })
    expect(created[0]?.type).toBe('image/svg+xml')
    expect(root.querySelector('img.preview-image')).not.toBeNull()
    expect(root.querySelector('iframe, object, embed')).toBeNull()
  })

  it('shows plain text as text, not as markup', async () => {
    location.hash = '#file/f1'
    background.reset(holding('notes.txt', 'text/plain', bytesOf('<b>hello</b> world')))
    const root = await mountTab()
    const pre = root.querySelector('pre')!
    expect(pre.textContent).toBe('<b>hello</b> world')
    expect(pre.querySelector('b')).toBeNull()
    expect(text(root)).not.toContain(t('files_previewTruncated'))
  })

  it('cuts a long text at a megabyte and says so', async () => {
    location.hash = '#file/f1'
    background.reset(holding('big.log', 'text/plain', new Uint8Array(1024 * 1024 + 10).fill(0x61)))
    const root = await mountTab()
    expect(text(root)).toContain(t('files_previewTruncated'))
    expect(root.querySelector('pre')!.textContent).toHaveLength(1024 * 1024)
  })

  it('shows a PDF in a frame of this page, from a blob of the PDF type, and lets it go when the vault locks', async () => {
    location.hash = '#file/f1'
    background.reset(holding('lease.pdf', 'application/pdf', bytesOf('%PDF-1.4')))
    const root = await mountTab()
    expect(created[0]?.type).toBe('application/pdf')
    expect(root.querySelector('iframe')?.getAttribute('src')).toBe('blob:kemlock/1')
    background.set({ pageState: (() => vaultState({ unlocked: false })) as never })
    await act(() => {
      fake.lock()
    })
    await settle()
    expect(root.querySelector('iframe')).toBeNull()
    expect(text(root)).toContain(t('files_lockedTitle'))
    expect(revoked).toEqual(['blob:kemlock/1'])
  })

  it('offers only the download of a kind it does not preview, and downloads under the file’s name', async () => {
    location.hash = '#file/f1'
    background.reset(holding('movie.mp4', 'video/mp4', bytesOf('xx')))
    const root = await mountTab()
    expect(text(root)).toContain(t('files_previewUnsupported'))
    expect(root.querySelector('img.preview-image, pre')).toBeNull()
    await click(button(root, t('files_downloadNamed', 'movie.mp4')))
    expect(downloads).toEqual(['movie.mp4'])
  })

  it('says so for an address that names no file, and asks the background for nothing', async () => {
    location.hash = '#file/../../x'
    background.reset(holding('a.txt', 'text/plain', bytesOf('x')))
    const root = await mountTab()
    expect(text(root)).toContain(t('files_previewBadAddress'))
    expect(background.of('openItemFile')).toHaveLength(0)
  })

  it('says the vault is locked, and shows nothing, when the core refuses', async () => {
    location.hash = '#file/f1'
    background.reset(
      holding('a.txt', 'text/plain', bytesOf('x'), {
        openItemFile: () => {
          throw new Error('locked')
        },
      }),
    )
    const root = await mountTab()
    expect(text(root)).toContain(t('files_lockedTitle'))
    expect(root.querySelector('pre, img.preview-image')).toBeNull()
  })

  it('lets the image go when the vault locks', async () => {
    location.hash = '#file/f1'
    background.reset(holding('cat.png', 'image/png', bytesOf('png')))
    const root = await mountTab()
    expect(root.querySelector('img.preview-image')).not.toBeNull()
    background.set({ pageState: (() => vaultState({ unlocked: false })) as never })
    await act(() => {
      fake.lock()
    })
    await settle()
    expect(root.querySelector('img.preview-image')).toBeNull()
    expect(text(root)).toContain(t('files_lockedTitle'))
    expect(revoked).toEqual(['blob:kemlock/1'])
  })

  it('closes the core’s copy even when reading fails', async () => {
    location.hash = '#file/f1'
    background.reset(
      holding('a.txt', 'text/plain', bytesOf('x'), {
        readOpened: () => {
          throw new Error('failed')
        },
      }),
    )
    const root = await mountTab()
    expect(background.of('closeOpened')).toHaveLength(1)
    expect(root.querySelector('pre')).toBeNull()
  })
})
