// The "New item" menu of the top bar: the types of item the extension can add, each opening its own add page, and the list on show
// first in the menu so that opening it and pressing Enter adds what the person is looking at. A button with a menu of buttons: the
// arrow keys move, Escape and a click outside close it, and the focus goes back to the button.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { Icon, type IconName } from '../shared/ui/icons'

export interface NewEntry {
  id: string
  label: string
  icon: IconName
  run: () => void
}

export function NewMenu(props: {
  /** The button's name: what the menu is for. */
  label: string
  entries: NewEntry[]
  /** The entry the menu opens on. */
  start: string
}) {
  const [open, setOpen] = useState(false)
  const wrap = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const menu = useRef<HTMLDivElement>(null)
  const menuId = useId()
  const items = () => [
    ...(menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? []),
  ]
  const close = (refocus: boolean) => {
    setOpen(false)
    if (refocus) trigger.current?.focus()
  }

  // The menu is placed from the button on the view, not inside whatever holds the button: the lists' columns and pages clip what spills out
  // of them. It opens under the button, from its left edge (the button is near the middle of the bar, with the room to its right), and
  // is moved to stay inside the view whatever the view's width.
  const place = () => {
    const box = menu.current
    const at = trigger.current?.getBoundingClientRect()
    if (!box || !at) return
    const width = box.getBoundingClientRect().width
    const view = document.documentElement.clientWidth
    box.style.left = `${Math.max(8, Math.min(at.left, view - 8 - width))}px`
    box.style.top = `${at.bottom + 2}px`
    box.style.maxHeight = `${Math.max(120, window.innerHeight - at.bottom - 10)}px`
  }
  // What the menu opens on is read when it opens, not each time the bar draws again (that would take the focus back from the person)
  const latest = useRef(props)
  latest.current = props
  useLayoutEffect(() => {
    if (!open) return
    place()
    const first = latest.current.entries.findIndex((entry) => entry.id === latest.current.start)
    items()[Math.max(0, first)]?.focus()
  }, [open])
  // The view moving under it: a resize, or any page scrolling
  useEffect(() => {
    if (!open) return
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const away = (event: Event) => {
      if (!wrap.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('click', away)
    return () => document.removeEventListener('click', away)
  }, [open])

  const onKeyDown = (event: KeyboardEvent) => {
    const all = items()
    const at = all.indexOf(document.activeElement as HTMLButtonElement)
    const move = (to: number) => all[(to + all.length) % all.length]?.focus()
    switch (event.key) {
      case 'ArrowDown':
        move(at + 1)
        break
      case 'ArrowUp':
        move(at < 0 ? -1 : at - 1)
        break
      case 'Home':
        move(0)
        break
      case 'End':
        move(-1)
        break
      case 'Escape':
        close(true)
        break
      case 'Tab':
        setOpen(false)
        return
      default:
        return
    }
    event.preventDefault()
  }

  return (
    <div class="new-menu" ref={wrap}>
      <button
        ref={trigger}
        type="button"
        class="icon-btn"
        aria-label={props.label}
        title={props.label}
        aria-haspopup="menu"
        aria-expanded={open ? 'true' : 'false'}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !open) {
            setOpen(true)
            event.preventDefault()
          }
        }}
      >
        <Icon name="plus" size={18} weight={2} />
      </button>
      {open && (
        <div
          ref={menu}
          id={menuId}
          class="new-menu-list"
          role="menu"
          aria-label={props.label}
          onKeyDown={onKeyDown}
        >
          {props.entries.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="menuitem"
              tabIndex={-1}
              class="new-menu-item"
              onClick={() => {
                close(false)
                entry.run()
              }}
            >
              <Icon name={entry.icon} size={16} />
              <span>{entry.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
