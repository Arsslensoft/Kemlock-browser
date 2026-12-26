import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sendProblemText } from './sends-text'

beforeEach(() => {
  // The name asked for is what is answered, so the test reads which sentence was chosen
  vi.stubGlobal('chrome', { i18n: { getMessage: (name: string) => name } })
})
afterEach(() => vi.unstubAllGlobals())

const refused = (detail: string) => sendProblemText({ problem: 'policy', detail })

describe('a Send a rule refuses', () => {
  it('has a sentence of its own for each rule of a shared space', () => {
    expect(
      refused('a policy of one of your spaces allows you only to delete an existing Send'),
    ).toBe('sends_errorPolicyOnlyDelete')
    expect(refused('a policy of one of your spaces requires Sends to show your email')).toBe(
      'sends_errorPolicyShowEmail',
    )
  })

  it('shows any other reason in the server’s words', () => {
    expect(refused('something else')).toBe('sends_errorPolicy')
  })
})
