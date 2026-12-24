// Klavidor's own marks, copied byte for byte from the app's mobile/assets/brand (tool/copies.test.mjs holds them to
// it): the icon at two sizes and the wordmark for each theme. The mockups' canvas puts the icon alone, and the
// wordmark alone where the name shows (the wordmark carries the keyhole K itself).
import favicon from './kemlock-favicon.svg'
import icon from './kemlock-icon.svg'
import wordmarkDark from './klavidor-wordmark-dark.svg'
import wordmarkLight from './klavidor-wordmark-light.svg'

/** The icon file for a size in CSS px: the favicon up to 32, the icon above. */
export function iconFor(size: number): string {
  if (size <= 32) return favicon
  return icon
}

/** The Klavidor icon, the blue tile with the white keyhole K. Decorative unless given a label. */
export function KemlockIcon({
  size,
  label,
  class: className,
}: {
  size: number
  label?: string
  class?: string
}) {
  return (
    <img
      class={className}
      src={iconFor(size)}
      width={size}
      height={size}
      alt={label ?? ''}
      aria-hidden={label === undefined ? 'true' : undefined}
      draggable={false}
      style={{ display: 'block', flex: 'none', borderRadius: `${(size * 30) / 100}px` }}
    />
  )
}

/**
 * The wordmark, light or dark by the theme the person chose (src/shared/theme.ts) or else the system's; named "Klavidor" for assistive
 * technology.
 */
export function Wordmark({ height, class: className }: { height: number; class?: string }) {
  const chosen =
    typeof document === 'undefined' ? undefined : document.documentElement.dataset.theme
  const image = (src: string) => (
    <img
      src={src}
      height={height}
      alt="Klavidor"
      draggable={false}
      style={{ display: 'block', height: `${height}px`, width: 'auto' }}
    />
  )
  return (
    <picture class={className} style={{ display: 'block', flex: 'none' }}>
      {chosen === 'light' || chosen === 'dark' ? (
        image(chosen === 'dark' ? wordmarkDark : wordmarkLight)
      ) : (
        <>
          <source srcset={wordmarkDark} media="(prefers-color-scheme: dark)" />
          {image(wordmarkLight)}
        </>
      )}
    </picture>
  )
}
