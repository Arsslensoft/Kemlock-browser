import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { parsePageMessage } from './messages'

const kinds = ['trash', 'restoreFromTrash', 'deleteFromTrash', 'emptyTrash']

describe('the Trash requests', () => {
  it('keep their known fields and drop what a sender adds', () => {
    expect(parsePageMessage({ kind: 'restoreFromTrash', ids: ['a', 'b'], host: 'x' })).toEqual({
      kind: 'restoreFromTrash',
      ids: ['a', 'b'],
    })
    expect(parsePageMessage({ kind: 'deleteFromTrash', ids: ['a'], x: 1 })).toEqual({
      kind: 'deleteFromTrash',
      ids: ['a'],
    })
    for (const kind of ['trash', 'emptyTrash'])
      expect(parsePageMessage({ kind, ids: ['a'], x: 1 })).toEqual({ kind })
    // Nothing to change is a request like any other
    expect(parsePageMessage({ kind: 'restoreFromTrash', ids: [] })).toEqual({
      kind: 'restoreFromTrash',
      ids: [],
    })
  })

  it('refuse what is missing, of the wrong kind, or too long', () => {
    for (const kind of ['restoreFromTrash', 'deleteFromTrash'])
      for (const raw of [
        { kind },
        { kind, ids: 'a' },
        { kind, ids: [7] },
        { kind, ids: [''] },
        { kind, ids: ['x'.repeat(129)] },
        { kind, ids: Array.from({ length: 5001 }, (_, index) => `id-${index}`) },
        { kind, ids: { length: 1, 0: 'a' } },
      ])
        expect(parsePageMessage(raw), JSON.stringify(raw).slice(0, 80)).toBeNull()
  })

  it('are never made to throw, whatever they carry', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...kinds),
        fc.dictionary(fc.string({ maxLength: 12 }), fc.anything({ maxDepth: 3 }), { maxKeys: 6 }),
        (kind, rest) => {
          const parsed = parsePageMessage({ ...rest, kind })
          if (parsed !== null) expect(parsed.kind).toBe(kind)
        },
      ),
      { numRuns: 200 },
    )
  })
})
