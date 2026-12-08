// The requests of the autofill gaps (src/shared/fill-api.ts): what each keeps, and what it refuses. The exclusion's and the image
// code's choice are named `what` and `which`: `kind` is the request's own name on the wire, and a field of that name would overwrite it.
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { parseContentMessage, parseContextTarget, parsePageMessage } from './messages'

const kinds = [
  'excludedSites',
  'excludeSite',
  'includeSite',
  'clearOlderExclusions',
  'hideButtonHere',
  'fillPlan',
  'takeImageCode',
]

describe('the autofill gap requests', () => {
  it('keep their known fields and drop what a sender adds', () => {
    expect(
      parsePageMessage({
        kind: 'excludeSite',
        host: 'https://example.com/x',
        what: 'save',
        extra: 1,
      }),
    ).toEqual({ kind: 'excludeSite', host: 'https://example.com/x', what: 'save' })
    expect(
      parsePageMessage({ kind: 'includeSite', host: 'example.com', what: 'passkeys', x: 1 }),
    ).toEqual({
      kind: 'includeSite',
      host: 'example.com',
      what: 'passkeys',
    })
    expect(parsePageMessage({ kind: 'takeImageCode', which: 'migration', x: 1 })).toEqual({
      kind: 'takeImageCode',
      which: 'migration',
    })
    expect(
      parsePageMessage({
        kind: 'hideButtonHere',
        tabId: 7,
        frameId: 0,
        fieldId: 'f1',
        token: 't',
        x: 1,
      }),
    ).toEqual({ kind: 'hideButtonHere', tabId: 7, frameId: 0, fieldId: 'f1', token: 't' })
    expect(parsePageMessage({ kind: 'fillPlan', tabId: 7, cardId: 'c1', x: 1 })).toEqual({
      kind: 'fillPlan',
      tabId: 7,
      cardId: 'c1',
    })
    for (const kind of ['excludedSites', 'clearOlderExclusions'])
      expect(parsePageMessage({ kind, x: 1 })).toEqual({ kind })
  })

  it('cannot have the request overwritten by a choice named kind', () => {
    // The kind of the message stays the request's, so a `kind: save` in the same object is the request, not the exclusion
    const parsed = parsePageMessage({ kind: 'excludeSite', host: 'example.com', what: 'button' })
    expect(parsed).toMatchObject({ kind: 'excludeSite', what: 'button' })
    expect(parsePageMessage({ kind: 'excludeSite', host: 'example.com' })).toBeNull()
  })

  it('refuse what is missing, of the wrong kind, or too long', () => {
    for (const raw of [
      { kind: 'excludeSite' },
      { kind: 'excludeSite', host: '', what: 'save' },
      { kind: 'excludeSite', host: 7, what: 'save' },
      { kind: 'excludeSite', host: 'x'.repeat(2049), what: 'save' },
      { kind: 'excludeSite', host: 'example.com', what: 'all' },
      { kind: 'excludeSite', host: 'example.com', what: 7 },
      { kind: 'includeSite', host: 'example.com' },
      { kind: 'includeSite', what: 'save' },
      { kind: 'takeImageCode' },
      { kind: 'takeImageCode', which: 'other' },
      { kind: 'hideButtonHere', tabId: 7, frameId: 0, fieldId: 'f1' },
      { kind: 'hideButtonHere', tabId: -1, frameId: 0, fieldId: 'f1', token: 't' },
      { kind: 'hideButtonHere', tabId: 7, frameId: 0, fieldId: '', token: 't' },
      { kind: 'fillPlan' },
      { kind: 'fillPlan', tabId: '7' },
      { kind: 'fillPlan', tabId: 7, loginId: '' },
    ])
      expect(parsePageMessage(raw), JSON.stringify(raw)).toBeNull()
  })

  it('accept the new fill argument and settings', () => {
    expect(
      parsePageMessage({ kind: 'fill', tabId: 7, loginId: 'l1', frameId: 2, confirmed: true }),
    ).toMatchObject({
      kind: 'fill',
      tabId: 7,
      frameId: 2,
      confirmed: true,
    })
    expect(parsePageMessage({ kind: 'fill', tabId: 7, loginId: 'l1', confirmed: 'yes' })).toBeNull()
    expect(
      parsePageMessage({ kind: 'saveSettings', settings: { fillOnLoad: true, x: 1 } }),
    ).toEqual({
      kind: 'saveSettings',
      settings: { fillOnLoad: true },
    })
    expect(parsePageMessage({ kind: 'saveSettings', settings: { fillOnLoad: 'on' } })).toBeNull()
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

describe('the new card and identity parts', () => {
  const report = (field: object) => parseContentMessage({ kind: 'fields', fields: [field] })

  it('are kept in a field report, each on its own kind', () => {
    for (const part of ['cardPin'])
      expect(report({ id: 'p', kind: 'card', part, group: '1' })).not.toBeNull()
    for (const part of ['passportNumber', 'licenceNumber', 'nationalId', 'taxId'])
      expect(report({ id: 'd', kind: 'identity', part, group: '1' })).not.toBeNull()
  })

  it('are refused on the other kind, as the older parts are', () => {
    expect(report({ id: 'p', kind: 'identity', part: 'cardPin', group: '1' })).toBeNull()
    for (const part of ['passportNumber', 'licenceNumber', 'nationalId', 'taxId'])
      expect(report({ id: 'd', kind: 'card', part, group: '1' })).toBeNull()
  })

  it('are kept in the target of a right-click or a shortcut', () => {
    expect(parseContextTarget({ fieldId: 'p', kind: 'card', part: 'cardPin', group: '1' })).toEqual(
      {
        fieldId: 'p',
        kind: 'card',
        part: 'cardPin',
        group: '1',
      },
    )
  })
})
