import { describe, expect, it } from 'vitest'
import { Gate, type PageState } from './gate'

const plain = (signature = 'a'): PageState => ({ plain: true, signature })

describe('Gate', () => {
  it('ignores input until the page has said anything', () => {
    const gate = new Gate({ tracked: false })
    expect(gate.verdict(0)).toEqual({ ok: false, why: 'silent' })
  })

  it('ignores a quick click: nothing counts until half a second in plain view', () => {
    const gate = new Gate({ tracked: false })
    gate.pageSays(plain(), 1000)
    expect(gate.verdict(1100)).toEqual({ ok: false, why: 'wait' })
    gate.pageSays(plain(), 1400)
    expect(gate.verdict(1499)).toEqual({ ok: false, why: 'wait' })
    gate.pageSays(plain(), 1500)
    expect(gate.verdict(1500)).toEqual({ ok: true })
  })

  it('says why when the page fades or covers the menu', () => {
    const gate = new Gate({ tracked: false })
    gate.pageSays(plain(), 0)
    gate.pageSays({ plain: false, why: 'faded', signature: 'a' }, 600)
    expect(gate.verdict(700)).toEqual({ ok: false, why: 'faded' })
    gate.pageSays({ plain: false, why: 'covered', signature: 'a' }, 750)
    expect(gate.verdict(800)).toEqual({ ok: false, why: 'covered' })
    gate.pageSays({ plain: false, why: 'tiny', signature: 'a' }, 850)
    expect(gate.verdict(900)).toEqual({ ok: false, why: 'hidden' })
  })

  it('starts the half second again after the menu was hidden', () => {
    const gate = new Gate({ tracked: false })
    gate.pageSays(plain(), 0)
    gate.pageSays({ plain: false, why: 'faded', signature: 'a' }, 600)
    gate.pageSays(plain(), 650)
    gate.pageSays(plain(), 1000)
    expect(gate.verdict(1000)).toEqual({ ok: false, why: 'wait' })
    gate.pageSays(plain(), 1150)
    expect(gate.verdict(1150)).toEqual({ ok: true })
  })

  it('starts again when the frame moves under the pointer', () => {
    const gate = new Gate({ tracked: false })
    gate.pageSays(plain('10,10'), 0)
    gate.pageSays(plain('10,10'), 600)
    expect(gate.verdict(600)).toEqual({ ok: true })
    gate.pageSays(plain('10,300'), 700)
    expect(gate.verdict(700)).toEqual({ ok: false, why: 'wait' })
    gate.pageSays(plain('10,300'), 1200)
    expect(gate.verdict(1200)).toEqual({ ok: true })
  })

  it("needs the browser's visibility tracking to agree where it has it", () => {
    const gate = new Gate({ tracked: true })
    gate.pageSays(plain(), 0)
    expect(gate.verdict(10)).toEqual({ ok: false, why: 'hidden' })
    gate.intersection(true, 20)
    gate.pageSays(plain(), 400)
    expect(gate.verdict(400)).toEqual({ ok: false, why: 'wait' })
    gate.pageSays(plain(), 530)
    expect(gate.verdict(530)).toEqual({ ok: true })
    gate.intersection(false, 540)
    expect(gate.verdict(560)).toEqual({ ok: false, why: 'hidden' })
    gate.intersection(true, 570)
    gate.pageSays(plain(), 580)
    expect(gate.verdict(600)).toEqual({ ok: false, why: 'wait' })
  })

  it('counts a content script that went quiet as hiding the menu', () => {
    const gate = new Gate({ tracked: false })
    gate.pageSays(plain(), 0)
    gate.pageSays(plain(), 800)
    expect(gate.verdict(800)).toEqual({ ok: true })
    expect(gate.verdict(1600)).toEqual({ ok: false, why: 'silent' })
  })
})

describe('Gate for a menu that opened by itself (KB-3)', () => {
  const ready = () => {
    const gate = new Gate({ tracked: false })
    gate.expectMove()
    gate.pageSays(plain(), 0)
    gate.pageSays(plain(), 600)
    gate.pageSays(plain(), 1200)
    return gate
  }

  it('takes no click until the pointer has moved over the menu, however long it has been in view', () => {
    const gate = ready()
    expect(gate.verdict(1200, true)).toEqual({ ok: false, why: 'wait' })
    gate.pageSays(plain(), 3000)
    expect(gate.verdict(3000, true)).toEqual({ ok: false, why: 'wait' })
    gate.moved(3100)
    gate.pageSays(plain(), 3200)
    expect(gate.verdict(3200, true)).toEqual({ ok: true })
  })

  it('takes a click only after a second in plain view, not half of one', () => {
    const gate = new Gate({ tracked: false })
    gate.expectMove()
    gate.pageSays(plain(), 0)
    gate.moved(10)
    gate.pageSays(plain(), 600)
    expect(gate.verdict(600, true)).toEqual({ ok: false, why: 'wait' })
    gate.pageSays(plain(), 999)
    expect(gate.verdict(999, true)).toEqual({ ok: false, why: 'wait' })
    gate.pageSays(plain(), 1000)
    expect(gate.verdict(1000, true)).toEqual({ ok: true })
  })

  it('keeps the time in plain view across the change of size of the person coming in (KB-3)', () => {
    const gate = ready()
    gate.moved(1300)
    gate.pageSays({ plain: true, signature: 'b', arrived: true }, 1400)
    expect(gate.verdict(1400, true)).toEqual({ ok: true })
    // Any other change of place still starts it again
    gate.pageSays(plain('c'), 1500)
    expect(gate.verdict(1500, true)).toEqual({ ok: false, why: 'wait' })
  })

  it('counts the tap of a finger as the move once the menu has been in plain view for a second', () => {
    const early = new Gate({ tracked: false })
    early.expectMove()
    early.pageSays(plain(), 0)
    early.pageSays(plain(), 900)
    early.tapped(900)
    early.pageSays(plain(), 1100)
    expect(early.verdict(1100, true)).toEqual({ ok: false, why: 'wait' })
    const late = new Gate({ tracked: false })
    late.expectMove()
    late.pageSays(plain(), 0)
    late.pageSays(plain(), 1000)
    late.tapped(1000)
    late.pageSays(plain(), 1100)
    expect(late.verdict(1100, true)).toEqual({ ok: true })
  })

  it('keeps asking for a second when the menu is hidden and shown again, after the pointer moved', () => {
    const gate = ready()
    gate.moved(1300)
    gate.pageSays({ plain: false, why: 'covered', signature: 'a' }, 1400)
    gate.pageSays(plain(), 1500)
    expect(gate.verdict(1900, true)).toEqual({ ok: false, why: 'wait' })
    gate.pageSays(plain(), 2500)
    expect(gate.verdict(2500, true)).toEqual({ ok: true })
  })

  it('leaves a key to the half second, since only a person who moved into the menu has the focus in it', () => {
    const gate = new Gate({ tracked: false })
    gate.expectMove()
    gate.pageSays(plain(), 0)
    gate.pageSays(plain(), 500)
    expect(gate.verdict(500)).toEqual({ ok: true })
    expect(gate.verdict(500, true)).toEqual({ ok: false, why: 'wait' })
  })

  it('takes a click at the usual time and with no move once the person came in with the down arrow', () => {
    const gate = new Gate({ tracked: false })
    gate.expectMove()
    gate.pageSays(plain(), 0)
    gate.pageSays(plain(), 500)
    expect(gate.verdict(500, true)).toEqual({ ok: false, why: 'wait' })
    gate.cameIn()
    expect(gate.verdict(500, true)).toEqual({ ok: true })
  })

  it('counts the half second from the down arrow, as for a list the arrow opens', () => {
    const gate = new Gate({ tracked: false })
    gate.expectMove()
    gate.pageSays(plain(), 0)
    gate.pageSays(plain(), 2000)
    gate.cameIn()
    gate.restart(2000)
    gate.pageSays(plain(), 2100)
    expect(gate.verdict(2100, true)).toEqual({ ok: false, why: 'wait' })
    gate.pageSays(plain(), 2500)
    expect(gate.verdict(2500, true)).toEqual({ ok: true })
  })

  it('does not change a menu the person asked for', () => {
    const gate = new Gate({ tracked: false })
    gate.pageSays(plain(), 0)
    gate.pageSays(plain(), 500)
    expect(gate.verdict(500, true)).toEqual({ ok: true })
  })
})
