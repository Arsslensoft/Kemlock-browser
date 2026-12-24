// A long list is drawn a page at a time: a vault of thousands of items is not built whole on each keystroke, nor each second while
// a code is on show.
import type { ComponentChildren } from 'preact'
import { useState } from 'preact/hooks'
import { Button } from '../shared/ui/components'
import { t } from '../shared/ui/i18n'

/** The rows drawn at first, and added by each "Show more". */
export const rowsShown = 100

/** "Show more", while [left] rows of a list are not drawn. */
export function MoreRows(props: { left: number; onMore: () => void }) {
  if (props.left <= 0) return null
  return (
    <div class="actions start">
      <Button kind="ghost" onClick={props.onMore}>
        {t('popup_showMore', String(props.left))}
      </Button>
    </div>
  )
}

/** A list of [items], the first of them drawn and the rest on "Show more". */
export function RowList<T>(props: { items: T[]; row: (item: T) => ComponentChildren }) {
  const [limit, setLimit] = useState(rowsShown)
  return (
    <>
      <ul class="list">{props.items.slice(0, limit).map(props.row)}</ul>
      <MoreRows
        left={props.items.length - limit}
        onMore={() => setLimit((before) => before + rowsShown)}
      />
    </>
  )
}
