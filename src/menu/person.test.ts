// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { leastTravel, watchPerson } from './person'

let stop: (() => void) | undefined
afterEach(() => stop?.())

/** A move on the screen at [x], [y]; [inFrame] is where the frame says it is, which a page that moves the frame changes. */
const move = (x: number, y: number, inFrame = { x, y }) =>
  document.dispatchEvent(
    new MouseEvent('pointermove', {
      screenX: x,
      screenY: y,
      clientX: inFrame.x,
      clientY: inFrame.y,
      bubbles: true,
    }),
  )

function watch(trusted = true) {
  const seen = { moved: 0, entered: 0, tapped: 0 }
  stop = watchPerson(
    window,
    {
      moved: () => seen.moved++,
      entered: () => seen.entered++,
      tapped: () => seen.tapped++,
    },
    () => trusted,
  )
  return seen
}

describe('the person coming into a menu that opened by itself', () => {
  it('is not a pointer that stays where it was when the menu appeared under it', () => {
    const seen = watch()
    move(50, 50)
    move(50, 50)
    move(50 + leastTravel - 1, 50)
    expect(seen).toMatchObject({ moved: 0, entered: 0 })
  })

  it('is a pointer that went somewhere', () => {
    const seen = watch()
    move(50, 50)
    move(50 + leastTravel, 50)
    expect(seen.moved).toBe(1)
    expect(seen.entered).toBe(1)
  })

  it('is not a frame the page moves under a pointer that stays where it is (KB-3)', () => {
    const seen = watch()
    move(50, 50, { x: 10, y: 10 })
    move(50, 50, { x: 10, y: 90 })
    move(50, 50, { x: 200, y: 10 })
    expect(seen).toMatchObject({ moved: 0, entered: 0 })
    move(80, 50, { x: 10, y: 10 })
    expect(seen.moved).toBe(1)
  })

  it('is a tap of a finger or a pen, which send no move first, and not a click of a mouse', () => {
    const seen = watch()
    const press = (pointerType: string) =>
      document.dispatchEvent(
        Object.assign(new Event('pointerdown', { bubbles: true }), { pointerType }),
      )
    press('mouse')
    expect(seen.tapped).toBe(0)
    press('touch')
    press('pen')
    expect(seen).toMatchObject({ tapped: 2, entered: 3, moved: 0 })
  })

  it('is a press or a key, which is in the menu but is no move', () => {
    const seen = watch()
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    document.dispatchEvent(new Event('keydown', { bubbles: true }))
    expect(seen).toMatchObject({ moved: 0, entered: 2, tapped: 0 })
  })

  it('is nothing the page makes up: an event that is not trusted counts for nothing', () => {
    const seen = watch(false)
    move(50, 50)
    move(500, 500)
    document.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    document.dispatchEvent(new Event('keydown', { bubbles: true }))
    expect(seen).toMatchObject({ moved: 0, entered: 0 })
  })

  it('stops listening when told to', () => {
    const seen = watch()
    stop?.()
    move(50, 50)
    move(500, 500)
    expect(seen).toMatchObject({ moved: 0, entered: 0 })
  })
})
