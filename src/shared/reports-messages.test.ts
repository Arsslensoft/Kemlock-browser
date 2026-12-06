import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { parsePageMessage } from './messages'

const kinds = [
  'securityReport',
  'dismissFinding',
  'restoreFinding',
  'switchToHttps',
  'reportSettings',
  'saveReportSettings',
  'decideLeakCheck',
  'checkNow',
  'passwordStrength',
  'spaceReportSpaces',
  'spaceReport',
  'setCriticalSite',
  'resetCriticalSites',
  'requestPasswordChange',
]

describe('the security report requests', () => {
  it('keep their known fields and drop what a sender adds', () => {
    expect(
      parsePageMessage({ kind: 'dismissFinding', findingId: 'reused:l1,l2', host: 'x' }),
    ).toEqual({ kind: 'dismissFinding', findingId: 'reused:l1,l2' })
    expect(
      parsePageMessage({ kind: 'restoreFinding', findingId: 'reused:l1,l2', host: 'x' }),
    ).toEqual({ kind: 'restoreFinding', findingId: 'reused:l1,l2' })
    expect(parsePageMessage({ kind: 'switchToHttps', loginId: 'l1', x: 1 })).toEqual({
      kind: 'switchToHttps',
      loginId: 'l1',
    })
    expect(
      parsePageMessage({
        kind: 'saveReportSettings',
        settings: { leakCheck: true, listRefresh: false, oldPasswordDays: 30 },
      }),
    ).toEqual({
      kind: 'saveReportSettings',
      settings: { leakCheck: true, listRefresh: false, oldPasswordDays: 30 },
    })
    // 0 turns the old-password report off
    expect(
      parsePageMessage({ kind: 'saveReportSettings', settings: { oldPasswordDays: 0, extra: 1 } }),
    ).toEqual({ kind: 'saveReportSettings', settings: { oldPasswordDays: 0 } })
    expect(parsePageMessage({ kind: 'decideLeakCheck', confirmed: false })).toEqual({
      kind: 'decideLeakCheck',
      confirmed: false,
    })
    expect(
      parsePageMessage({ kind: 'passwordStrength', password: 'hunter2', userInputs: ['orbit'] }),
    ).toEqual({ kind: 'passwordStrength', password: 'hunter2', userInputs: ['orbit'] })
    expect(parsePageMessage({ kind: 'passwordStrength', password: '' })).toEqual({
      kind: 'passwordStrength',
      password: '',
    })
    for (const kind of ['securityReport', 'reportSettings', 'checkNow', 'spaceReportSpaces'])
      expect(parsePageMessage({ kind })).toEqual({ kind })
  })

  it('keep the known fields of a space report’s requests, and drop what a sender adds', () => {
    expect(parsePageMessage({ kind: 'spaceReport', spaceId: 's1', host: 'x' })).toEqual({
      kind: 'spaceReport',
      spaceId: 's1',
    })
    expect(
      parsePageMessage({
        kind: 'setCriticalSite',
        spaceId: 's1',
        domain: 'bank.com',
        critical: false,
        extra: 1,
      }),
    ).toEqual({ kind: 'setCriticalSite', spaceId: 's1', domain: 'bank.com', critical: false })
    expect(parsePageMessage({ kind: 'resetCriticalSites', spaceId: 's1', x: 1 })).toEqual({
      kind: 'resetCriticalSites',
      spaceId: 's1',
    })
    expect(
      parsePageMessage({ kind: 'requestPasswordChange', spaceId: 's1', loginId: 'l1', x: 1 }),
    ).toEqual({ kind: 'requestPasswordChange', spaceId: 's1', loginId: 'l1' })
  })

  it('refuse what is missing, of the wrong kind, or too long', () => {
    for (const raw of [
      { kind: 'dismissFinding' },
      { kind: 'dismissFinding', findingId: '' },
      { kind: 'restoreFinding' },
      { kind: 'restoreFinding', findingId: '' },
      { kind: 'switchToHttps', loginId: 7 },
      { kind: 'saveReportSettings' },
      { kind: 'saveReportSettings', settings: { leakCheck: 'yes' } },
      { kind: 'saveReportSettings', settings: { oldPasswordDays: -1 } },
      { kind: 'saveReportSettings', settings: { oldPasswordDays: 1.5 } },
      { kind: 'saveReportSettings', settings: { oldPasswordDays: '365' } },
      { kind: 'saveReportSettings', settings: { oldPasswordDays: 40_000 } },
      { kind: 'decideLeakCheck' },
      { kind: 'passwordStrength' },
      { kind: 'spaceReport' },
      { kind: 'spaceReport', spaceId: '' },
      { kind: 'spaceReport', spaceId: 7 },
      { kind: 'spaceReport', spaceId: 'x'.repeat(129) },
      { kind: 'setCriticalSite', spaceId: 's1', domain: 'bank.com' },
      { kind: 'setCriticalSite', spaceId: 's1', domain: '', critical: true },
      { kind: 'setCriticalSite', spaceId: 's1', domain: 'x'.repeat(254), critical: true },
      { kind: 'setCriticalSite', spaceId: 's1', domain: 'bank.com', critical: 'yes' },
      { kind: 'resetCriticalSites' },
      { kind: 'resetCriticalSites', spaceId: '' },
      { kind: 'resetCriticalSites', spaceId: 7 },
      { kind: 'requestPasswordChange', spaceId: 's1' },
      { kind: 'requestPasswordChange', loginId: 'l1' },
      { kind: 'requestPasswordChange', spaceId: 's1', loginId: '' },
      { kind: 'passwordStrength', password: 'x'.repeat(1_001) },
      {
        kind: 'passwordStrength',
        password: 'x',
        userInputs: Array.from({ length: 21 }, () => 'a'),
      },
    ])
      expect(parsePageMessage(raw), JSON.stringify(raw)).toBeNull()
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
