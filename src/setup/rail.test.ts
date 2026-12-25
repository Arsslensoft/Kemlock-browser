import { beforeEach, describe, expect, it, vi } from 'vitest'
import { initialState, type FlowState, type Screen } from './flow'
import { railOf } from './rail'

const at = (screen: Screen): FlowState => ({
  ...initialState,
  mode: 'first',
  place: 'kemlock',
  screen,
})
const states = (screen: Screen) => railOf(at(screen)).map((stage) => stage.state)
const current = (screen: Screen) =>
  railOf(at(screen))
    .flatMap((stage) => stage.subs)
    .findIndex((sub) => sub.current)

const approval: Screen = { name: 'approval', phrase: ['a', 'b', 'c', 'd', 'e'], requestId: 'r' }
const compare: Screen = { name: 'compare', fingerprint: '1', asked: [1] }

describe('the steps beside the setup card', () => {
  beforeEach(() => {
    vi.stubGlobal('chrome', { i18n: { getMessage: (name: string) => name } })
  })

  it('keep their place while the fingerprint is compared', () => {
    expect(states(compare)).toEqual(['done', 'done', 'current', 'todo'])
    expect(current(compare)).toBe(current(approval))
    expect(current(compare)).toBeGreaterThan(0)
  })

  it('keep their place while the vault that locked meanwhile is unlocked', () => {
    expect(states({ name: 'unlock', wrongPasswords: 0, then: { name: 'form' } })).toEqual(
      states({ name: 'form' }),
    )
  })

  it('have none for a screen apart from the flow', () => {
    expect(states({ name: 'unlock', wrongPasswords: 0 })).toEqual(['todo', 'todo', 'todo', 'todo'])
  })
})
