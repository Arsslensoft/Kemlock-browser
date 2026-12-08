import { describe, expect, it } from 'vitest'
import {
  blobType,
  hashOf,
  maxTextBytes,
  previewKind,
  targetFromHash,
  textOf,
  type PreviewTarget,
} from './kind'

describe('previewKind', () => {
  it('previews images, PDFs and plain text, by the media type or the extension', () => {
    expect(previewKind({ name: 'a.png', type: 'image/png' })).toBe('image')
    expect(previewKind({ name: 'photo.JPG' })).toBe('image')
    expect(previewKind({ name: 'logo.svg', type: 'image/svg+xml' })).toBe('image')
    expect(previewKind({ name: 'scan', type: 'image/webp' })).toBe('image')
    expect(previewKind({ name: 'lease.pdf', type: 'application/pdf' })).toBe('pdf')
    expect(previewKind({ name: 'LEASE.PDF' })).toBe('pdf')
    expect(previewKind({ name: 'readme.txt', type: 'text/plain; charset=utf-8' })).toBe('text')
    expect(previewKind({ name: 'data.json' })).toBe('text')
    expect(previewKind({ name: 'notes.md', type: 'application/octet-stream' })).toBe('text')
  })

  it('leaves out anything else, HTML and scripts included', () => {
    expect(previewKind({ name: 'page.html', type: 'text/html' })).toBeNull()
    expect(previewKind({ name: 'run.js', type: 'text/javascript' })).toBeNull()
    expect(previewKind({ name: 'archive.zip', type: 'application/zip' })).toBeNull()
    expect(previewKind({ name: 'noextension' })).toBeNull()
    expect(previewKind({ name: 'movie.mp4', type: 'video/mp4' })).toBeNull()
    expect(previewKind({ name: 'a.constructor' })).toBeNull()
    expect(previewKind({ name: 'a.toString' })).toBeNull()
  })
})

describe('blobType', () => {
  it('fixes the type by the kind, whatever the file says', () => {
    expect(blobType('pdf', { name: 'a.pdf', type: 'text/html' })).toBe('application/pdf')
    expect(blobType('text', { name: 'a.txt', type: 'text/html' })).toBe('text/plain;charset=utf-8')
  })

  it('gives an image one of the listed image types, never one that would run', () => {
    expect(blobType('image', { name: 'a.png', type: 'image/gif' })).toBe('image/gif')
    expect(blobType('image', { name: 'a.svg', type: 'text/html' })).toBe('image/svg+xml')
    expect(blobType('image', { name: 'a.jpeg' })).toBe('image/jpeg')
    expect(blobType('image', { name: 'unknown', type: 'image/x-weird' })).toBe('image/png')
  })
})

describe('textOf', () => {
  it('decodes UTF-8 and says nothing was left out', () => {
    expect(textOf(new TextEncoder().encode('café ☕'))).toEqual({
      text: 'café ☕',
      truncated: false,
    })
  })

  it('shows the first megabyte of a longer file and says so', () => {
    const { text, truncated } = textOf(new Uint8Array(maxTextBytes + 5).fill(0x61))
    expect(truncated).toBe(true)
    expect(text).toHaveLength(maxTextBytes)
  })

  it('does not throw on bytes that are not UTF-8', () => {
    expect(textOf(Uint8Array.of(0xff, 0x61)).text).toContain('a')
  })
})

describe('the address of a preview', () => {
  it('names a note’s attachment or a File item, and reads back what it wrote', () => {
    const targets: PreviewTarget[] = [
      { kind: 'file', id: 'f1' },
      { kind: 'note', id: 'n-1', attachmentId: 'a_2.x' },
    ]
    for (const target of targets) expect(targetFromHash(hashOf(target))).toEqual(target)
    expect(hashOf(targets[0]!)).toBe('#file/f1')
    expect(hashOf(targets[1]!)).toBe('#note/n-1/a_2.x')
  })

  it('names nothing for any other hash', () => {
    const others = ['', '#', '#file/', '#file/a/b', '#note/a', '#note/a/b/c', '#file/a b']
    for (const hash of [...others, '#x/y', '#file/../x'])
      expect(targetFromHash(hash), hash).toBeNull()
    expect(targetFromHash(`#file/${'a'.repeat(101)}`)).toBeNull()
  })
})
